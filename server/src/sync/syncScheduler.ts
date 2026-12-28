import nodeCron, { type ScheduledTask } from 'node-cron';
import type { SyncServiceResult } from './syncService.js';
import type { SyncReadinessResult } from './syncReadiness.js';
import {
  SCHEDULER_STALE_TICK_TOLERANCE_MS,
  type SchedulerConfig,
} from './schedulerConfig.js';

export type SchedulerState =
  | 'disabled'
  | 'idle'
  | 'starting'
  | 'running'
  | 'paused'
  | 'stopping'
  | 'stopped';

export interface SchedulerTimerTick {
  scheduledAt: Date | null;
  triggeredAt: Date;
}

export interface SchedulerTimerHandle {
  stop(): void | Promise<void>;
  destroy?(): void | Promise<void>;
  getNextRun?(): Date | null;
}

export interface SchedulerTimer {
  schedule(input: {
    expression: string;
    timeZone: string;
    onTick: (tick: SchedulerTimerTick) => void | Promise<void>;
  }): SchedulerTimerHandle | Promise<SchedulerTimerHandle>;
}

export type SchedulerEventName =
  | 'SCHEDULER_STARTUP_FAILED'
  | 'SCHEDULER_STARTUP_BLOCKED'
  | 'SCHEDULER_TIMER_START_FAILED'
  | 'SCHEDULER_ARMED'
  | 'SCHEDULER_TICK_SKIPPED_IN_FLIGHT'
  | 'SCHEDULER_STALE_TICK_SKIPPED'
  | 'SCHEDULER_READINESS_FAILED'
  | 'SCHEDULER_RUN_BLOCKED'
  | 'SCHEDULER_RUN_TIMEOUT'
  | 'SCHEDULER_RUN_FAILED'
  | 'SCHEDULER_RUN_COMPLETED'
  | 'SCHEDULER_PAUSED_CONSECUTIVE_FAILURES'
  | 'SCHEDULER_TIMER_STOP_FAILED';

export interface SchedulerEvent {
  event: SchedulerEventName;
  status?: string;
  state?: string;
  runningLogs?: number | null;
  partialLogs?: number | null;
  failedLogs?: number | null;
  externalValidation?: 'not-checked';
  blockers?: readonly string[];
  errorCode?: string;
  pagesFetched?: number;
  fetchedCount?: number;
  insertedCount?: number;
  updatedCount?: number;
  failedCount?: number;
  consecutiveFailures?: number;
  nextRunAt?: string;
}

export interface SchedulerSyncService {
  run(signal?: AbortSignal): Promise<SyncServiceResult>;
}

export interface SyncSchedulerDependencies {
  config: SchedulerConfig;
  checkReadiness(): Promise<SyncReadinessResult>;
  createService(): SchedulerSyncService | Promise<SchedulerSyncService>;
  timer: SchedulerTimer;
  writeEvent?: (event: SchedulerEvent) => void;
  now?: () => Date;
  scheduleTimeout?: (callback: () => void, milliseconds: number) => () => void;
}

const SAFE_CODE_PATTERN = /^[A-Z0-9_]{1,80}$/;
const RESULT_STATUSES = new Set(['success', 'partial', 'failed', 'already_running']);
const READINESS_STATES = new Set(['clear', 'resumable-local', 'review-required', 'not-checked']);

function safeCounter(value: unknown): number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : 0;
}

function nullableCounter(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function safeCode(value: unknown): string | undefined {
  return typeof value === 'string' && SAFE_CODE_PATTERN.test(value) ? value : undefined;
}

function validDate(value: unknown): value is Date {
  return value instanceof Date && Number.isFinite(value.getTime());
}

function defaultScheduleTimeout(callback: () => void, milliseconds: number): () => void {
  const handle = setTimeout(callback, milliseconds);
  return () => clearTimeout(handle);
}

function readinessEventFields(result: SyncReadinessResult): Pick<
  SchedulerEvent,
  'status' | 'state' | 'runningLogs' | 'partialLogs' | 'failedLogs' | 'externalValidation' | 'blockers'
> {
  const blockers = Array.isArray(result?.blockers)
    ? result.blockers.map((blocker) => safeCode(blocker)).filter((blocker): blocker is string => Boolean(blocker))
    : [];
  return {
    status: result?.status === 'verified' ? 'verified' : 'incomplete',
    state: typeof result?.state === 'string' && READINESS_STATES.has(result.state)
      ? result.state
      : 'not-checked',
    runningLogs: nullableCounter(result?.runningLogs),
    partialLogs: nullableCounter(result?.partialLogs),
    failedLogs: nullableCounter(result?.failedLogs),
    externalValidation: 'not-checked',
    blockers,
  };
}

/** Pure readiness gate: only locally verified clear/resumable states may run. */
export function isReadinessAllowed(result: SyncReadinessResult | null | undefined): boolean {
  return Boolean(
    result &&
    result.status === 'verified' &&
    (result.state === 'clear' || result.state === 'resumable-local') &&
    Array.isArray(result.blockers) &&
    result.blockers.length === 0
  );
}

/**
 * Scheduler lifecycle and policy layer. It never performs ingestion itself:
 * every accepted tick delegates to the existing SyncService.
 */
export class SyncScheduler {
  private readonly dependencies: SyncSchedulerDependencies;
  private readonly scheduleTimeout: (callback: () => void, milliseconds: number) => () => void;
  private state: SchedulerState;
  private stopRequested = false;
  private stopPromise: Promise<void> | null = null;
  private timerHandle: SchedulerTimerHandle | null = null;
  private activeTickPromise: Promise<void> | null = null;
  private activeAbortController: AbortController | null = null;
  private service: SchedulerSyncService | null = null;
  private consecutiveFailures = 0;

  constructor(dependencies: SyncSchedulerDependencies) {
    this.dependencies = dependencies;
    this.scheduleTimeout = dependencies.scheduleTimeout ?? defaultScheduleTimeout;
    this.state = dependencies.config.enabled ? 'idle' : 'disabled';
  }

  getState(): SchedulerState {
    return this.state;
  }

  isArmed(): boolean {
    return this.state === 'running' && this.timerHandle !== null;
  }

  getConsecutiveFailures(): number {
    return this.consecutiveFailures;
  }

  async start(): Promise<boolean> {
    if (!this.dependencies.config.enabled) {
      this.state = 'disabled';
      return false;
    }
    if (this.stopRequested || this.state !== 'idle') return false;

    this.state = 'starting';
    let readiness: SyncReadinessResult;
    try {
      readiness = await this.dependencies.checkReadiness();
    } catch {
      if (!this.stopRequested) {
        this.emit({
          event: 'SCHEDULER_STARTUP_FAILED',
          errorCode: 'SCHEDULER_READINESS_CHECK_FAILED',
        });
      }
      this.state = 'stopped';
      return false;
    }

    if (this.stopRequested) {
      this.state = 'stopped';
      return false;
    }
    if (!isReadinessAllowed(readiness)) {
      this.emit({
        event: 'SCHEDULER_STARTUP_BLOCKED',
        ...readinessEventFields(readiness),
      });
      this.state = 'stopped';
      return false;
    }

    let handle: SchedulerTimerHandle;
    try {
      handle = await this.dependencies.timer.schedule({
        expression: this.dependencies.config.cronExpression,
        timeZone: this.dependencies.config.timeZone,
        onTick: (tick) => this.handleTick(tick),
      });
    } catch {
      this.emit({
        event: 'SCHEDULER_TIMER_START_FAILED',
        errorCode: 'SCHEDULER_TIMER_START_FAILED',
      });
      this.state = 'stopped';
      return false;
    }

    if (this.stopRequested) {
      await this.stopTimerHandle(handle);
      this.state = 'stopped';
      return false;
    }

    this.timerHandle = handle;
    this.state = 'running';
    const nextRun = handle.getNextRun?.() ?? null;
    const event: SchedulerEvent = { event: 'SCHEDULER_ARMED' };
    if (validDate(nextRun)) event.nextRunAt = nextRun.toISOString();
    this.emit(event);
    return true;
  }

  async stop(options: { abort?: boolean } = {}): Promise<void> {
    const abort = options.abort ?? true;
    this.stopRequested = true;
    if (abort) this.activeAbortController?.abort();
    if (this.stopPromise) return this.stopPromise;
    if (this.state === 'stopped' && !this.timerHandle && !this.activeTickPromise) return;

    this.state = 'stopping';
    const handle = this.timerHandle;
    this.timerHandle = null;
    this.stopPromise = (async () => {
      await this.stopTimerHandle(handle);
      if (abort) this.activeAbortController?.abort();
      const active = this.activeTickPromise;
      if (active) {
        try {
          await active;
        } catch {
          // A tick catches its own failures; cleanup still completes.
        }
      }
      this.state = 'stopped';
    })();
    return this.stopPromise;
  }

  private get now(): Date {
    return this.dependencies.now ? this.dependencies.now() : new Date();
  }

  private emit(event: SchedulerEvent): void {
    try {
      this.dependencies.writeEvent?.(event);
    } catch {
      // Logging must never break the scheduler lifecycle.
    }
  }

  private async stopTimerHandle(handle: SchedulerTimerHandle | null): Promise<void> {
    if (!handle) return;
    let failed = false;
    try {
      await handle.stop();
    } catch {
      failed = true;
    }
    if (handle.destroy) {
      try {
        await handle.destroy();
      } catch {
        failed = true;
      }
    }
    if (failed) {
      this.emit({
        event: 'SCHEDULER_TIMER_STOP_FAILED',
        errorCode: 'SCHEDULER_TIMER_STOP_FAILED',
      });
    }
  }

  private async handleTick(tick: SchedulerTimerTick): Promise<void> {
    if (this.stopRequested || this.state !== 'running') return;
    if (this.activeTickPromise) {
      this.emit({ event: 'SCHEDULER_TICK_SKIPPED_IN_FLIGHT' });
      return;
    }

    const triggeredAt = validDate(tick?.triggeredAt) ? tick.triggeredAt : this.now;
    const scheduledAt = validDate(tick?.scheduledAt) ? tick.scheduledAt : null;
    if (
      scheduledAt &&
      triggeredAt.getTime() - scheduledAt.getTime() > SCHEDULER_STALE_TICK_TOLERANCE_MS
    ) {
      this.emit({ event: 'SCHEDULER_STALE_TICK_SKIPPED' });
      return;
    }

    let tickPromise: Promise<void>;
    tickPromise = this.runTick()
      .catch(() => {
        this.emit({
          event: 'SCHEDULER_RUN_FAILED',
          errorCode: 'SYNC_OPERATION_FAILED',
        });
        return this.recordFailure();
      })
      .finally(() => {
        if (this.activeTickPromise === tickPromise) this.activeTickPromise = null;
      });
    this.activeTickPromise = tickPromise;
    await tickPromise;
  }

  private async runTick(): Promise<void> {
    let readiness: SyncReadinessResult;
    try {
      readiness = await this.dependencies.checkReadiness();
    } catch {
      if (!this.stopRequested) {
        this.emit({
          event: 'SCHEDULER_READINESS_FAILED',
          errorCode: 'SCHEDULER_READINESS_CHECK_FAILED',
        });
      }
      return;
    }

    if (this.stopRequested) return;
    if (!isReadinessAllowed(readiness)) {
      this.emit({
        event: 'SCHEDULER_RUN_BLOCKED',
        ...readinessEventFields(readiness),
      });
      return;
    }

    let service: SchedulerSyncService;
    try {
      service = await this.getService();
    } catch {
      this.emit({
        event: 'SCHEDULER_RUN_FAILED',
        errorCode: 'SYNC_OPERATION_FAILED',
      });
      if (!this.stopRequested) await this.recordFailure();
      return;
    }
    if (this.stopRequested) return;

    const controller = new AbortController();
    this.activeAbortController = controller;
    let timedOut = false;
    const cancelTimeout = this.scheduleTimeout(() => {
      if (timedOut) return;
      timedOut = true;
      this.emit({ event: 'SCHEDULER_RUN_TIMEOUT' });
      controller.abort();
    }, this.dependencies.config.runTimeoutMs);

    let rawResult: SyncServiceResult;
    try {
      rawResult = await service.run(controller.signal);
    } catch {
      this.emit({
        event: 'SCHEDULER_RUN_FAILED',
        errorCode: 'SYNC_OPERATION_FAILED',
      });
      cancelTimeout();
      if (this.activeAbortController === controller) this.activeAbortController = null;
      if (!this.stopRequested) await this.recordFailure();
      return;
    }

    cancelTimeout();
    if (this.activeAbortController === controller) this.activeAbortController = null;

    const status = typeof rawResult?.status === 'string' && RESULT_STATUSES.has(rawResult.status)
      ? rawResult.status
      : 'failed';
    const explicitErrorCode = safeCode(rawResult?.errorCode);
    const errorCode = status === 'failed'
      ? explicitErrorCode ?? 'SYNC_OPERATION_FAILED'
      : explicitErrorCode;
    const event: SchedulerEvent = {
      event: 'SCHEDULER_RUN_COMPLETED',
      status,
      pagesFetched: safeCounter(rawResult?.pagesFetched),
      fetchedCount: safeCounter(rawResult?.fetchedCount),
      insertedCount: safeCounter(rawResult?.insertedCount),
      updatedCount: safeCounter(rawResult?.updatedCount),
      failedCount: safeCounter(rawResult?.failedCount),
    };
    if (errorCode) event.errorCode = errorCode;
    this.emit(event);

    if (this.stopRequested || status === 'already_running') return;

    const failedRun = status === 'failed' ||
      timedOut ||
      (status === 'partial' && errorCode !== undefined);
    if (failedRun) {
      await this.recordFailure();
    } else {
      this.consecutiveFailures = 0;
    }
  }

  private async getService(): Promise<SchedulerSyncService> {
    if (this.service) return this.service;
    const created = await this.dependencies.createService();
    this.service = created;
    return created;
  }

  private async recordFailure(): Promise<void> {
    if (this.stopRequested || this.state !== 'running') return;
    this.consecutiveFailures += 1;
    if (this.consecutiveFailures < this.dependencies.config.maxConsecutiveFailures) return;

    const handle = this.timerHandle;
    this.state = 'paused';
    this.emit({
      event: 'SCHEDULER_PAUSED_CONSECUTIVE_FAILURES',
      consecutiveFailures: this.consecutiveFailures,
    });
    await this.stopTimerHandle(handle);
    if (this.timerHandle === handle) this.timerHandle = null;
  }
}

/** Timezone-aware node-cron adapter isolated behind the scheduler timer contract. */
export class NodeCronTimer implements SchedulerTimer {
  schedule(input: {
    expression: string;
    timeZone: string;
    onTick: (tick: SchedulerTimerTick) => void | Promise<void>;
  }): SchedulerTimerHandle {
    const task: ScheduledTask = nodeCron.schedule(
      input.expression,
      (context) => {
        const triggeredAt = validDate(context?.triggeredAt) ? context.triggeredAt : new Date();
        const scheduledAt = validDate(context?.date) ? context.date : null;
        return input.onTick({ scheduledAt, triggeredAt });
      },
      {
        name: 'facebook-sync-scheduler',
        timezone: input.timeZone,
        unref: true,
        missedExecutionTolerance: SCHEDULER_STALE_TICK_TOLERANCE_MS,
        suppressMissedWarning: true,
      }
    );
    return {
      stop: () => task.stop(),
      destroy: () => task.destroy(),
      getNextRun: () => task.getNextRun(),
    };
  }
}

export function createNodeCronTimer(): SchedulerTimer {
  return new NodeCronTimer();
}
