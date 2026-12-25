import type { SyncServiceResult } from './syncService.js';

type OperatorSyncService = { run(): Promise<SyncServiceResult> };
type ServiceFactory = () => Promise<OperatorSyncService>;
type OutputWriter = (line: string) => void;
type PoolCloser = () => Promise<void>;

export interface OperatorCliOptions {
  createService?: ServiceFactory;
  writeLine?: OutputWriter;
  closePool?: PoolCloser;
}

const RESULT_STATUSES = new Set(['success', 'partial', 'failed', 'already_running']);
const SAFE_ERROR_CODE = /^[A-Z0-9_]{1,80}$/;

function safeCounter(value: unknown): number {
  return Number.isSafeInteger(value) && (value as number) >= 0 ? value as number : 0;
}

function safeStatus(value: unknown): SyncServiceResult['status'] {
  return typeof value === 'string' && RESULT_STATUSES.has(value)
    ? value as SyncServiceResult['status']
    : 'failed';
}

function exitCodeFor(status: SyncServiceResult['status']): number {
  if (status === 'success') return 0;
  if (status === 'partial') return 2;
  if (status === 'already_running') return 3;
  return 1;
}

async function createDefaultService(): Promise<OperatorSyncService> {
  const { createDefaultSyncService } = await import('./syncService.js');
  return createDefaultSyncService();
}

async function closeDefaultPool(): Promise<void> {
  const { pool } = await import('../db/pool.js');
  await pool.end();
}

/** Runs the PostgreSQL ingestion service and emits a strict, secret-free summary only. */
export async function runOperatorSyncCli(options: OperatorCliOptions = {}): Promise<number> {
  const createService = options.createService ?? createDefaultService;
  const writeLine = options.writeLine ?? ((line) => console.info(line));
  const closePool = options.closePool ?? closeDefaultPool;
  let summary: Record<string, string | number> = {
    status: 'failed',
    pagesFetched: 0,
    fetchedCount: 0,
    insertedCount: 0,
    updatedCount: 0,
    failedCount: 0,
    errorCode: 'OPERATOR_SYNC_FAILED',
  };
  let exitCode = 1;

  try {
    const result = await (await createService()).run();
    const status = safeStatus(result.status);
    summary = {
      status,
      pagesFetched: safeCounter(result.pagesFetched),
      fetchedCount: safeCounter(result.fetchedCount),
      insertedCount: safeCounter(result.insertedCount),
      updatedCount: safeCounter(result.updatedCount),
      failedCount: safeCounter(result.failedCount),
    };
    if (typeof result.errorCode === 'string' && SAFE_ERROR_CODE.test(result.errorCode)) {
      summary.errorCode = result.errorCode;
    } else {
      delete summary.errorCode;
    }
    exitCode = exitCodeFor(status);
  } catch {
    // Do not print the thrown error: it may include credentials or connection details.
  } finally {
    try {
      await closePool();
    } catch {
      summary.cleanupErrorCode = 'POOL_SHUTDOWN_FAILED';
      if (summary.status === 'success') {
        summary.status = 'failed';
        summary.errorCode = 'POOL_SHUTDOWN_FAILED';
        exitCode = 1;
      }
    }
  }

  try {
    writeLine(JSON.stringify(summary));
  } catch {
    return 1;
  }
  return exitCode;
}
