import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SyncConfig } from './syncConfig.js';
import type { CheckpointSnapshot } from './syncReadiness.js';
import {
  CHECKPOINT_FILE_NAME,
  CHECKPOINT_FORMAT_VERSION,
  CheckpointStoreError,
  validateCheckpoint,
} from './checkpointStore.js';

const EXPECTED_KEYS = [
  'formatVersion',
  'pageId',
  'graphApiVersion',
  'syncRunId',
  'pageOrdinal',
  'continuationUrl',
  'updatedAt',
];
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SAFE_CODE_PATTERN = /^[A-Z0-9_]{1,80}$/;

function emptySnapshot(
  status: CheckpointSnapshot['status'],
  reasonCode: string | null
): CheckpointSnapshot {
  return {
    status,
    schemaValid: null,
    formatVersionMatches: null,
    pageMatches: null,
    graphApiVersionMatches: null,
    syncRunIdValid: null,
    pageOrdinalValid: null,
    continuationValid: null,
    credentialsAbsent: null,
    syncRunId: null,
    reasonCode,
  };
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function normalizedDirectory(directory: string): string | null {
  try {
    if (!path.isAbsolute(directory)) return null;
    if (directory.replace(/[\\/]+/g, path.sep).split(path.sep).includes('..')) return null;
    const resolved = path.resolve(directory);
    if (resolved === path.parse(resolved).root) return null;
    if (resolved !== directory && path.normalize(directory) !== directory) return null;
    return resolved;
  } catch {
    return null;
  }
}

async function directoryChainState(directory: string): Promise<'ok' | 'missing' | 'unsafe' | 'unreadable'> {
  const root = path.parse(directory).root;
  const segments = path.relative(root, directory).split(path.sep).filter(Boolean);
  let current = root;
  for (const segment of segments) {
    current = path.join(current, segment);
    let info;
    try {
      info = await fs.lstat(current);
    } catch (error) {
      return isMissing(error) ? 'missing' : 'unreadable';
    }
    if (info.isSymbolicLink() || !info.isDirectory()) return 'unsafe';
  }
  return 'ok';
}

function describeParsedCheckpoint(parsed: unknown, config: SyncConfig): CheckpointSnapshot {
  if (!isPlainObject(parsed)) {
    return {
      ...emptySnapshot('invalid', 'INVALID_CHECKPOINT_STRUCTURE'),
      schemaValid: false,
    };
  }

  const actualKeys = Object.keys(parsed);
  const schemaValid = actualKeys.length === EXPECTED_KEYS.length &&
    EXPECTED_KEYS.every((key) => Object.prototype.hasOwnProperty.call(parsed, key));
  const syncRunIdValid = typeof parsed.syncRunId === 'string' && UUID_PATTERN.test(parsed.syncRunId);
  const flags: CheckpointSnapshot = {
    status: 'invalid',
    schemaValid,
    formatVersionMatches: parsed.formatVersion === CHECKPOINT_FORMAT_VERSION,
    pageMatches: parsed.pageId === config.pageId,
    graphApiVersionMatches: parsed.graphApiVersion === config.graphApiVersion,
    syncRunIdValid,
    pageOrdinalValid: Number.isSafeInteger(parsed.pageOrdinal) && (parsed.pageOrdinal as number) >= 1,
    continuationValid: null,
    credentialsAbsent: null,
    syncRunId: syncRunIdValid ? (parsed.syncRunId as string).toLowerCase() : null,
    reasonCode: 'INVALID_CHECKPOINT_STRUCTURE',
  };

  try {
    const validated = validateCheckpoint(parsed, config);
    return {
      ...flags,
      status: 'valid',
      schemaValid: true,
      formatVersionMatches: true,
      pageMatches: true,
      graphApiVersionMatches: true,
      syncRunIdValid: true,
      pageOrdinalValid: true,
      continuationValid: true,
      credentialsAbsent: true,
      syncRunId: validated.syncRunId.toLowerCase(),
      reasonCode: null,
    };
  } catch (error) {
    const reasonCode = error instanceof CheckpointStoreError && SAFE_CODE_PATTERN.test(error.code)
      ? error.code
      : 'CHECKPOINT_INVALID';
    return {
      ...flags,
      reasonCode,
      continuationValid: reasonCode === 'INVALID_CHECKPOINT_CONTINUATION' ||
        reasonCode === 'CHECKPOINT_CONTAINS_CREDENTIALS'
        ? false
        : null,
      credentialsAbsent: reasonCode === 'CHECKPOINT_CONTAINS_CREDENTIALS' ? false : null,
    };
  }
}

/**
 * Reads and validates a checkpoint without mutating the filesystem.
 * Unlike CheckpointStore.read(), this never quarantines, renames, deletes, or chmods files.
 */
export async function inspectCheckpointSnapshot(config: SyncConfig): Promise<CheckpointSnapshot> {
  const directory = normalizedDirectory(config.checkpointPath);
  if (!directory) return emptySnapshot('invalid', 'INVALID_CHECKPOINT_DIRECTORY');

  try {
    const chainState = await directoryChainState(directory);
    if (chainState === 'missing') return emptySnapshot('absent', null);
    if (chainState === 'unsafe') return emptySnapshot('invalid', 'CHECKPOINT_DIRECTORY_UNSAFE');
    if (chainState === 'unreadable') return emptySnapshot('unreadable', 'CHECKPOINT_READ_FAILED');

    const checkpointPath = path.join(directory, CHECKPOINT_FILE_NAME);
    let fileInfo;
    try {
      fileInfo = await fs.lstat(checkpointPath);
    } catch (error) {
      if (isMissing(error)) return emptySnapshot('absent', null);
      return emptySnapshot('unreadable', 'CHECKPOINT_READ_FAILED');
    }
    if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) {
      return emptySnapshot('invalid', 'CHECKPOINT_NOT_REGULAR_FILE');
    }

    let fileHandle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      const noFollowFlag = constants.O_NOFOLLOW ?? 0;
      fileHandle = await fs.open(checkpointPath, constants.O_RDONLY | noFollowFlag);
      const openedInfo = await fileHandle.stat();
      if (!openedInfo.isFile()) return emptySnapshot('invalid', 'CHECKPOINT_NOT_REGULAR_FILE');
      const raw = await fileHandle.readFile({ encoding: 'utf8' });
      let parsed: unknown;
      try {
        parsed = JSON.parse(raw);
      } catch {
        return {
          ...emptySnapshot('invalid', 'CHECKPOINT_INVALID_JSON'),
          schemaValid: false,
        };
      }
      return describeParsedCheckpoint(parsed, config);
    } catch (error) {
      const symlinkLoop = typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP';
      if (symlinkLoop) return emptySnapshot('invalid', 'CHECKPOINT_NOT_REGULAR_FILE');
      return emptySnapshot('unreadable', 'CHECKPOINT_READ_FAILED');
    } finally {
      if (fileHandle) {
        try {
          await fileHandle.close();
        } catch {
          // Ignore close failure; the inspection itself has not modified the file.
        }
      }
    }
  } catch {
    return emptySnapshot('unreadable', 'CHECKPOINT_READ_FAILED');
  }
}
