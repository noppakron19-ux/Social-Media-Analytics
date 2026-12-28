import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import type { SyncConfig } from './syncConfig.js';

export const CHECKPOINT_FORMAT_VERSION = 1;
export const CHECKPOINT_FILE_NAME = '.facebook-sync-checkpoint.json';
const GRAPH_HOST = 'graph.facebook.com';
const MAX_CONTINUATION_URL_LENGTH = 8_192;
const FORBIDDEN_QUERY_KEYS = new Set([
  'access_token',
  'authorization',
  'client_secret',
  'appsecret_proof',
  'password',
  'secret',
  'api_key',
  'key',
  'oauth_token',
  'signature',
]);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIMESTAMP_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i;

export interface SyncCheckpoint {
  formatVersion: number;
  pageId: string;
  graphApiVersion: string;
  syncRunId: string;
  pageOrdinal: number;
  continuationUrl: string;
  updatedAt: string;
}

export class CheckpointStoreError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(code);
    this.name = 'CheckpointStoreError';
    this.code = code;
  }
}

export class CorruptedCheckpointError extends CheckpointStoreError {
  readonly recoverable = true;

  constructor() {
    super('CHECKPOINT_CORRUPTED_QUARANTINED');
    this.name = 'CorruptedCheckpointError';
  }
}

export type CheckpointFileSystem = typeof fs;

function containsTraversal(pathValue: string): boolean {
  return pathValue.replace(/[\\/]+/g, path.sep).split(path.sep).includes('..');
}

function assertDirectoryPath(directory: string): string {
  if (!path.isAbsolute(directory) || containsTraversal(directory)) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_DIRECTORY');
  }
  const resolved = path.resolve(directory);
  if (resolved === path.parse(resolved).root) throw new CheckpointStoreError('INVALID_CHECKPOINT_DIRECTORY');
  if (resolved !== directory && path.normalize(directory) !== directory) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_DIRECTORY');
  }
  return resolved;
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

function validateContinuationUrl(raw: unknown, config: SyncConfig): string {
  if (typeof raw !== 'string' || !raw || raw.length > MAX_CONTINUATION_URL_LENGTH) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_CONTINUATION');
  }
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_CONTINUATION');
  }
  const expectedPath = `/${config.graphApiVersion}/${config.pageId}/published_posts`;
  if (
    url.protocol !== 'https:' ||
    url.hostname !== GRAPH_HOST ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== expectedPath ||
    url.hash !== ''
  ) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_CONTINUATION');
  }
  for (const [key, value] of url.searchParams) {
    const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
    const forbidden = [...FORBIDDEN_QUERY_KEYS].some((candidate) => candidate.toLowerCase().replace(/[^a-z0-9]/g, '') === normalizedKey);
    const configuredToken = config.pageAccessToken;
    const tokenLeaked = configuredToken && (value.includes(configuredToken) || value.includes(encodeURIComponent(configuredToken)));
    if (forbidden || tokenLeaked || /\bBearer\s/i.test(value)) {
      throw new CheckpointStoreError('CHECKPOINT_CONTAINS_CREDENTIALS');
    }
  }
  return url.toString();
}

/** Pure validation: performs no filesystem or other side effects. */
export function validateCheckpoint(value: unknown, config: SyncConfig): SyncCheckpoint {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_STRUCTURE');
  }
  const record = value as Record<string, unknown>;
  const expectedKeys = ['formatVersion', 'pageId', 'graphApiVersion', 'syncRunId', 'pageOrdinal', 'continuationUrl', 'updatedAt'];
  if (Object.keys(record).length !== expectedKeys.length || expectedKeys.some((key) => !(key in record))) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_STRUCTURE');
  }
  if (record.formatVersion !== CHECKPOINT_FORMAT_VERSION) {
    throw new CheckpointStoreError('UNSUPPORTED_CHECKPOINT_VERSION');
  }
  if (record.pageId !== config.pageId) throw new CheckpointStoreError('CHECKPOINT_PAGE_MISMATCH');
  if (record.graphApiVersion !== config.graphApiVersion) throw new CheckpointStoreError('CHECKPOINT_GRAPH_VERSION_MISMATCH');
  if (typeof record.syncRunId !== 'string' || !UUID_PATTERN.test(record.syncRunId)) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_RUN_ID');
  }
  if (!Number.isSafeInteger(record.pageOrdinal) || (record.pageOrdinal as number) < 1) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_PAGE_ORDINAL');
  }
  if (typeof record.updatedAt !== 'string' || !TIMESTAMP_PATTERN.test(record.updatedAt) || !Number.isFinite(Date.parse(record.updatedAt))) {
    throw new CheckpointStoreError('INVALID_CHECKPOINT_TIMESTAMP');
  }
  return {
    formatVersion: CHECKPOINT_FORMAT_VERSION,
    pageId: config.pageId,
    graphApiVersion: config.graphApiVersion,
    syncRunId: record.syncRunId,
    pageOrdinal: record.pageOrdinal as number,
    continuationUrl: validateContinuationUrl(record.continuationUrl, config),
    updatedAt: new Date(Date.parse(record.updatedAt)).toISOString(),
  };
}

export class CheckpointStore {
  private readonly directory: string;
  private readonly checkpointPath: string;
  private readonly fileSystem: CheckpointFileSystem;
  private readonly config: SyncConfig;

  constructor(config: SyncConfig, fileSystem: CheckpointFileSystem = fs) {
    this.directory = assertDirectoryPath(config.checkpointPath);
    this.checkpointPath = path.join(this.directory, CHECKPOINT_FILE_NAME);
    this.fileSystem = fileSystem;
    this.config = config;
  }

  async read(): Promise<SyncCheckpoint | null> {
    await this.assertDirectoryExistsSafely();
    let fileInfo;
    try {
      fileInfo = await this.fileSystem.lstat(this.checkpointPath);
    } catch (error) {
      if (isMissing(error)) return null;
      throw new CheckpointStoreError('CHECKPOINT_READ_FAILED');
    }

    if (fileInfo.isSymbolicLink() || !fileInfo.isFile()) {
      await this.quarantine();
      throw new CorruptedCheckpointError();
    }

    let fileHandle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      const noFollowFlag = constants.O_NOFOLLOW ?? 0;
      fileHandle = await this.fileSystem.open(this.checkpointPath, constants.O_RDONLY | noFollowFlag);
      const openedInfo = await fileHandle.stat();
      if (!openedInfo.isFile()) throw new CheckpointStoreError('INVALID_CHECKPOINT_FILE');
      const raw = await fileHandle.readFile({ encoding: 'utf8' });
      const parsed: unknown = JSON.parse(raw);
      return validateCheckpoint(parsed, this.config);
    } catch (error) {
      const symlinkLoop = typeof error === 'object' && error !== null && 'code' in error && error.code === 'ELOOP';
      if (error instanceof CheckpointStoreError || error instanceof SyntaxError || symlinkLoop) {
        await this.quarantine();
        throw new CorruptedCheckpointError();
      }
      throw new CheckpointStoreError('CHECKPOINT_READ_FAILED');
    } finally {
      if (fileHandle) {
        try { await fileHandle.close(); } catch { /* Ignore close failure. */ }
      }
    }
  }

  async write(checkpoint: SyncCheckpoint): Promise<void> {
    const validated = validateCheckpoint(checkpoint, this.config);
    // A corrupted existing checkpoint is quarantined by read() and blocks replacement.
    await this.read();
    await this.ensureDirectoryExistsSafely();

    const temporaryPath = path.join(this.directory, `.facebook-sync-checkpoint.${randomUUID()}.tmp`);
    let handle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      handle = await this.fileSystem.open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(`${JSON.stringify(validated, null, 2)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      handle = undefined;
      await this.fileSystem.rename(temporaryPath, this.checkpointPath);
      await this.syncDirectoryBestEffort();
      await this.restrictFilePermissions(this.checkpointPath);
    } catch {
      if (handle) {
        try { await handle.close(); } catch { /* Ignore cleanup failure. */ }
      }
      try { await this.fileSystem.unlink(temporaryPath); } catch { /* Ignore missing temp file. */ }
      throw new CheckpointStoreError('CHECKPOINT_WRITE_FAILED');
    }
  }

  async delete(syncRunId?: string): Promise<boolean> {
    if (syncRunId !== undefined && !UUID_PATTERN.test(syncRunId)) {
      throw new CheckpointStoreError('INVALID_CHECKPOINT_RUN_ID');
    }
    const checkpoint = await this.read();
    if (!checkpoint) return false;
    if (syncRunId && checkpoint.syncRunId !== syncRunId) {
      throw new CheckpointStoreError('CHECKPOINT_RUN_MISMATCH');
    }
    try {
      await this.fileSystem.unlink(this.checkpointPath);
      return true;
    } catch {
      throw new CheckpointStoreError('CHECKPOINT_DELETE_FAILED');
    }
  }

  private async assertDirectoryExistsSafely(): Promise<void> {
    const segments = this.directorySegments();
    let current = path.parse(this.directory).root;
    for (const segment of segments) {
      current = path.join(current, segment);
      let info;
      try {
        info = await this.fileSystem.lstat(current);
      } catch (error) {
        if (isMissing(error)) return;
        throw new CheckpointStoreError('CHECKPOINT_DIRECTORY_UNSAFE');
      }
      if (info.isSymbolicLink() || !info.isDirectory()) {
        throw new CheckpointStoreError('CHECKPOINT_DIRECTORY_UNSAFE');
      }
    }
  }

  private async ensureDirectoryExistsSafely(): Promise<void> {
    const segments = this.directorySegments();
    let current = path.parse(this.directory).root;
    for (const segment of segments) {
      current = path.join(current, segment);
      try {
        await this.fileSystem.mkdir(current, { mode: 0o700 });
      } catch (error) {
        if (!(typeof error === 'object' && error !== null && 'code' in error && error.code === 'EEXIST')) {
          if (!isMissing(error)) throw new CheckpointStoreError('CHECKPOINT_DIRECTORY_UNSAFE');
          throw new CheckpointStoreError('CHECKPOINT_DIRECTORY_CREATE_FAILED');
        }
      }
      let info;
      try { info = await this.fileSystem.lstat(current); } catch {
        throw new CheckpointStoreError('CHECKPOINT_DIRECTORY_UNSAFE');
      }
      if (info.isSymbolicLink() || !info.isDirectory()) throw new CheckpointStoreError('CHECKPOINT_DIRECTORY_UNSAFE');
      try { await this.fileSystem.chmod(current, 0o700); } catch { /* Windows may not support POSIX modes. */ }
    }
  }

  private directorySegments(): string[] {
    const root = path.parse(this.directory).root;
    return path.relative(root, this.directory).split(path.sep).filter(Boolean);
  }

  private async quarantine(): Promise<void> {
    const quarantinePath = path.join(this.directory, `.facebook-sync-checkpoint.corrupt.${Date.now()}.${randomUUID()}.json`);
    try {
      await this.fileSystem.rename(this.checkpointPath, quarantinePath);
    } catch {
      throw new CheckpointStoreError('CHECKPOINT_QUARANTINE_FAILED');
    }
  }

  private async syncDirectoryBestEffort(): Promise<void> {
    let directoryHandle: Awaited<ReturnType<typeof fs.open>> | undefined;
    try {
      directoryHandle = await this.fileSystem.open(this.directory, 'r');
      await directoryHandle.sync();
    } catch {
      // Directory fsync is unsupported on some platforms; file content was already flushed.
    } finally {
      if (directoryHandle) {
        try { await directoryHandle.close(); } catch { /* Ignore close failure. */ }
      }
    }
  }

  private async restrictFilePermissions(filePath: string): Promise<void> {
    try {
      await this.fileSystem.chmod(filePath, 0o600);
    } catch {
      // Windows ACLs govern access when POSIX permission bits are unavailable.
    }
  }
}
