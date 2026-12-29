import { randomUUID } from 'node:crypto';
import type { SyncReadinessResult } from './syncReadiness.js';
import { loadSyncConfig, type SyncConfig } from './syncConfig.js';
import type { SyncServiceResult } from './syncService.js';

/** Hard upper bound for one manual "Sync Now" job: 100 batches x SyncConfig.maxPages. */
export const MANUAL_SYNC_MAX_BATCHES_LIMIT = 100;

export const MANUAL_SYNC_DEFAULTS = Object.freeze({
  maxBatches: MANUAL_SYNC_MAX_BATCHES_LIMIT,
  batchDelayMs: 1_500,
});

export type ManualSyncJobStatus = 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type ManualSyncStatus = 'idle' | ManualSyncJobStatus;

export interface ManualSyncJobSnapshot {
  jobId: string;
  status: ManualSyncJobStatus;
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
  batchesCompleted: number;
  maxBatches: number;
  pagesFetched: number;
  fetchedCount: number;
  insertedCount: number;
  updatedCount: number;
  failedCount: number;
  lastSyncLogId: string | null;
  lastBatchStatus: SyncServiceResult['status'] | null;
  pauseRequested: boolean;
  cancelRequested: boolean;
  stopReason: string | null;
  errorCode: string | null;
  blockers: string[];
  maxPagesPerBatch: number;
  batchDelayMs: number;
}

export interface ManualSyncServiceRunner {
  run(signal?: AbortSignal): Promise<SyncServiceResult>;
}

export interface ManualSyncManagerDependencies {
  loadConfig(): SyncConfig;
  checkReadiness(config: SyncConfig): Promise<SyncReadinessResult>;
  createService(config: SyncConfig): Promise<ManualSyncServiceRunner> | ManualSyncServiceRunner;
  now?: () => Date;
  delay?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  createJobId?: () => string;
  maxBatches?: number;
  batchDelayMs?: number;
}

export type ManualSyncStartResult =
  | { accepted: true; job: ManualSyncJobSnapshot }
  | { accepted: false; reason: 'ALREADY_RUNNING' };

interface ActiveJob {
  snapshot: ManualSyncJobSnapshot;
  controller: AbortController;
  done: Promise<void>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_CODE_PATTERN = /^[A-Z0-9_]{1,80}$/;
const RESULT_STATUSES = new Set<SyncServiceResult['status']>(['success', 'partial', 'failed', 'already_running']);
const MAX_BATCH_DELAY_MS = 60_000;

function safeCode(value: unknown): string | null {
  return typeof value === 'string' && SAFE_CODE_PATTERN.test(value) ? value : null;
}

function safeCounter(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function safeResultStatus(value: unknown): SyncServiceResult['status'] | null {
  return typeof value === 'string' && RESULT_STATUSES.has(value as SyncServiceResult['status'])
    ? value as SyncServiceResult['status']
    : null;
}

function safeBlockers(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((item) => safeCode(item)).filter((item): item is string => item !== null))];
}

function cloneSnapshot(snapshot: ManualSyncJobSnapshot): ManualSyncJobSnapshot {
  return { ...snapshot, blockers: [...snapshot.blockers] };
}

function boundedInteger(value: number | undefined, fallback: number, minimum: number, maximum: number, code: string): number {
  if (value === undefined) return fallback;
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(code);
  }
  return value;
}

function isReadinessAllowed(result: SyncReadinessResult | null | undefined): boolean {
  return Boolean(
    result &&
    result.status === 'verified' &&
    (result.state === 'clear' || result.state === 'resumable-local') &&
    Array.isArray(result.blockers) &&
    result.blockers.length === 0
  );
}

function defaultDelay(milliseconds: number, signal?: AbortSignal): Promise<void> {
  if (milliseconds <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const timer = setTimeout(finish, milliseconds);
    signal?.addEventListener('abort', finish, { once: true });
  });
}

/**
 * Coordinates manual "Sync Now" jobs as bounded batches over the existing SyncService.
 *
 * Safety properties:
 * - One active job per backend process; cross-process exclusion remains in SyncService's advisory lock.
 * - Checkpoint ownership stays entirely with SyncService/CheckpointStore; this manager never
 *   writes, resets, or deletes checkpoints.
 * - Readiness is re-checked before every batch, including the first one.
 * - Every job is capped at maxBatches, and each batch is capped by SyncConfig.maxPages.
 * - Pause completes the current batch and stops before the next; cancel aborts the active batch.
 */
export class ManualSyncManager {
  private readonly dependencies: ManualSyncManagerDependencies;
  private readonly maxBatches: number;
  private readonly batchDelayMs: number;
  private readonly now: () => Date;
  private readonly delay: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
  private readonly createJobId: () => string;
  private active: ActiveJob | null = null;
  private lastJob: ManualSyncJobSnapshot | null = null;

  constructor(dependencies: ManualSyncManagerDependencies) {
    this.dependencies = dependencies;
    this.maxBatches = boundedInteger(
      dependencies.maxBatches,
      MANUAL_SYNC_DEFAULTS.maxBatches,
      1,
      MANUAL_SYNC_MAX_BATCHES_LIMIT,
      'INVALID_MANUAL_SYNC_MAX_BATCHES'
    );
    this.batchDelayMs = boundedInteger(
      dependencies.batchDelayMs,
      MANUAL_SYNC_DEFAULTS.batchDelayMs,
      0,
      MAX_BATCH_DELAY_MS,
      'INVALID_MANUAL_SYNC_BATCH_DELAY'
    );
    this.now = dependencies.now ?? (() => new Date());
    this.delay = dependencies.delay ?? defaultDelay;
    this.createJobId = dependencies.createJobId ?? randomUUID;
  }

  /** Snapshot of the active job, or the most recently finished job, or null when never started. */
  getSnapshot(): ManualSyncJobSnapshot | null {
    const source = this.active?.snapshot ?? this.lastJob;
    return source ? cloneSnapshot(source) : null;
  }

  isRunning(): boolean {
    return this.active !== null;
  }

  /** Resolves when the active job (if any) reaches a terminal/paused state. Intended for tests and shutdown. */
  async waitForCompletion(): Promise<void> {
    const active = this.active;
    if (!active) return;
    await active.done;
  }

  start(): ManualSyncStartResult {
    if (this.active) return { accepted: false, reason: 'ALREADY_RUNNING' };

    let config: SyncConfig | null = null;
    let configurationError = false;
    try {
      config = this.dependencies.loadConfig();
    } catch {
      configurationError = true;
    }

    const startedAt = this.now().toISOString();
    const snapshot: ManualSyncJobSnapshot = {
      jobId: this.safeJobId(),
      status: 'running',
      startedAt,
      finishedAt: null,
      updatedAt: startedAt,
      batchesCompleted: 0,
      maxBatches: this.maxBatches,
      pagesFetched: 0,
      fetchedCount: 0,
      insertedCount: 0,
      updatedCount: 0,
      failedCount: 0,
      lastSyncLogId: null,
      lastBatchStatus: null,
      pauseRequested: false,
      cancelRequested: false,
      stopReason: null,
      errorCode: null,
      blockers: [],
      maxPagesPerBatch: config?.maxPages ?? 0,
      batchDelayMs: this.batchDelayMs,
    };

    const active: ActiveJob = {
      snapshot,
      controller: new AbortController(),
      done: Promise.resolve(),
    };
    this.active = active;
    active.done = this.execute(active, config, configurationError)
      .catch(() => {
        this.finish(active, 'failed', 'SYNC_OPERATION_FAILED', 'SYNC_OPERATION_FAILED');
      })
      .finally(() => {
        active.snapshot.updatedAt = this.now().toISOString();
        this.lastJob = cloneSnapshot(active.snapshot);
        if (this.active === active) this.active = null;
      });

    return { accepted: true, job: cloneSnapshot(snapshot) };
  }

  /** Requests a safe pause after the current batch finishes. */
  pause(): ManualSyncJobSnapshot | null {
    const active = this.active;
    if (!active) return null;
    if (!active.snapshot.cancelRequested) active.snapshot.pauseRequested = true;
    active.snapshot.updatedAt = this.now().toISOString();
    return cloneSnapshot(active.snapshot);
  }

  /** Requests cancellation and aborts any in-flight batch fetch. */
  cancel(): ManualSyncJobSnapshot | null {
    const active = this.active;
    if (!active) return null;
    active.snapshot.cancelRequested = true;
    active.snapshot.updatedAt = this.now().toISOString();
    active.controller.abort();
    return cloneSnapshot(active.snapshot);
  }

  private safeJobId(): string {
    try {
      const candidate = this.createJobId();
      if (typeof candidate === 'string' && UUID_PATTERN.test(candidate)) return candidate.toLowerCase();
    } catch {
      // Fall through to a generated UUID.
    }
    return randomUUID();
  }

  private async execute(
    active: ActiveJob,
    config: SyncConfig | null,
    configurationError: boolean
  ): Promise<void> {
    const job = active.snapshot;
    if (configurationError || !config) {
      this.finish(active, 'failed', 'SYNC_CONFIGURATION_INVALID', 'SYNC_CONFIGURATION_INVALID');
      return;
    }
    job.maxPagesPerBatch = config.maxPages;

    let service: ManualSyncServiceRunner;
    try {
      service = await this.dependencies.createService(config);
    } catch {
      this.finish(active, 'failed', 'SYNC_SERVICE_CREATION_FAILED', 'SYNC_SERVICE_CREATION_FAILED');
      return;
    }

    for (let batchIndex = 0; batchIndex < this.maxBatches; batchIndex += 1) {
      if (job.cancelRequested) {
        this.finish(active, 'cancelled', 'CANCEL_REQUESTED');
        return;
      }
      if (job.pauseRequested) {
        this.finish(active, 'paused', 'PAUSE_REQUESTED');
        return;
      }

      let readiness: SyncReadinessResult;
      try {
        readiness = await this.dependencies.checkReadiness(config);
      } catch {
        this.finish(active, 'failed', 'READINESS_CHECK_FAILED', 'READINESS_CHECK_FAILED');
        return;
      }

      if (job.cancelRequested) {
        this.finish(active, 'cancelled', 'CANCEL_REQUESTED');
        return;
      }
      if (job.pauseRequested) {
        this.finish(active, 'paused', 'PAUSE_REQUESTED');
        return;
      }
      if (!isReadinessAllowed(readiness)) {
        job.blockers = safeBlockers(readiness?.blockers);
        const blockerCode = job.blockers[0] ? `READINESS_${job.blockers[0]}` : 'READINESS_BLOCKED';
        this.finish(active, 'failed', 'READINESS_BLOCKED', safeCode(blockerCode) ?? 'READINESS_BLOCKED');
        return;
      }

      let result: SyncServiceResult;
      try {
        result = await service.run(active.controller.signal);
      } catch {
        if (job.cancelRequested) {
          this.finish(active, 'cancelled', 'CANCEL_REQUESTED');
        } else {
          this.finish(active, 'failed', 'SYNC_OPERATION_FAILED', 'SYNC_OPERATION_FAILED');
        }
        return;
      }

      this.applyResult(job, result);
      const resultStatus = safeResultStatus(result?.status);

      if (job.cancelRequested) {
        this.finish(active, 'cancelled', 'CANCEL_REQUESTED');
        return;
      }
      if (resultStatus === 'success') {
        this.finish(active, 'completed', 'COMPLETED');
        return;
      }
      if (resultStatus === 'partial') {
        const errorCode = safeCode(result.errorCode);
        if (errorCode) {
          this.finish(active, 'failed', 'SYNC_PARTIAL_WITH_ERROR', errorCode);
          return;
        }
        if (job.pauseRequested) {
          this.finish(active, 'paused', 'PAUSE_REQUESTED');
          return;
        }
        if (job.batchesCompleted >= this.maxBatches) {
          this.finish(active, 'paused', 'BATCH_LIMIT_REACHED');
          return;
        }
        await this.delay(this.batchDelayMs, active.controller.signal);
        continue;
      }
      if (resultStatus === 'already_running') {
        this.finish(active, 'failed', 'SYNC_ALREADY_RUNNING', 'SYNC_ALREADY_RUNNING');
        return;
      }
      if (resultStatus === 'failed') {
        const errorCode = safeCode(result.errorCode) ?? 'SYNC_FAILED';
        this.finish(active, 'failed', 'SYNC_FAILED', errorCode);
        return;
      }
      this.finish(active, 'failed', 'SYNC_INVALID_RESULT', 'SYNC_INVALID_RESULT');
      return;
    }

    // Defensive completion: the loop should always return via the batch-limit check.
    this.finish(active, 'paused', 'BATCH_LIMIT_REACHED');
  }

  private applyResult(job: ManualSyncJobSnapshot, result: SyncServiceResult | null | undefined): void {
    job.batchesCompleted += 1;
    job.pagesFetched += safeCounter(result?.pagesFetched);
    job.fetchedCount += safeCounter(result?.fetchedCount);
    job.insertedCount += safeCounter(result?.insertedCount);
    job.updatedCount += safeCounter(result?.updatedCount);
    job.failedCount += safeCounter(result?.failedCount);
    const syncLogId = typeof result?.syncLogId === 'string' && UUID_PATTERN.test(result.syncLogId)
      ? result.syncLogId.toLowerCase()
      : null;
    if (syncLogId) job.lastSyncLogId = syncLogId;
    job.lastBatchStatus = safeResultStatus(result?.status);
    job.updatedAt = this.now().toISOString();
  }

  private finish(
    active: ActiveJob,
    status: Exclude<ManualSyncJobStatus, 'running'>,
    stopReason: string,
    errorCode: string | null = null
  ): void {
    const finishedAt = this.now().toISOString();
    active.snapshot.status = status;
    active.snapshot.finishedAt = finishedAt;
    active.snapshot.updatedAt = finishedAt;
    active.snapshot.stopReason = safeCode(stopReason) ?? 'MANUAL_SYNC_STOPPED';
    active.snapshot.errorCode = errorCode ? safeCode(errorCode) : null;
  }
}

/** Lazily wires the manager to the existing SyncService, readiness gate, and PostgreSQL pool. */
export function createDefaultManualSyncManager(): ManualSyncManager {
  return new ManualSyncManager({
    loadConfig: () => {
      // Static import keeps configuration validation identical to the CLI sync path.
      return loadSyncConfig();
    },
    checkReadiness: async (config) => {
      const [{ pool }, { runSyncReadinessCheck }] = await Promise.all([
        import('../db/pool.js'),
        import('./syncReadinessCheck.js'),
      ]);
      return runSyncReadinessCheck(pool, config);
    },
    createService: async () => {
      const { createDefaultSyncService } = await import('./syncService.js');
      return createDefaultSyncService();
    },
  });
}
