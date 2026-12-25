const MAX_POSTGRES_INTEGER = 2_147_483_647;
const MAX_ERROR_MESSAGE_LENGTH = 1_000;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const STATUSES = ['running', 'success', 'partial', 'failed'] as const;
type SyncLogStatus = (typeof STATUSES)[number];
type FinalSyncLogStatus = Exclude<SyncLogStatus, 'running'>;

export interface SyncLogRow {
  id: string;
  page_id: string;
  status: SyncLogStatus;
  fetched_count: number;
  inserted_count: number;
  updated_count: number;
  failed_count: number;
  error_message: string | null;
  started_at: string | Date;
  completed_at: string | Date | null;
}

interface SyncLogQueryResult {
  rows: SyncLogRow[];
  rowCount: number | null;
}

/** Minimal pg Pool/PoolClient-compatible contract. Methods never own transaction boundaries. */
export interface SyncLogQueryClient {
  query(text: string, values?: unknown[]): Promise<SyncLogQueryResult>;
}

export interface SyncLogCounterDelta {
  fetched?: number;
  inserted?: number;
  updated?: number;
  failed?: number;
}

export interface SyncCompletionFacts {
  committedPosts: number;
  failedRows: number;
  recoverableFailures: number;
  hasMorePages: boolean;
}

export class SyncLogRepositoryError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'SyncLogRepositoryError';
    this.code = code;
  }
}

function assertUuid(value: string, code: string): void {
  if (!UUID_PATTERN.test(value)) throw new SyncLogRepositoryError(code);
}

function assertCounter(value: number, code: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > MAX_POSTGRES_INTEGER) {
    throw new SyncLogRepositoryError(code);
  }
}

function assertStatus(value: string): asserts value is SyncLogStatus {
  if (!STATUSES.includes(value as SyncLogStatus)) throw new SyncLogRepositoryError('INVALID_SYNC_LOG_STATUS');
}

/**
 * Produces a bounded message suitable for the sync_logs.error_message column.
 * Known secret values, bearer credentials, URL values, and credential assignments are removed.
 */
export function sanitizeSyncLogError(value: unknown, sensitiveValues: readonly string[] = []): string {
  let message = typeof value === 'string' ? value : 'Synchronization failed; details omitted.';
  for (const secret of sensitiveValues) {
    if (secret) message = message.split(secret).join('[REDACTED]');
  }
  message = message
    .replace(/\bBearer\s+[^\s,;]+/gi, 'Bearer [REDACTED]')
    .replace(/\b(access_token|refresh_token|authorization|password|secret|token)\s*[:=]\s*(?:"[^"]*"|'[^']*'|[^\s,;]+)/gi, '$1=[REDACTED]')
    .replace(/https?:\/\/[^\s<>"']+/gi, '[URL redacted]')
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!message) message = 'Synchronization failed; details omitted.';
  return message.slice(0, MAX_ERROR_MESSAGE_LENGTH);
}

function normalizeDeltas(delta: SyncLogCounterDelta): Required<SyncLogCounterDelta> {
  const normalized = {
    fetched: delta.fetched ?? 0,
    inserted: delta.inserted ?? 0,
    updated: delta.updated ?? 0,
    failed: delta.failed ?? 0,
  };
  for (const value of Object.values(normalized)) assertCounter(value, 'INVALID_SYNC_LOG_COUNTER');
  return normalized;
}

function completionStatus(value: string): FinalSyncLogStatus {
  assertStatus(value);
  if (value === 'running') throw new SyncLogRepositoryError('INVALID_SYNC_LOG_TRANSITION');
  return value;
}

const RETURNING_COLUMNS = `id, page_id, status, fetched_count, inserted_count,
  updated_count, failed_count, error_message, started_at, completed_at`;

export class SyncLogRepository {
  private readonly database: SyncLogQueryClient;

  constructor(database: SyncLogQueryClient) {
    this.database = database;
  }

  async createRunningLog(pageId: string, client: SyncLogQueryClient = this.database): Promise<SyncLogRow> {
    assertUuid(pageId, 'INVALID_PAGE_ID');
    const result = await client.query(
      `INSERT INTO public.sync_logs (page_id, status)
       VALUES ($1::uuid, 'running')
       RETURNING ${RETURNING_COLUMNS};`,
      [pageId]
    );
    if (!result.rows[0]) throw new SyncLogRepositoryError('SYNC_LOG_CREATE_FAILED');
    return result.rows[0];
  }

  /** Add non-negative deltas only; an overflow or non-running log is rejected by the guarded UPDATE. */
  async incrementCounters(
    logId: string,
    delta: SyncLogCounterDelta,
    client: SyncLogQueryClient = this.database
  ): Promise<SyncLogRow> {
    assertUuid(logId, 'INVALID_SYNC_LOG_ID');
    const counters = normalizeDeltas(delta);
    const result = await client.query(
      `UPDATE public.sync_logs
       SET fetched_count = fetched_count + $2::integer,
           inserted_count = inserted_count + $3::integer,
           updated_count = updated_count + $4::integer,
           failed_count = failed_count + $5::integer
       WHERE id = $1::uuid
         AND status = 'running'
         AND fetched_count <= $6::bigint - $2::integer
         AND inserted_count <= $6::bigint - $3::integer
         AND updated_count <= $6::bigint - $4::integer
         AND failed_count <= $6::bigint - $5::integer
       RETURNING ${RETURNING_COLUMNS};`,
      [logId, counters.fetched, counters.inserted, counters.updated, counters.failed, MAX_POSTGRES_INTEGER]
    );
    if (!result.rows[0]) throw new SyncLogRepositoryError('SYNC_LOG_NOT_RUNNING_OR_COUNTER_OVERFLOW');
    return result.rows[0];
  }

  async recordError(
    logId: string,
    error: unknown,
    client: SyncLogQueryClient = this.database,
    sensitiveValues: readonly string[] = []
  ): Promise<SyncLogRow> {
    assertUuid(logId, 'INVALID_SYNC_LOG_ID');
    const errorMessage = sanitizeSyncLogError(error, sensitiveValues);
    const result = await client.query(
      `UPDATE public.sync_logs
       SET error_message = $2::text
       WHERE id = $1::uuid AND status = 'running'
       RETURNING ${RETURNING_COLUMNS};`,
      [logId, errorMessage]
    );
    if (!result.rows[0]) throw new SyncLogRepositoryError('SYNC_LOG_NOT_RUNNING_OR_NOT_FOUND');
    return result.rows[0];
  }

  async complete(
    logId: string,
    status: string,
    facts: SyncCompletionFacts,
    errorMessage: unknown = null,
    client: SyncLogQueryClient = this.database,
    sensitiveValues: readonly string[] = []
  ): Promise<SyncLogRow> {
    assertUuid(logId, 'INVALID_SYNC_LOG_ID');
    const finalStatus = completionStatus(status);
    assertCounter(facts.committedPosts, 'INVALID_COMPLETION_FACTS');
    assertCounter(facts.failedRows, 'INVALID_COMPLETION_FACTS');
    assertCounter(facts.recoverableFailures, 'INVALID_COMPLETION_FACTS');
    if (typeof facts.hasMorePages !== 'boolean') throw new SyncLogRepositoryError('INVALID_COMPLETION_FACTS');

    if (finalStatus === 'success' && (facts.failedRows !== 0 || facts.hasMorePages)) {
      throw new SyncLogRepositoryError('INVALID_SUCCESS_COMPLETION');
    }
    if (finalStatus === 'partial' && !facts.hasMorePages && (facts.committedPosts === 0 || facts.recoverableFailures === 0)) {
      throw new SyncLogRepositoryError('INVALID_PARTIAL_COMPLETION');
    }
    if (finalStatus === 'failed' && facts.committedPosts !== 0) {
      throw new SyncLogRepositoryError('INVALID_FAILED_COMPLETION');
    }

    const sanitizedError = errorMessage === null ? null : sanitizeSyncLogError(errorMessage, sensitiveValues);
    const result = await client.query(
      `UPDATE public.sync_logs
       SET status = $2::varchar(30),
           error_message = COALESCE($3::text, error_message),
           completed_at = now()
       WHERE id = $1::uuid
         AND status = 'running'
         AND ($2::varchar(30) <> 'success' OR failed_count = 0)
       RETURNING ${RETURNING_COLUMNS};`,
      [logId, finalStatus, sanitizedError]
    );
    if (!result.rows[0]) throw new SyncLogRepositoryError('SYNC_LOG_NOT_RUNNING_OR_SUCCESS_HAS_FAILURES');
    return result.rows[0];
  }

  async getById(logId: string, client: SyncLogQueryClient = this.database): Promise<SyncLogRow | null> {
    assertUuid(logId, 'INVALID_SYNC_LOG_ID');
    const result = await client.query(
      `SELECT ${RETURNING_COLUMNS}
       FROM public.sync_logs
       WHERE id = $1::uuid
       LIMIT 1;`,
      [logId]
    );
    return result.rows[0] ?? null;
  }
}

/** Lazily wires to the shared pool; callers can still pass a transaction PoolClient per method. */
export async function createSyncLogRepository(): Promise<SyncLogRepository> {
  const { pool } = await import('../db/pool.js');
  return new SyncLogRepository(pool);
}
