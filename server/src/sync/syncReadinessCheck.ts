import type { SyncConfig } from './syncConfig.js';
import { inspectCheckpointSnapshot } from './checkpointInspection.js';
import { readSyncLogSnapshot } from './syncLogSnapshot.js';
import {
  createNotCheckedCheckpointSnapshot,
  createUnavailableSyncLogSnapshot,
  evaluateSyncReadiness,
  type CheckpointSnapshot,
  type SyncReadinessResult,
} from './syncReadiness.js';

export interface RuntimeReadinessQueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number | null;
}

export interface RuntimeReadinessClient {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<RuntimeReadinessQueryResult<Row>>;
  release(error?: Error | boolean): void;
}

export interface RuntimeReadinessPool {
  connect(): Promise<RuntimeReadinessClient>;
}

export interface SyncReadinessCheckOptions {
  inspectCheckpoint?: (config: SyncConfig) => Promise<CheckpointSnapshot>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function configurationUnavailable(config: SyncConfig): SyncReadinessResult {
  return evaluateSyncReadiness({
    target: { externalPageId: config.pageId, internalPageId: '' },
    expectedGraphApiVersion: config.graphApiVersion,
    syncLogs: createUnavailableSyncLogSnapshot(),
    checkpoint: createNotCheckedCheckpointSnapshot(),
  });
}

function failClosedResult(config: SyncConfig, targetInternalPageId: string | null): SyncReadinessResult {
  if (!targetInternalPageId) return configurationUnavailable(config);
  return evaluateSyncReadiness({
    target: { externalPageId: config.pageId, internalPageId: targetInternalPageId },
    expectedGraphApiVersion: config.graphApiVersion,
    syncLogs: createUnavailableSyncLogSnapshot(),
    checkpoint: createNotCheckedCheckpointSnapshot(),
  });
}

/**
 * Runtime readiness gate used by the scheduler.
 *
 * Uses one caller-owned client inside an explicit read-only transaction, executes
 * SELECT-only snapshot queries, uses non-mutating checkpoint inspection, rolls
 * back, and releases the client. It never ends the pool, writes data, calls
 * Meta, or calls the one-shot verifier.
 */
export async function runSyncReadinessCheck(
  pool: RuntimeReadinessPool,
  config: SyncConfig,
  options: SyncReadinessCheckOptions = {}
): Promise<SyncReadinessResult> {
  const inspectCheckpoint = options.inspectCheckpoint ?? inspectCheckpointSnapshot;
  let client: RuntimeReadinessClient | undefined;
  let beginAttempted = false;
  let primaryFailure = false;
  let cleanupFailure = false;
  let targetInternalPageId: string | null = null;
  let result: SyncReadinessResult | null = null;

  try {
    client = await pool.connect();
    await client.query('BEGIN TRANSACTION READ ONLY');
    beginAttempted = true;

    const pageResult = await client.query<Record<string, unknown>>(
      `SELECT id, external_page_id, is_active
       FROM public.facebook_pages
       WHERE external_page_id = $1;`,
      [config.pageId]
    );
    const pageRows = Array.isArray(pageResult?.rows) ? pageResult.rows : [];
    const pageRow = pageRows.length === 1 ? pageRows[0] : undefined;
    const candidateId = typeof pageRow?.id === 'string' ? pageRow.id : null;
    const targetPageReady = pageRows.length === 1 &&
      candidateId !== null &&
      UUID_PATTERN.test(candidateId) &&
      pageRow?.external_page_id === config.pageId &&
      pageRow?.is_active === true;

    if (!targetPageReady || !candidateId) {
      result = configurationUnavailable(config);
    } else {
      targetInternalPageId = candidateId.toLowerCase();
      const syncLogs = await readSyncLogSnapshot(client, targetInternalPageId);
      const checkpoint = await inspectCheckpoint(config);
      result = evaluateSyncReadiness({
        target: { externalPageId: config.pageId, internalPageId: targetInternalPageId },
        expectedGraphApiVersion: config.graphApiVersion,
        syncLogs,
        checkpoint,
      });
    }
  } catch {
    primaryFailure = true;
  } finally {
    let rollbackFailed = false;
    if (client && beginAttempted) {
      try {
        await client.query('ROLLBACK');
      } catch {
        rollbackFailed = true;
        cleanupFailure = true;
      }
    }
    if (client) {
      try {
        client.release(rollbackFailed ? new Error('READINESS_ROLLBACK_FAILED') : undefined);
      } catch {
        cleanupFailure = true;
      }
    }
  }

  if (primaryFailure || cleanupFailure || !result) {
    return failClosedResult(config, targetInternalPageId);
  }
  return result;
}
