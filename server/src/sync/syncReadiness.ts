export type SyncReadinessStatus = 'verified' | 'incomplete';
export type SyncReadinessState = 'clear' | 'resumable-local' | 'review-required' | 'not-checked';

export type SyncReadinessBlockerCode =
  | 'READINESS_CONFIGURATION_UNAVAILABLE'
  | 'SYNC_LOGS_UNAVAILABLE'
  | 'SYNC_LOGS_MALFORMED'
  | 'RUNNING_SYNC_LOG'
  | 'MALFORMED_PARTIAL_LOG'
  | 'PARTIAL_WITHOUT_CHECKPOINT'
  | 'PARTIAL_WITHOUT_COMPLETED_LOG'
  | 'CHECKPOINT_NOT_CHECKED'
  | 'CHECKPOINT_UNREADABLE'
  | 'CHECKPOINT_INVALID'
  | 'CHECKPOINT_PAGE_MISMATCH'
  | 'CHECKPOINT_GRAPH_VERSION_MISMATCH'
  | 'ORPHAN_CHECKPOINT'
  | 'CHECKPOINT_LATEST_PARTIAL_MISMATCH';

export type CheckpointInspectionStatus = 'valid' | 'absent' | 'invalid' | 'unreadable' | 'not-checked';

export interface CompletedPartialSyncLog {
  id: string;
  pageId: string;
  startedAt: string;
  completedAt: string;
}

export interface SyncLogSnapshot {
  available: boolean;
  malformed: boolean;
  runningLogs: number | null;
  partialLogs: number | null;
  failedLogs: number | null;
  completedPartials: readonly CompletedPartialSyncLog[];
  malformedPartialLogs: number;
}

export interface CheckpointSnapshot {
  status: CheckpointInspectionStatus;
  schemaValid: boolean | null;
  formatVersionMatches: boolean | null;
  pageMatches: boolean | null;
  graphApiVersionMatches: boolean | null;
  syncRunIdValid: boolean | null;
  pageOrdinalValid: boolean | null;
  continuationValid: boolean | null;
  credentialsAbsent: boolean | null;
  syncRunId: string | null;
  reasonCode: string | null;
}

export interface SyncReadinessTarget {
  externalPageId: string;
  internalPageId: string;
}

export interface SyncReadinessInput {
  target: SyncReadinessTarget;
  expectedGraphApiVersion: string;
  syncLogs: SyncLogSnapshot;
  checkpoint: CheckpointSnapshot;
}

export interface SyncReadinessCheckpointResult {
  status: CheckpointInspectionStatus;
  schemaValid: boolean | null;
  formatVersionMatches: boolean | null;
  pageMatches: boolean | null;
  graphApiVersionMatches: boolean | null;
  syncRunIdValid: boolean | null;
  pageOrdinalValid: boolean | null;
  continuationValid: boolean | null;
  credentialsAbsent: boolean | null;
  matchesLatestPartial: boolean | null;
  reasonCode: string | null;
}

export interface SyncReadinessResult {
  status: SyncReadinessStatus;
  state: SyncReadinessState;
  runningLogs: number | null;
  partialLogs: number | null;
  failedLogs: number | null;
  latestPartialLogId: string | null;
  checkpoint: SyncReadinessCheckpointResult;
  externalValidation: 'not-checked';
  blockers: readonly SyncReadinessBlockerCode[];
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const GRAPH_VERSION_PATTERN = /^v\d+\.\d+$/;

export function createUnavailableSyncLogSnapshot(): SyncLogSnapshot {
  return {
    available: false,
    malformed: false,
    runningLogs: null,
    partialLogs: null,
    failedLogs: null,
    completedPartials: [],
    malformedPartialLogs: 0,
  };
}

export function createNotCheckedCheckpointSnapshot(): CheckpointSnapshot {
  return {
    status: 'not-checked',
    schemaValid: null,
    formatVersionMatches: null,
    pageMatches: null,
    graphApiVersionMatches: null,
    syncRunIdValid: null,
    pageOrdinalValid: null,
    continuationValid: null,
    credentialsAbsent: null,
    syncRunId: null,
    reasonCode: null,
  };
}

function compareCompletedPartials(a: CompletedPartialSyncLog, b: CompletedPartialSyncLog): number {
  if (a.completedAt !== b.completedAt) return a.completedAt < b.completedAt ? 1 : -1;
  if (a.startedAt !== b.startedAt) return a.startedAt < b.startedAt ? 1 : -1;
  return a.id < b.id ? 1 : a.id > b.id ? -1 : 0;
}

function checkpointResult(
  checkpoint: CheckpointSnapshot,
  latestPartialLogId: string | null
): SyncReadinessCheckpointResult {
  const matchesLatestPartial = latestPartialLogId !== null && checkpoint.syncRunId !== null
    ? checkpoint.syncRunId.toLowerCase() === latestPartialLogId.toLowerCase()
    : null;
  return {
    status: checkpoint.status,
    schemaValid: checkpoint.schemaValid,
    formatVersionMatches: checkpoint.formatVersionMatches,
    pageMatches: checkpoint.pageMatches,
    graphApiVersionMatches: checkpoint.graphApiVersionMatches,
    syncRunIdValid: checkpoint.syncRunIdValid,
    pageOrdinalValid: checkpoint.pageOrdinalValid,
    continuationValid: checkpoint.continuationValid,
    credentialsAbsent: checkpoint.credentialsAbsent,
    matchesLatestPartial,
    reasonCode: checkpoint.reasonCode,
  };
}

function result(
  status: SyncReadinessStatus,
  state: SyncReadinessState,
  syncLogs: SyncLogSnapshot,
  checkpoint: SyncReadinessCheckpointResult,
  latestPartialLogId: string | null,
  blockers: readonly SyncReadinessBlockerCode[]
): SyncReadinessResult {
  return {
    status,
    state,
    runningLogs: syncLogs.runningLogs,
    partialLogs: syncLogs.partialLogs,
    failedLogs: syncLogs.failedLogs,
    latestPartialLogId,
    checkpoint,
    externalValidation: 'not-checked',
    blockers: [...new Set(blockers)],
  };
}

function checkpointFullyValid(checkpoint: CheckpointSnapshot): boolean {
  return checkpoint.status === 'valid' &&
    checkpoint.schemaValid === true &&
    checkpoint.formatVersionMatches === true &&
    checkpoint.pageMatches === true &&
    checkpoint.graphApiVersionMatches === true &&
    checkpoint.syncRunIdValid === true &&
    checkpoint.pageOrdinalValid === true &&
    checkpoint.continuationValid === true &&
    checkpoint.credentialsAbsent === true &&
    checkpoint.syncRunId !== null;
}

/** Pure readiness policy evaluation. Performs no database, filesystem, network, or environment access. */
export function evaluateSyncReadiness(input: SyncReadinessInput): SyncReadinessResult {
  const checkpoint = input.checkpoint;
  const syncLogs = input.syncLogs;
  const targetValid = /^\d+$/.test(input.target.externalPageId) &&
    UUID_PATTERN.test(input.target.internalPageId);
  const graphVersionValid = GRAPH_VERSION_PATTERN.test(input.expectedGraphApiVersion);
  const baseCheckpoint = checkpointResult(checkpoint, null);

  if (!targetValid || !graphVersionValid) {
    return result(
      'incomplete',
      'not-checked',
      syncLogs,
      baseCheckpoint,
      null,
      ['READINESS_CONFIGURATION_UNAVAILABLE']
    );
  }

  if (!syncLogs.available) {
    const blockers: SyncReadinessBlockerCode[] = ['SYNC_LOGS_UNAVAILABLE'];
    if (checkpoint.status === 'not-checked') blockers.push('CHECKPOINT_NOT_CHECKED');
    return result('incomplete', 'not-checked', syncLogs, baseCheckpoint, null, blockers);
  }

  const runningLogs = syncLogs.runningLogs;
  const partialLogs = syncLogs.partialLogs;
  const failedLogs = syncLogs.failedLogs;
  if (
    syncLogs.malformed ||
    runningLogs === null ||
    partialLogs === null ||
    failedLogs === null ||
    syncLogs.malformedPartialLogs < 0
  ) {
    const blockers: SyncReadinessBlockerCode[] = ['SYNC_LOGS_MALFORMED'];
    if (checkpoint.status === 'not-checked') blockers.push('CHECKPOINT_NOT_CHECKED');
    return result('incomplete', 'not-checked', syncLogs, baseCheckpoint, null, blockers);
  }

  const targetInternalPageId = input.target.internalPageId.toLowerCase();
  const malformedCompletedPartial = syncLogs.completedPartials.some((partial) =>
    !UUID_PATTERN.test(partial.id) ||
    !UUID_PATTERN.test(partial.pageId) ||
    typeof partial.startedAt !== 'string' ||
    !Number.isFinite(Date.parse(partial.startedAt)) ||
    typeof partial.completedAt !== 'string' ||
    !Number.isFinite(Date.parse(partial.completedAt))
  );
  if (malformedCompletedPartial) {
    const malformedBlockers: SyncReadinessBlockerCode[] = ['SYNC_LOGS_MALFORMED'];
    if (checkpoint.status === 'not-checked') malformedBlockers.push('CHECKPOINT_NOT_CHECKED');
    return result('incomplete', 'not-checked', syncLogs, baseCheckpoint, null, malformedBlockers);
  }

  const completedPartials = syncLogs.completedPartials
    .filter((partial) => partial.pageId.toLowerCase() === targetInternalPageId)
    .slice()
    .sort(compareCompletedPartials);
  const latestPartial = completedPartials[0] ?? null;
  const latestPartialLogId = latestPartial?.id.toLowerCase() ?? null;
  const checkpointInfo = checkpointResult(checkpoint, latestPartialLogId);
  const blockers: SyncReadinessBlockerCode[] = [];

  if (partialLogs < completedPartials.length) {
    blockers.push('SYNC_LOGS_MALFORMED');
  }
  if (runningLogs > 0) blockers.push('RUNNING_SYNC_LOG');
  if (syncLogs.malformedPartialLogs > 0) blockers.push('MALFORMED_PARTIAL_LOG');

  if (checkpoint.status === 'not-checked') {
    blockers.push('CHECKPOINT_NOT_CHECKED');
  } else if (checkpoint.status === 'unreadable') {
    blockers.push('CHECKPOINT_UNREADABLE');
  } else if (checkpoint.status === 'invalid') {
    blockers.push('CHECKPOINT_INVALID');
    if (checkpoint.pageMatches === false) blockers.push('CHECKPOINT_PAGE_MISMATCH');
    if (checkpoint.graphApiVersionMatches === false) blockers.push('CHECKPOINT_GRAPH_VERSION_MISMATCH');
  } else if (checkpoint.status === 'absent') {
    if (partialLogs > 0) blockers.push('PARTIAL_WITHOUT_CHECKPOINT');
  } else {
    if (partialLogs === 0) {
      blockers.push('ORPHAN_CHECKPOINT');
    } else if (latestPartial === null) {
      blockers.push('PARTIAL_WITHOUT_COMPLETED_LOG');
    } else if (
      !checkpointFullyValid(checkpoint) ||
      checkpoint.syncRunId === null ||
      checkpoint.syncRunId.toLowerCase() !== latestPartial.id.toLowerCase()
    ) {
      blockers.push('CHECKPOINT_LATEST_PARTIAL_MISMATCH');
    }
  }

  if (blockers.length > 0) {
    const definiteBlocker = blockers.some((code) =>
      code !== 'SYNC_LOGS_MALFORMED' && code !== 'CHECKPOINT_NOT_CHECKED'
    );
    return result(
      'incomplete',
      definiteBlocker ? 'review-required' : 'not-checked',
      syncLogs,
      checkpointInfo,
      latestPartialLogId,
      blockers
    );
  }

  if (partialLogs === 0 && checkpoint.status === 'absent') {
    return result('verified', 'clear', syncLogs, checkpointInfo, null, []);
  }

  return result('verified', 'resumable-local', syncLogs, checkpointInfo, latestPartialLogId, []);
}
