import type { CompletedPartialSyncLog, SyncLogSnapshot } from './syncReadiness.js';

export interface SyncLogSnapshotQueryClient {
  query<Row = Record<string, unknown>>(
    text: string,
    values?: unknown[]
  ): Promise<{ rows: Row[]; rowCount: number | null }>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const RUNNING_FAILED_COUNTS_SQL = `SELECT
  count(*) FILTER (WHERE status = 'running') AS running_count,
  count(*) FILTER (WHERE status = 'failed' AND page_id = $1::uuid) AS failed_count
FROM public.sync_logs;`;

const PARTIAL_LOGS_SQL = `SELECT id, page_id, status, fetched_count, inserted_count, updated_count, failed_count,
       started_at, completed_at
FROM public.sync_logs
WHERE status = 'partial'
ORDER BY completed_at DESC NULLS LAST, started_at DESC, id DESC;`;

function safeText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function safeNonNegativeCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim());
    if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
  }
  return null;
}

function safeUuid(value: unknown): string | null {
  const text = safeText(value);
  return text !== null && UUID_PATTERN.test(text) ? text.toLowerCase() : null;
}

function safeTimestamp(value: unknown): string | null {
  if (value instanceof Date) {
    return Number.isFinite(value.getTime()) ? value.toISOString() : null;
  }
  if (typeof value !== 'string') return null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? new Date(parsed).toISOString() : null;
}

function compareCompletedPartials(a: CompletedPartialSyncLog, b: CompletedPartialSyncLog): number {
  if (a.completedAt !== b.completedAt) return a.completedAt < b.completedAt ? 1 : -1;
  if (a.startedAt !== b.startedAt) return a.startedAt < b.startedAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function unavailableSnapshot(malformed: boolean): SyncLogSnapshot {
  return {
    available: false,
    malformed,
    runningLogs: null,
    partialLogs: null,
    failedLogs: null,
    completedPartials: [],
    malformedPartialLogs: 0,
  };
}

/**
 * Reads only a sanitized, read-only snapshot of Sync Log state using the caller's client.
 * The caller owns the transaction, rollback, release, and pool lifecycle.
 */
export async function readSyncLogSnapshot(
  client: SyncLogSnapshotQueryClient,
  targetInternalPageId: string
): Promise<SyncLogSnapshot> {
  const targetPageId = safeUuid(targetInternalPageId);
  if (!targetPageId) return unavailableSnapshot(true);

  const countsResult = await client.query<Record<string, unknown>>(RUNNING_FAILED_COUNTS_SQL, [targetPageId]);
  const partialsResult = await client.query<Record<string, unknown>>(PARTIAL_LOGS_SQL);
  const countsRows = Array.isArray(countsResult?.rows) ? countsResult.rows : null;
  const countRow = countsRows?.length === 1 ? countsRows[0] : undefined;
  const runningLogs = safeNonNegativeCount(countRow?.running_count);
  const failedLogs = safeNonNegativeCount(countRow?.failed_count);
  let malformedSnapshot = countsRows === null ||
    countsRows.length !== 1 ||
    runningLogs === null ||
    failedLogs === null;
  const partialRows = Array.isArray(partialsResult?.rows) ? partialsResult.rows : null;
  if (partialRows === null) malformedSnapshot = true;

  let partialLogs = 0;
  let malformedPartialLogs = 0;
  const completedPartials: CompletedPartialSyncLog[] = [];

  for (const row of partialRows ?? []) {
    if (row === null || typeof row !== 'object' || Array.isArray(row)) {
      malformedSnapshot = true;
      continue;
    }
    const id = safeUuid(row.id);
    const pageId = safeUuid(row.page_id);
    if (row.status !== 'partial') {
      malformedSnapshot = true;
      continue;
    }
    const counters = [
      safeNonNegativeCount(row.fetched_count),
      safeNonNegativeCount(row.inserted_count),
      safeNonNegativeCount(row.updated_count),
      safeNonNegativeCount(row.failed_count),
    ];
    const startedAt = safeTimestamp(row.started_at);
    const hasCompletedAt = row.completed_at !== null && row.completed_at !== undefined;
    const completedAt = hasCompletedAt ? safeTimestamp(row.completed_at) : null;

    if (pageId === targetPageId) partialLogs += 1;

    const valid = id !== null &&
      pageId !== null &&
      counters.every((value) => value !== null) &&
      startedAt !== null &&
      hasCompletedAt &&
      completedAt !== null;

    if (!valid) {
      malformedPartialLogs += 1;
      continue;
    }
    if (pageId === targetPageId) {
      completedPartials.push({
        id,
        pageId,
        startedAt,
        completedAt: completedAt as string,
      });
    }
  }

  completedPartials.sort(compareCompletedPartials);

  return {
    available: true,
    malformed: malformedSnapshot,
    runningLogs,
    partialLogs,
    failedLogs,
    completedPartials,
    malformedPartialLogs,
  };
}
