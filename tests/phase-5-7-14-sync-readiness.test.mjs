import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {
  createNotCheckedCheckpointSnapshot,
  createUnavailableSyncLogSnapshot,
  evaluateSyncReadiness,
} from '../server/src/sync/syncReadiness.ts';
import { inspectCheckpointSnapshot } from '../server/src/sync/checkpointInspection.ts';
import { readSyncLogSnapshot } from '../server/src/sync/syncLogSnapshot.ts';
import { CheckpointStore, CHECKPOINT_FILE_NAME } from '../server/src/sync/checkpointStore.ts';
import {
  EXPECTED_DATABASE,
  EXPECTED_EXTERNAL_PAGE_ID,
  EXPECTED_INTERNAL_PAGE_UUID,
  EXPECTED_SCHEMA,
  runReadOnlyVerification,
} from '../server/src/db/verify-db.ts';

const TARGET_PAGE = EXPECTED_EXTERNAL_PAGE_ID;
const PAGE_UUID = EXPECTED_INTERNAL_PAGE_UUID;
const GRAPH_VERSION = 'v27.0';
const FAKE_TOKEN = 'synthetic-fixture-token-not-real';
const CURSOR_MARKER = 'cursor-fixture-secret-value';
const OLDER_LOG_ID = '11111111-1111-4111-8111-111111111111';
const LATEST_LOG_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_LOG_ID = '33333333-3333-4333-8333-333333333333';
const THIRD_LOG_ID = '44444444-4444-4444-8444-444444444444';
const STARTED_OLDER = '2026-12-28T01:58:49.125Z';
const COMPLETED_OLDER = '2026-12-28T01:58:50.252Z';
const STARTED_LATEST = '2026-12-28T02:14:53.425Z';
const COMPLETED_LATEST = '2026-12-28T02:14:54.582Z';

const ABSENT_CHECKPOINT = {
  status: 'absent',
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

function validCheckpointSnapshot(overrides = {}) {
  return {
    status: 'valid',
    schemaValid: true,
    formatVersionMatches: true,
    pageMatches: true,
    graphApiVersionMatches: true,
    syncRunIdValid: true,
    pageOrdinalValid: true,
    continuationValid: true,
    credentialsAbsent: true,
    syncRunId: LATEST_LOG_ID,
    reasonCode: null,
    ...overrides,
  };
}

function validCheckpointData(overrides = {}) {
  return {
    formatVersion: 1,
    pageId: TARGET_PAGE,
    graphApiVersion: GRAPH_VERSION,
    syncRunId: LATEST_LOG_ID,
    pageOrdinal: 3,
    continuationUrl: `https://graph.facebook.com/${GRAPH_VERSION}/${TARGET_PAGE}/published_posts?after=${CURSOR_MARKER}&limit=50`,
    updatedAt: '2026-12-28T02:14:54.566Z',
    ...overrides,
  };
}

function syncConfigFor(directory) {
  return {
    pageId: TARGET_PAGE,
    graphApiVersion: GRAPH_VERSION,
    pageAccessToken: FAKE_TOKEN,
    pageSize: 50,
    maxPages: 5,
    retryCount: 2,
    checkpointPath: directory,
  };
}

function partialSnapshotLog(id = LATEST_LOG_ID, overrides = {}) {
  return {
    id,
    pageId: PAGE_UUID,
    startedAt: STARTED_LATEST,
    completedAt: COMPLETED_LATEST,
    ...overrides,
  };
}

function syncLogSnapshot(overrides = {}) {
  return {
    available: true,
    malformed: false,
    runningLogs: 0,
    partialLogs: 0,
    failedLogs: 0,
    completedPartials: [],
    malformedPartialLogs: 0,
    ...overrides,
  };
}

function readinessInput(overrides = {}) {
  return {
    target: { externalPageId: TARGET_PAGE, internalPageId: PAGE_UUID },
    expectedGraphApiVersion: GRAPH_VERSION,
    syncLogs: syncLogSnapshot(),
    checkpoint: ABSENT_CHECKPOINT,
    ...overrides,
  };
}

function partialRow(id, overrides = {}) {
  return {
    id,
    page_id: PAGE_UUID,
    status: 'partial',
    fetched_count: 1,
    inserted_count: 1,
    updated_count: 0,
    failed_count: 0,
    started_at: STARTED_LATEST,
    completed_at: COMPLETED_LATEST,
    ...overrides,
  };
}

async function tempDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'phase-5-7-14-readiness-'));
  t.after(async () => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

async function writeCheckpointFile(directory, value) {
  await fs.mkdir(directory, { recursive: true });
  const filePath = path.join(directory, CHECKPOINT_FILE_NAME);
  await fs.writeFile(filePath, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return filePath;
}

async function captureFileState(directory, filePath) {
  const entries = (await fs.readdir(directory)).sort();
  const stat = await fs.stat(filePath);
  const content = await fs.readFile(filePath);
  return {
    entries,
    size: stat.size,
    mtimeMs: stat.mtimeMs,
    sha256: createHash('sha256').update(content).digest('hex'),
  };
}

const DEFAULT_COLUMNS = [
  ['facebook_pages', ['id', 'external_page_id', 'name', 'is_active']],
  ['posts', ['id', 'page_id', 'facebook_post_id', 'message', 'created_time', 'post_type', 'permalink_url', 'media_url', 'like_count', 'comment_count', 'share_count', 'synced_at', 'updated_at']],
  ['post_analysis', ['id', 'post_id', 'category_id', 'summary', 'keywords', 'sentiment', 'analysis_status', 'analysis_provider', 'analysis_model', 'analyzed_at', 'created_at', 'updated_at']],
  ['sync_logs', ['id', 'page_id', 'status', 'fetched_count', 'inserted_count', 'updated_count', 'failed_count', 'error_message', 'started_at', 'completed_at']],
  ['categories', ['id', 'name', 'is_active']],
].flatMap(([table_name, columns]) => columns.map((column_name) => ({ table_name, column_name })));

const DEFAULT_CONSTRAINTS = [
  { table_name: 'facebook_pages', conname: 'facebook_pages_pkey', contype: 'p', definition: 'PRIMARY KEY (id)' },
  { table_name: 'posts', conname: 'posts_pkey', contype: 'p', definition: 'PRIMARY KEY (id)' },
  { table_name: 'post_analysis', conname: 'post_analysis_pkey', contype: 'p', definition: 'PRIMARY KEY (id)' },
  { table_name: 'sync_logs', conname: 'sync_logs_pkey', contype: 'p', definition: 'PRIMARY KEY (id)' },
  { table_name: 'categories', conname: 'categories_pkey', contype: 'p', definition: 'PRIMARY KEY (id)' },
  { table_name: 'posts', conname: 'posts_facebook_post_id_key', contype: 'u', definition: 'UNIQUE (facebook_post_id)' },
  { table_name: 'post_analysis', conname: 'post_analysis_post_id_key', contype: 'u', definition: 'UNIQUE (post_id)' },
  { table_name: 'posts', conname: 'posts_page_id_fkey', contype: 'f', definition: 'FOREIGN KEY (page_id) REFERENCES facebook_pages(id)' },
  { table_name: 'post_analysis', conname: 'post_analysis_post_id_fkey', contype: 'f', definition: 'FOREIGN KEY (post_id) REFERENCES posts(id) ON DELETE CASCADE' },
  { table_name: 'post_analysis', conname: 'post_analysis_category_id_fkey', contype: 'f', definition: 'FOREIGN KEY (category_id) REFERENCES categories(id)' },
  { table_name: 'sync_logs', conname: 'sync_logs_page_id_fkey', contype: 'f', definition: 'FOREIGN KEY (page_id) REFERENCES facebook_pages(id)' },
  { table_name: 'posts', conname: 'posts_like_count_check', contype: 'c', definition: 'CHECK (like_count >= 0)' },
  { table_name: 'posts', conname: 'posts_comment_count_check', contype: 'c', definition: 'CHECK (comment_count >= 0)' },
  { table_name: 'posts', conname: 'posts_share_count_check', contype: 'c', definition: 'CHECK (share_count >= 0)' },
  { table_name: 'post_analysis', conname: 'post_analysis_analysis_status_check', contype: 'c', definition: "CHECK (analysis_status IN ('pending', 'completed', 'failed'))" },
  { table_name: 'sync_logs', conname: 'sync_logs_status_check', contype: 'c', definition: "CHECK (status IN ('running', 'success', 'partial', 'failed'))" },
  { table_name: 'sync_logs', conname: 'sync_logs_fetched_count_check', contype: 'c', definition: 'CHECK (fetched_count >= 0)' },
  { table_name: 'sync_logs', conname: 'sync_logs_inserted_count_check', contype: 'c', definition: 'CHECK (inserted_count >= 0)' },
  { table_name: 'sync_logs', conname: 'sync_logs_updated_count_check', contype: 'c', definition: 'CHECK (updated_count >= 0)' },
  { table_name: 'sync_logs', conname: 'sync_logs_failed_count_check', contype: 'c', definition: 'CHECK (failed_count >= 0)' },
];

const DEFAULT_INDEXES = [
  'posts.posts_pkey',
  'posts.posts_facebook_post_id_key',
  'posts.idx_posts_page_created',
  'posts.idx_posts_created_time',
  'posts.idx_posts_type',
  'post_analysis.post_analysis_pkey',
  'post_analysis.post_analysis_post_id_key',
  'post_analysis.idx_analysis_category',
  'post_analysis.idx_analysis_status',
  'sync_logs.sync_logs_pkey',
  'sync_logs.idx_sync_logs_started',
].map((value) => {
  const [tablename, indexname] = value.split('.');
  return { tablename, indexname, indexdef: `CREATE INDEX ${indexname} ON public.${tablename}` };
});

function makeVerifierHarness(options = {}) {
  const events = [];
  const output = [];
  const clientId = 'shared-client';
  let connectCalls = 0;
  let releaseCalls = 0;
  let endCalls = 0;
  const rows = options.partialRows ?? [];

  const client = {
    async query(sql, values) {
      const statement = String(sql).trim().replace(/\s+/g, ' ');
      events.push({ type: 'query', clientId, statement, values });
      if (options.failOn?.(statement)) {
        const error = new Error('sensitive raw driver detail must not be printed');
        error.code = options.errorCode ?? '42P01';
        throw error;
      }
      if (statement === 'BEGIN TRANSACTION READ ONLY') return { rows: [], rowCount: null };
      if (statement === 'ROLLBACK') {
        if (options.rollbackError) {
          const error = new Error('private rollback diagnostic');
          error.code = options.rollbackError;
          throw error;
        }
        return { rows: [], rowCount: null };
      }
      if (statement.startsWith('SELECT current_database()')) {
        return {
          rows: [{
            database: EXPECTED_DATABASE,
            schema: EXPECTED_SCHEMA,
            db_user: 'mock_user',
            server_version: 'PostgreSQL 16.16 mock',
          }],
          rowCount: 1,
        };
      }
      if (statement.startsWith('SELECT table_name, column_name FROM information_schema.columns')) {
        const columnRows = options.columnRows ?? DEFAULT_COLUMNS;
        return { rows: columnRows, rowCount: columnRows.length };
      }
      if (statement.startsWith('SELECT c.relname AS table_name, con.conname')) {
        return { rows: options.constraintRows ?? DEFAULT_CONSTRAINTS, rowCount: 1 };
      }
      if (statement.startsWith('SELECT tablename, indexname, indexdef FROM pg_indexes')) {
        return { rows: options.indexRows ?? DEFAULT_INDEXES, rowCount: 1 };
      }
      if (statement.startsWith('SELECT c.relname AS table_name, t.tgname FROM pg_trigger')) {
        return { rows: [], rowCount: 0 };
      }
      if (statement.startsWith('SELECT id, external_page_id, is_active FROM public.facebook_pages')) {
        const pageRows = options.pageRows ?? [{ id: PAGE_UUID, external_page_id: TARGET_PAGE, is_active: true }];
        return { rows: pageRows, rowCount: pageRows.length };
      }
      if (statement.startsWith('SELECT count(*) AS category_count FROM public.categories')) {
        return { rows: [{ category_count: 3 }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT has_schema_privilege')) {
        return {
          rows: [{
            schema_usage: true,
            page_select: true,
            posts_select: true,
            posts_insert: true,
            posts_update: true,
            sync_logs_select: true,
            sync_logs_insert: true,
            sync_logs_update: true,
            uuid_function_execute: true,
          }],
          rowCount: 1,
        };
      }
      for (const alias of [
        'duplicate_facebook_post_ids',
        'orphan_posts',
        'orphan_post_analysis',
        'negative_post_engagement',
        'invalid_sync_logs',
      ]) {
        if (statement.startsWith(`SELECT count(*) AS ${alias} `)) {
          return { rows: [{ [alias]: options.counts?.[alias] ?? 0 }], rowCount: 1 };
        }
      }
      if (statement.startsWith("SELECT count(*) FILTER (WHERE status = 'running') AS running_count")) {
        const row = options.syncCounts ?? {
          running_count: options.runningLogs ?? 0,
          failed_count: options.failedLogs ?? 0,
        };
        return { rows: [row], rowCount: 1 };
      }
      if (statement.startsWith('SELECT id, page_id, status, fetched_count, inserted_count, updated_count, failed_count, started_at, completed_at FROM public.sync_logs WHERE status = \'partial\'')) {
        return { rows, rowCount: rows.length };
      }
      throw new Error(`Unexpected test SQL: ${statement}`);
    },
    release() {
      releaseCalls += 1;
      events.push({ type: 'release' });
      if (options.releaseError) {
        const error = new Error('private release diagnostic');
        error.code = options.releaseError;
        throw error;
      }
    },
  };

  const pool = {
    async connect() {
      connectCalls += 1;
      events.push({ type: 'connect' });
      return client;
    },
    async end() {
      endCalls += 1;
      events.push({ type: 'pool-end' });
      if (options.poolEndError) {
        const error = new Error('private pool shutdown diagnostic');
        error.code = options.poolEndError;
        throw error;
      }
    },
  };

  return {
    pool,
    events,
    output,
    writeLine: (line) => output.push(line),
    counts: () => ({ connectCalls, releaseCalls, endCalls }),
    json: () => JSON.parse(output[0]),
  };
}

async function runVerifier(options = {}, readiness = undefined) {
  const harness = makeVerifierHarness(options);
  const deps = readiness ?? {
    expectedGraphApiVersion: GRAPH_VERSION,
    inspectCheckpoint: async () => ABSENT_CHECKPOINT,
  };
  const exitCode = await runReadOnlyVerification(harness.pool, TARGET_PAGE, harness.writeLine, deps);
  return { harness, exitCode, result: harness.json(), output: harness.output[0] };
}

test('checkpoint inspection validates a matching checkpoint without exposing URL, cursor, or token', async (t) => {
  const directory = await tempDirectory(t);
  await writeCheckpointFile(directory, validCheckpointData());
  const snapshot = await inspectCheckpointSnapshot(syncConfigFor(directory));
  assert.equal(snapshot.status, 'valid');
  assert.equal(snapshot.pageMatches, true);
  assert.equal(snapshot.graphApiVersionMatches, true);
  assert.equal(snapshot.syncRunId, LATEST_LOG_ID);
  assert.equal(snapshot.schemaValid, true);
  assert.equal(snapshot.continuationValid, true);
  assert.equal(snapshot.credentialsAbsent, true);
  const serialized = JSON.stringify(snapshot);
  assert.equal(serialized.includes(CURSOR_MARKER), false);
  assert.equal(serialized.includes(FAKE_TOKEN), false);
  assert.equal(serialized.includes('graph.facebook.com'), false);
});

test('checkpoint inspection returns absent for missing file or directory', async (t) => {
  const directory = await tempDirectory(t);
  const missingDirectory = path.join(directory, 'not-created');
  const missingFileDirectory = path.join(directory, 'empty');
  await fs.mkdir(missingFileDirectory);
  assert.equal((await inspectCheckpointSnapshot(syncConfigFor(missingDirectory))).status, 'absent');
  assert.equal((await inspectCheckpointSnapshot(syncConfigFor(missingFileDirectory))).status, 'absent');
});

test('checkpoint inspection rejects wrong Page, wrong API version, bad schema, and credentials without leaking values', async (t) => {
  const cases = [
    ['Page mismatch', validCheckpointData({ pageId: '999999999999999' }), 'CHECKPOINT_PAGE_MISMATCH', 'pageMatches'],
    ['API mismatch', validCheckpointData({ graphApiVersion: 'v26.0' }), 'CHECKPOINT_GRAPH_VERSION_MISMATCH', 'graphApiVersionMatches'],
    ['bad schema', { ...validCheckpointData(), extra: true }, 'INVALID_CHECKPOINT_STRUCTURE', 'schemaValid'],
    ['wrong URL host', validCheckpointData({ continuationUrl: `https://graph.example.com/${GRAPH_VERSION}/${TARGET_PAGE}/published_posts?after=${CURSOR_MARKER}` }), 'INVALID_CHECKPOINT_CONTINUATION', 'continuationValid'],
    ['wrong URL path', validCheckpointData({ continuationUrl: `https://graph.facebook.com/${GRAPH_VERSION}/${TARGET_PAGE}/feed?after=${CURSOR_MARKER}` }), 'INVALID_CHECKPOINT_CONTINUATION', 'continuationValid'],
    ['credential URL', validCheckpointData({ continuationUrl: `https://graph.facebook.com/${GRAPH_VERSION}/${TARGET_PAGE}/published_posts?access_token=${FAKE_TOKEN}` }), 'CHECKPOINT_CONTAINS_CREDENTIALS', 'credentialsAbsent'],
    ['Bearer text', validCheckpointData({ continuationUrl: `https://graph.facebook.com/${GRAPH_VERSION}/${TARGET_PAGE}/published_posts?after=Bearer%20${FAKE_TOKEN}` }), 'CHECKPOINT_CONTAINS_CREDENTIALS', 'credentialsAbsent'],
  ];

  for (const [label, data, reasonCode, falseFlag] of cases) {
    await t.test(label, async (subtest) => {
      const directory = await tempDirectory(subtest);
      await writeCheckpointFile(directory, data);
      const snapshot = await inspectCheckpointSnapshot(syncConfigFor(directory));
      assert.equal(snapshot.status, 'invalid');
      assert.equal(snapshot.reasonCode, reasonCode);
      assert.equal(snapshot[falseFlag], false);
      const serialized = JSON.stringify(snapshot);
      assert.equal(serialized.includes(CURSOR_MARKER), false);
      assert.equal(serialized.includes(FAKE_TOKEN), false);
    });
  }
});

test('corrupt checkpoint inspection never quarantines, renames, deletes, or modifies the file', async (t) => {
  const directory = await tempDirectory(t);
  const content = '{"formatVersion":1,"pageId":';
  const filePath = await writeCheckpointFile(directory, content);
  const before = await captureFileState(directory, filePath);

  const originalMethods = {};
  const calledMethods = [];
  for (const method of ['read', 'write', 'delete', 'quarantine']) {
    originalMethods[method] = CheckpointStore.prototype[method];
    CheckpointStore.prototype[method] = function patchedCheckpointMethod() {
      calledMethods.push(method);
      throw new Error(`CheckpointStore.${method} must not be called by readiness inspection`);
    };
  }

  let snapshot;
  try {
    snapshot = await inspectCheckpointSnapshot(syncConfigFor(directory));
  } finally {
    for (const [method, original] of Object.entries(originalMethods)) {
      CheckpointStore.prototype[method] = original;
    }
  }

  assert.equal(snapshot.status, 'invalid');
  assert.equal(snapshot.reasonCode, 'CHECKPOINT_INVALID_JSON');
  assert.deepEqual(calledMethods, []);
  const after = await captureFileState(directory, filePath);
  assert.deepEqual(after, before);
  assert.deepEqual(after.entries, [CHECKPOINT_FILE_NAME]);
  assert.equal(await fs.readFile(filePath, 'utf8'), content);
});

test('valid checkpoint inspection also leaves the file unchanged', async (t) => {
  const directory = await tempDirectory(t);
  const filePath = await writeCheckpointFile(directory, validCheckpointData());
  const before = await captureFileState(directory, filePath);
  const snapshot = await inspectCheckpointSnapshot(syncConfigFor(directory));
  assert.equal(snapshot.status, 'valid');
  assert.deepEqual(await captureFileState(directory, filePath), before);
});

test('checkpoint inspection rejects a non-regular file path without modifying it', async (t) => {
  const directory = await tempDirectory(t);
  const checkpointPath = path.join(directory, CHECKPOINT_FILE_NAME);
  await fs.mkdir(checkpointPath);
  const snapshot = await inspectCheckpointSnapshot(syncConfigFor(directory));
  assert.equal(snapshot.status, 'invalid');
  assert.equal(snapshot.reasonCode, 'CHECKPOINT_NOT_REGULAR_FILE');
  assert.deepEqual(await fs.readdir(directory), [CHECKPOINT_FILE_NAME]);
  assert.equal((await fs.lstat(checkpointPath)).isDirectory(), true);
});

test('checkpoint inspection rejects symlinks when the platform permits creating them', async (t) => {
  const directory = await tempDirectory(t);
  const outside = path.join(directory, 'outside.json');
  await fs.writeFile(outside, JSON.stringify(validCheckpointData()), 'utf8');
  const checkpointDirectory = path.join(directory, 'checkpoint');
  await fs.mkdir(checkpointDirectory);
  const linkPath = path.join(checkpointDirectory, CHECKPOINT_FILE_NAME);
  let linked = false;
  try {
    await fs.symlink(outside, linkPath, 'file');
    linked = true;
  } catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) {
      const outsideDirectory = path.join(directory, 'outside-directory');
      await fs.mkdir(outsideDirectory);
      try {
        await fs.symlink(outsideDirectory, linkPath, 'junction');
        linked = true;
      } catch {
        // Fall through to skip when this platform also forbids junctions.
      }
    }
    if (!linked) {
      if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) {
        return t.skip('Symlink creation is not permitted on this platform.');
      }
      throw error;
    }
  }
  const snapshot = await inspectCheckpointSnapshot(syncConfigFor(checkpointDirectory));
  assert.equal(snapshot.status, 'invalid');
  assert.equal(snapshot.reasonCode, 'CHECKPOINT_NOT_REGULAR_FILE');
  assert.equal(await fs.lstat(linkPath).then((info) => info.isSymbolicLink()), true);
});

test('read-only Sync Log snapshot uses only SELECTs, never selects error_message, and leaves client lifecycle alone', async () => {
  const statements = [];
  let released = false;
  const client = {
    async query(sql, values) {
      const statement = String(sql).replace(/\s+/g, ' ').trim();
      statements.push({ statement, values });
      if (statement.startsWith("SELECT count(*) FILTER (WHERE status = 'running') AS running_count")) {
        return { rows: [{ running_count: '1', failed_count: '2' }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT id, page_id, status, fetched_count, inserted_count, updated_count, failed_count, started_at, completed_at FROM public.sync_logs WHERE status = \'partial\'')) {
        return {
          rows: [
            partialRow(OLDER_LOG_ID, { started_at: STARTED_OLDER, completed_at: COMPLETED_OLDER }),
            partialRow(LATEST_LOG_ID, { started_at: STARTED_LATEST, completed_at: COMPLETED_LATEST }),
            partialRow(THIRD_LOG_ID, { page_id: '99999999-9999-4999-8999-999999999999' }),
          ],
          rowCount: 3,
        };
      }
      throw new Error(`Unexpected SQL: ${statement}`);
    },
    release() {
      released = true;
    },
  };

  const snapshot = await readSyncLogSnapshot(client, PAGE_UUID);
  assert.equal(released, false);
  assert.equal(statements.length, 2);
  assert.ok(statements.every(({ statement }) => /^SELECT\b/.test(statement)));
  assert.ok(statements.every(({ statement }) => !statement.includes('error_message')));
  assert.ok(statements.every(({ statement }) => !/\b(INSERT|UPDATE|DELETE|BEGIN|COMMIT|ROLLBACK|CREATE|ALTER|DROP)\b/i.test(statement)));
  assert.match(statements[1].statement, /ORDER BY completed_at DESC NULLS LAST, started_at DESC, id DESC/);
  assert.deepEqual(statements[0].values, [PAGE_UUID]);
  assert.equal(statements[0].statement.includes('page_id = $1::uuid'), true);
  assert.equal(snapshot.runningLogs, 1);
  assert.equal(snapshot.failedLogs, 2);
  assert.equal(snapshot.partialLogs, 2);
  assert.equal(snapshot.malformedPartialLogs, 0);
  assert.deepEqual(snapshot.completedPartials.map((row) => row.id), [LATEST_LOG_ID, OLDER_LOG_ID]);
});

test('read-only Sync Log snapshot detects malformed partial records and malformed counts', async () => {
  const partialClient = {
    async query(sql) {
      if (String(sql).includes('running_count')) {
        return { rows: [{ running_count: 0, failed_count: 0 }], rowCount: 1 };
      }
      return {
        rows: [
          partialRow(LATEST_LOG_ID, { completed_at: null }),
          partialRow(OLDER_LOG_ID, { fetched_count: -1 }),
        ],
        rowCount: 2,
      };
    },
  };
  const partialSnapshot = await readSyncLogSnapshot(partialClient, PAGE_UUID);
  assert.equal(partialSnapshot.malformedPartialLogs, 2);
  assert.equal(partialSnapshot.partialLogs, 2);
  assert.deepEqual(partialSnapshot.completedPartials, []);

  const countClient = {
    async query(sql) {
      if (String(sql).includes('running_count')) {
        return { rows: [{ running_count: 'not-a-number', failed_count: 0 }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const countSnapshot = await readSyncLogSnapshot(countClient, PAGE_UUID);
  assert.equal(countSnapshot.malformed, true);
  assert.equal(countSnapshot.runningLogs, null);

  const unexpectedStatusClient = {
    async query(sql) {
      if (String(sql).includes('running_count')) {
        return { rows: [{ running_count: 0, failed_count: 0 }], rowCount: 1 };
      }
      return {
        rows: [partialRow(LATEST_LOG_ID, { status: 'success' }), null],
        rowCount: 2,
      };
    },
  };
  const unexpectedStatusSnapshot = await readSyncLogSnapshot(unexpectedStatusClient, PAGE_UUID);
  assert.equal(unexpectedStatusSnapshot.available, true);
  assert.equal(unexpectedStatusSnapshot.malformed, true);
  assert.deepEqual(unexpectedStatusSnapshot.completedPartials, []);
});

test('pure evaluator returns clear and resumable-local only for valid local states', () => {
  const clear = evaluateSyncReadiness(readinessInput());
  assert.equal(clear.status, 'verified');
  assert.equal(clear.state, 'clear');
  assert.equal(clear.externalValidation, 'not-checked');
  assert.equal(clear.checkpoint.matchesLatestPartial, null);

  const older = partialSnapshotLog(OLDER_LOG_ID, {
    startedAt: STARTED_OLDER,
    completedAt: COMPLETED_OLDER,
  });
  const latest = partialSnapshotLog(LATEST_LOG_ID);
  const resumable = evaluateSyncReadiness(readinessInput({
    syncLogs: syncLogSnapshot({
      partialLogs: 2,
      failedLogs: 1,
      completedPartials: [older, latest],
    }),
    checkpoint: validCheckpointSnapshot(),
  }));
  assert.equal(resumable.status, 'verified');
  assert.equal(resumable.state, 'resumable-local');
  assert.equal(resumable.partialLogs, 2);
  assert.equal(resumable.failedLogs, 1);
  assert.equal(resumable.latestPartialLogId, LATEST_LOG_ID);
  assert.equal(resumable.checkpoint.matchesLatestPartial, true);
  assert.equal(resumable.externalValidation, 'not-checked');
  assert.deepEqual(resumable.blockers, []);
});

test('pure evaluator uses deterministic latest completion ordering and allows older historical partials', () => {
  const older = partialSnapshotLog(OLDER_LOG_ID, {
    startedAt: STARTED_OLDER,
    completedAt: COMPLETED_OLDER,
  });
  const latest = partialSnapshotLog(LATEST_LOG_ID);
  const result = evaluateSyncReadiness(readinessInput({
    syncLogs: syncLogSnapshot({
      partialLogs: 2,
      completedPartials: [latest, older],
    }),
    checkpoint: validCheckpointSnapshot(),
  }));
  assert.equal(result.state, 'resumable-local');
  assert.equal(result.latestPartialLogId, LATEST_LOG_ID);
  assert.equal(result.status, 'verified');
});

test('pure evaluator blocks running logs, malformed partials, missing or invalid checkpoints, and mismatches', async (t) => {
  const latest = partialSnapshotLog(LATEST_LOG_ID);
  const older = partialSnapshotLog(OLDER_LOG_ID, {
    startedAt: STARTED_OLDER,
    completedAt: COMPLETED_OLDER,
  });

  const blockedCases = [
    ['running log', {
      syncLogs: syncLogSnapshot({ runningLogs: 1, partialLogs: 2, completedPartials: [older, latest] }),
      checkpoint: validCheckpointSnapshot(),
    }, 'RUNNING_SYNC_LOG'],
    ['partial without checkpoint', {
      syncLogs: syncLogSnapshot({ partialLogs: 1, completedPartials: [latest] }),
      checkpoint: ABSENT_CHECKPOINT,
    }, 'PARTIAL_WITHOUT_CHECKPOINT'],
    ['null completion partial', {
      syncLogs: syncLogSnapshot({ partialLogs: 1, completedPartials: [], malformedPartialLogs: 1 }),
      checkpoint: validCheckpointSnapshot(),
    }, 'MALFORMED_PARTIAL_LOG'],
    ['checkpoint points to older partial', {
      syncLogs: syncLogSnapshot({ partialLogs: 2, completedPartials: [older, latest] }),
      checkpoint: validCheckpointSnapshot({ syncRunId: OLDER_LOG_ID }),
    }, 'CHECKPOINT_LATEST_PARTIAL_MISMATCH'],
    ['orphan checkpoint with no partial history', {
      syncLogs: syncLogSnapshot(),
      checkpoint: validCheckpointSnapshot(),
    }, 'ORPHAN_CHECKPOINT'],
    ['invalid checkpoint structure', {
      syncLogs: syncLogSnapshot({ partialLogs: 1, completedPartials: [latest] }),
      checkpoint: validCheckpointSnapshot({ status: 'invalid', schemaValid: false, reasonCode: 'INVALID_CHECKPOINT_STRUCTURE' }),
    }, 'CHECKPOINT_INVALID'],
    ['page mismatch', {
      syncLogs: syncLogSnapshot({ partialLogs: 1, completedPartials: [latest] }),
      checkpoint: validCheckpointSnapshot({ status: 'invalid', pageMatches: false, reasonCode: 'CHECKPOINT_PAGE_MISMATCH' }),
    }, 'CHECKPOINT_PAGE_MISMATCH'],
    ['API version mismatch', {
      syncLogs: syncLogSnapshot({ partialLogs: 1, completedPartials: [latest] }),
      checkpoint: validCheckpointSnapshot({ status: 'invalid', graphApiVersionMatches: false, reasonCode: 'CHECKPOINT_GRAPH_VERSION_MISMATCH' }),
    }, 'CHECKPOINT_GRAPH_VERSION_MISMATCH'],
    ['unreadable checkpoint', {
      syncLogs: syncLogSnapshot({ partialLogs: 1, completedPartials: [latest] }),
      checkpoint: validCheckpointSnapshot({ status: 'unreadable', reasonCode: 'CHECKPOINT_READ_FAILED' }),
    }, 'CHECKPOINT_UNREADABLE'],
    ['checkpoint without partial history or unverified run ownership', {
      syncLogs: syncLogSnapshot(),
      checkpoint: validCheckpointSnapshot({ reasonCode: null }),
    }, 'ORPHAN_CHECKPOINT'],
  ];

  for (const [label, overrides, expectedBlocker] of blockedCases) {
    await t.test(label, () => {
      const result = evaluateSyncReadiness(readinessInput(overrides));
      assert.equal(result.status, 'incomplete');
      assert.ok(['review-required', 'not-checked'].includes(result.state));
      assert.ok(result.blockers.includes(expectedBlocker), `expected ${expectedBlocker} in ${result.blockers}`);
      assert.equal(result.externalValidation, 'not-checked');
    });
  }
});

test('pure evaluator blocks checkpoint run IDs referencing missing, failed, or success logs', async (t) => {
  const latest = partialSnapshotLog(LATEST_LOG_ID);
  for (const [label, referencedId] of [
    ['missing log', OTHER_LOG_ID],
    ['failed log', THIRD_LOG_ID],
    ['success log', '55555555-5555-4555-8555-555555555555'],
  ]) {
    await t.test(label, () => {
      const result = evaluateSyncReadiness(readinessInput({
        syncLogs: syncLogSnapshot({ partialLogs: 1, completedPartials: [latest] }),
        checkpoint: validCheckpointSnapshot({ syncRunId: referencedId }),
      }));
      assert.equal(result.status, 'incomplete');
      assert.equal(result.state, 'review-required');
      assert.ok(result.blockers.includes('CHECKPOINT_LATEST_PARTIAL_MISMATCH'));
      assert.equal(result.checkpoint.matchesLatestPartial, false);
    });
  }
});

test('pure evaluator treats failed historical logs as informational only', () => {
  const result = evaluateSyncReadiness(readinessInput({
    syncLogs: syncLogSnapshot({ failedLogs: 3 }),
  }));
  assert.equal(result.status, 'verified');
  assert.equal(result.state, 'clear');
  assert.equal(result.failedLogs, 3);
  assert.deepEqual(result.blockers, []);
});

test('pure evaluator reports unavailable and malformed snapshots as not-checked and incomplete', () => {
  const unavailable = evaluateSyncReadiness(readinessInput({
    syncLogs: createUnavailableSyncLogSnapshot(),
    checkpoint: createNotCheckedCheckpointSnapshot(),
  }));
  assert.equal(unavailable.status, 'incomplete');
  assert.equal(unavailable.state, 'not-checked');
  assert.ok(unavailable.blockers.includes('SYNC_LOGS_UNAVAILABLE'));
  assert.ok(unavailable.blockers.includes('CHECKPOINT_NOT_CHECKED'));

  const malformed = evaluateSyncReadiness(readinessInput({
    syncLogs: syncLogSnapshot({ runningLogs: null }),
  }));
  assert.equal(malformed.status, 'incomplete');
  assert.equal(malformed.state, 'not-checked');
  assert.ok(malformed.blockers.includes('SYNC_LOGS_MALFORMED'));

  const noCheckpointRead = evaluateSyncReadiness(readinessInput({
    syncLogs: syncLogSnapshot({ partialLogs: 1, completedPartials: [partialSnapshotLog()] }),
    checkpoint: createNotCheckedCheckpointSnapshot(),
  }));
  assert.equal(noCheckpointRead.status, 'incomplete');
  assert.equal(noCheckpointRead.state, 'not-checked');
  assert.ok(noCheckpointRead.blockers.includes('CHECKPOINT_NOT_CHECKED'));

  const invalidConfig = evaluateSyncReadiness(readinessInput({ expectedGraphApiVersion: '' }));
  assert.equal(invalidConfig.status, 'incomplete');
  assert.equal(invalidConfig.state, 'not-checked');
  assert.ok(invalidConfig.blockers.includes('READINESS_CONFIGURATION_UNAVAILABLE'));

  const malformedCompleted = evaluateSyncReadiness(readinessInput({
    syncLogs: syncLogSnapshot({
      partialLogs: 1,
      completedPartials: [partialSnapshotLog('not-a-uuid')],
    }),
  }));
  assert.equal(malformedCompleted.status, 'incomplete');
  assert.equal(malformedCompleted.state, 'not-checked');
  assert.equal(malformedCompleted.latestPartialLogId, null);
  assert.ok(malformedCompleted.blockers.includes('SYNC_LOGS_MALFORMED'));
});

test('verifier classifies the historical two-partial matching-checkpoint state as resumable-local without SQL writes or file changes', async (t) => {
  const directory = await tempDirectory(t);
  const filePath = await writeCheckpointFile(directory, validCheckpointData());
  const before = await captureFileState(directory, filePath);
  const older = partialRow(OLDER_LOG_ID, { started_at: STARTED_OLDER, completed_at: COMPLETED_OLDER });
  const latest = partialRow(LATEST_LOG_ID, { started_at: STARTED_LATEST, completed_at: COMPLETED_LATEST });
  const rowsBefore = structuredClone([older, latest]);
  const originalFetch = globalThis.fetch;
  let fetchCalls = 0;
  globalThis.fetch = async () => {
    fetchCalls += 1;
    throw new Error('network access is forbidden during readiness verification');
  };
  let run;
  try {
    run = await runVerifier(
      { partialRows: [older, latest], failedLogs: 1 },
      {
        expectedGraphApiVersion: GRAPH_VERSION,
        inspectCheckpoint: () => inspectCheckpointSnapshot(syncConfigFor(directory)),
      }
    );
  } finally {
    globalThis.fetch = originalFetch;
  }

  const { harness, exitCode, result, output } = run;
  assert.equal(exitCode, 0);
  assert.equal(result.status, 'verified');
  assert.equal(result.checks.syncState.status, 'verified');
  assert.equal(result.checks.syncState.state, 'resumable-local');
  assert.equal(result.checks.syncState.partialLogs, 2);
  assert.equal(result.checks.syncState.runningLogs, 0);
  assert.equal(result.checks.syncState.failedLogs, 1);
  assert.equal(result.checks.syncState.latestPartialLogId, LATEST_LOG_ID);
  assert.equal(result.checks.syncState.externalValidation, 'not-checked');
  assert.equal(result.checks.syncState.checkpoint.matchesLatestPartial, true);
  assert.equal(fetchCalls, 0);
  assert.deepEqual([older, latest], rowsBefore);
  assert.deepEqual(await captureFileState(directory, filePath), before);

  const statements = harness.events.filter((event) => event.type === 'query').map((event) => event.statement);
  assert.equal(statements[0], 'BEGIN TRANSACTION READ ONLY');
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.ok(statements.slice(1, -1).every((statement) => statement.startsWith('SELECT ')));
  assert.ok(statements.every((statement) => !statement.includes('error_message')));
  assert.ok(statements.every((statement) => {
    const withoutStringLiterals = statement.replace(/'[^']*'/g, "''");
    return !/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|TRUNCATE|COMMIT)\b/i.test(withoutStringLiterals);
  }));
  assert.equal(new Set(harness.events.filter((event) => event.type === 'query').map((event) => event.clientId)).size, 1);
  assert.deepEqual(harness.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
  assert.equal(output.includes(CURSOR_MARKER), false);
  assert.equal(output.includes(FAKE_TOKEN), false);
});

test('verifier classifies one completed partial with matching checkpoint as resumable-local without external validation', async (t) => {
  const directory = await tempDirectory(t);
  await writeCheckpointFile(directory, validCheckpointData());
  const { exitCode, result, output } = await runVerifier(
    { partialRows: [partialRow(LATEST_LOG_ID)] },
    {
      expectedGraphApiVersion: GRAPH_VERSION,
      inspectCheckpoint: () => inspectCheckpointSnapshot(syncConfigFor(directory)),
    }
  );
  assert.equal(exitCode, 0);
  assert.equal(result.status, 'verified');
  assert.equal(result.checks.syncState.status, 'verified');
  assert.equal(result.checks.syncState.state, 'resumable-local');
  assert.equal(result.checks.syncState.partialLogs, 1);
  assert.equal(result.checks.syncState.latestPartialLogId, LATEST_LOG_ID);
  assert.equal(result.checks.syncState.checkpoint.matchesLatestPartial, true);
  assert.equal(result.checks.syncState.externalValidation, 'not-checked');
  assert.deepEqual(result.checks.syncState.blockers, []);
  assert.equal(output.includes(CURSOR_MARKER), false);
  assert.equal(output.includes(FAKE_TOKEN), false);
});

test('verifier remains clear-verified with no running or partial logs and is informational for failed history', async (t) => {
  const { exitCode, result, harness, output } = await runVerifier({ failedLogs: 2 });
  assert.equal(exitCode, 0);
  assert.equal(result.status, 'verified');
  assert.equal(result.checks.syncState.status, 'verified');
  assert.equal(result.checks.syncState.state, 'clear');
  assert.equal(result.checks.syncState.partialLogs, 0);
  assert.equal(result.checks.syncState.failedLogs, 2);
  assert.equal(result.checks.syncState.externalValidation, 'not-checked');
  const statements = harness.events.filter((event) => event.type === 'query').map((event) => event.statement);
  assert.equal(statements.some((statement) => statement.includes('error_message')), false);
  assert.equal(output.includes('sensitive raw driver detail'), false);
});

test('verifier blocks a running log even with an otherwise matching checkpoint', async (t) => {
  const directory = await tempDirectory(t);
  await writeCheckpointFile(directory, validCheckpointData());
  const { exitCode, result } = await runVerifier(
    { runningLogs: 1, partialRows: [partialRow(LATEST_LOG_ID)] },
    {
      expectedGraphApiVersion: GRAPH_VERSION,
      inspectCheckpoint: () => inspectCheckpointSnapshot(syncConfigFor(directory)),
    }
  );
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.syncState.status, 'incomplete');
  assert.equal(result.checks.syncState.state, 'review-required');
  assert.ok(result.checks.syncState.blockers.includes('RUNNING_SYNC_LOG'));
});

test('verifier blocks partial history when checkpoint is missing, older, invalid Page/API, corrupt, or points elsewhere', async (t) => {
  const olderRow = partialRow(OLDER_LOG_ID, { started_at: STARTED_OLDER, completed_at: COMPLETED_OLDER });
  const latestRow = partialRow(LATEST_LOG_ID, { started_at: STARTED_LATEST, completed_at: COMPLETED_LATEST });

  const scenarios = [
    {
      label: 'missing checkpoint',
      rows: [latestRow],
      prepare: async () => null,
      expected: 'PARTIAL_WITHOUT_CHECKPOINT',
      deps: (directory) => ({
        expectedGraphApiVersion: GRAPH_VERSION,
        inspectCheckpoint: () => inspectCheckpointSnapshot(syncConfigFor(directory)),
      }),
    },
    {
      label: 'checkpoint points to older partial',
      rows: [olderRow, latestRow],
      prepare: (directory) => writeCheckpointFile(directory, validCheckpointData({ syncRunId: OLDER_LOG_ID })),
      expected: 'CHECKPOINT_LATEST_PARTIAL_MISMATCH',
    },
    {
      label: 'checkpoint references missing log',
      rows: [olderRow, latestRow],
      prepare: (directory) => writeCheckpointFile(directory, validCheckpointData({ syncRunId: OTHER_LOG_ID })),
      expected: 'CHECKPOINT_LATEST_PARTIAL_MISMATCH',
    },
    {
      label: 'checkpoint references failed/success log ID',
      rows: [latestRow],
      prepare: (directory) => writeCheckpointFile(directory, validCheckpointData({ syncRunId: THIRD_LOG_ID })),
      expected: 'CHECKPOINT_LATEST_PARTIAL_MISMATCH',
    },
    {
      label: 'checkpoint Page mismatch',
      rows: [latestRow],
      prepare: (directory) => writeCheckpointFile(directory, validCheckpointData({ pageId: '999999999999999' })),
      expected: 'CHECKPOINT_PAGE_MISMATCH',
    },
    {
      label: 'checkpoint API mismatch',
      rows: [latestRow],
      prepare: (directory) => writeCheckpointFile(directory, validCheckpointData({ graphApiVersion: 'v26.0' })),
      expected: 'CHECKPOINT_GRAPH_VERSION_MISMATCH',
    },
    {
      label: 'corrupt checkpoint',
      rows: [latestRow],
      prepare: (directory) => writeCheckpointFile(directory, '{broken'),
      expected: 'CHECKPOINT_INVALID',
    },
    {
      label: 'credential-bearing checkpoint',
      rows: [latestRow],
      prepare: (directory) => writeCheckpointFile(directory, validCheckpointData({
        continuationUrl: `https://graph.facebook.com/${GRAPH_VERSION}/${TARGET_PAGE}/published_posts?access_token=${FAKE_TOKEN}`,
      })),
      expected: 'CHECKPOINT_INVALID',
      hidesSecret: true,
    },
  ];

  for (const scenario of scenarios) {
    await t.test(scenario.label, async (subtest) => {
      const directory = await tempDirectory(subtest);
      const filePath = await scenario.prepare(directory);
      const before = filePath ? await captureFileState(directory, filePath) : null;
      const deps = scenario.deps?.(directory) ?? {
        expectedGraphApiVersion: GRAPH_VERSION,
        inspectCheckpoint: () => inspectCheckpointSnapshot(syncConfigFor(directory)),
      };
      const { exitCode, result, output } = await runVerifier({ partialRows: scenario.rows }, deps);
      assert.equal(exitCode, 2);
      assert.equal(result.status, 'incomplete');
      assert.equal(result.checks.syncState.status, 'incomplete');
      assert.ok(result.checks.syncState.blockers.includes(scenario.expected), `expected ${scenario.expected} in ${result.checks.syncState.blockers}`);
      if (filePath) assert.deepEqual(await captureFileState(directory, filePath), before);
      if (scenario.hidesSecret) assert.equal(output.includes(FAKE_TOKEN), false);
    });
  }
});

test('verifier blocks orphan checkpoints, null-completion partials, and malformed readiness snapshots', async (t) => {
  await t.test('orphan checkpoint with no partial history', async (subtest) => {
    const directory = await tempDirectory(subtest);
    await writeCheckpointFile(directory, validCheckpointData());
    const { exitCode, result } = await runVerifier({}, {
      expectedGraphApiVersion: GRAPH_VERSION,
      inspectCheckpoint: () => inspectCheckpointSnapshot(syncConfigFor(directory)),
    });
    assert.equal(exitCode, 2);
    assert.equal(result.status, 'incomplete');
    assert.equal(result.checks.syncState.state, 'review-required');
    assert.ok(result.checks.syncState.blockers.includes('ORPHAN_CHECKPOINT'));
  });

  await t.test('partial with null completion timestamp', async () => {
    const { exitCode, result } = await runVerifier({
      partialRows: [partialRow(LATEST_LOG_ID, { completed_at: null })],
    });
    assert.equal(exitCode, 2);
    assert.equal(result.checks.syncState.status, 'incomplete');
    assert.ok(result.checks.syncState.blockers.includes('MALFORMED_PARTIAL_LOG'));
    assert.ok(result.checks.syncState.blockers.includes('PARTIAL_WITHOUT_CHECKPOINT'));
  });

  await t.test('malformed running/failed counts', async () => {
    const { exitCode, result } = await runVerifier({
      syncCounts: { running_count: 'bad-number', failed_count: 0 },
    });
    assert.equal(exitCode, 2);
    assert.equal(result.checks.syncState.status, 'incomplete');
    assert.equal(result.checks.syncState.state, 'not-checked');
    assert.ok(result.checks.syncState.blockers.includes('SYNC_LOGS_MALFORMED'));
  });

  await t.test('unexpected status row in partial result', async () => {
    const { exitCode, result } = await runVerifier({
      partialRows: [partialRow(LATEST_LOG_ID, { status: 'success' })],
    });
    assert.equal(exitCode, 2);
    assert.equal(result.checks.syncState.status, 'incomplete');
    assert.equal(result.checks.syncState.state, 'not-checked');
    assert.ok(result.checks.syncState.blockers.includes('SYNC_LOGS_MALFORMED'));
  });
});

test('verifier fails closed with not-checked sync state if sync columns or target Page are unavailable', async (t) => {
  await t.test('missing sync_logs readiness column', async () => {
    const columnRows = DEFAULT_COLUMNS.filter((row) => !(row.table_name === 'sync_logs' && row.column_name === 'completed_at'));
    const { exitCode, result } = await runVerifier({ columnRows });
    assert.equal(exitCode, 2);
    assert.equal(result.status, 'incomplete');
    assert.equal(result.checks.schema.status, 'incomplete');
    assert.equal(result.checks.syncState.status, 'incomplete');
    assert.equal(result.checks.syncState.state, 'not-checked');
    assert.ok(result.checks.syncState.blockers.includes('SYNC_LOGS_UNAVAILABLE'));
  });

  await t.test('target Page unavailable', async () => {
    const directory = await tempDirectory(t);
    await writeCheckpointFile(directory, validCheckpointData());
    const { exitCode, result } = await runVerifier({ pageRows: [] }, {
      expectedGraphApiVersion: GRAPH_VERSION,
      inspectCheckpoint: () => inspectCheckpointSnapshot(syncConfigFor(directory)),
    });
    assert.equal(exitCode, 2);
    assert.equal(result.status, 'incomplete');
    assert.equal(result.checks.targetPage.status, 'incomplete');
    assert.equal(result.checks.syncState.status, 'incomplete');
    assert.equal(result.checks.syncState.state, 'not-checked');
  });
});

test('verifier readiness failures preserve sanitized failure output, transaction cleanup, and exit code 1', async () => {
  const { exitCode, result, harness, output } = await runVerifier({
    failOn: (statement) => statement.startsWith("SELECT count(*) FILTER (WHERE status = 'running') AS running_count"),
    errorCode: '57014',
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(result, {
    status: 'failed',
    stage: 'query.sync-state',
    errorCode: '57014',
  });
  assert.equal(output.includes('sensitive raw driver detail'), false);
  assert.deepEqual(harness.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
  const statements = harness.events.filter((event) => event.type === 'query').map((event) => event.statement);
  assert.equal(statements[0], 'BEGIN TRANSACTION READ ONLY');
  assert.equal(statements.at(-1), 'ROLLBACK');
});

test('verifier preserves sanitized rollback, release, and pool shutdown failures with unchanged cleanup', async (t) => {
  const cleanupCases = [
    {
      label: 'rollback failure',
      options: { rollbackError: '08006' },
      expected: { status: 'failed', stage: 'transaction.rollback', errorCode: '08006' },
    },
    {
      label: 'release failure',
      options: { releaseError: 'ECONNRESET' },
      expected: { status: 'failed', stage: 'client.release', errorCode: 'ECONNRESET' },
    },
    {
      label: 'pool end failure',
      options: { poolEndError: 'ECONNREFUSED' },
      expected: { status: 'failed', stage: 'pool.end', errorCode: 'ECONNREFUSED' },
    },
  ];

  for (const cleanupCase of cleanupCases) {
    await t.test(cleanupCase.label, async () => {
      const { exitCode, result, harness, output } = await runVerifier(cleanupCase.options);
      assert.equal(exitCode, 1);
      assert.deepEqual(result, cleanupCase.expected);
      assert.equal(output.includes('private '), false);
      assert.deepEqual(harness.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
      const statements = harness.events.filter((event) => event.type === 'query').map((event) => event.statement);
      assert.equal(statements[0], 'BEGIN TRANSACTION READ ONLY');
      assert.equal(statements.at(-1), 'ROLLBACK');
    });
  }
});

test('verifier without readiness options fails closed without reading any checkpoint', async (t) => {
  const harness = makeVerifierHarness();
  const exitCode = await runReadOnlyVerification(harness.pool, TARGET_PAGE, harness.writeLine);
  assert.equal(exitCode, 2);
  const result = harness.json();
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.syncState.status, 'incomplete');
  assert.equal(result.checks.syncState.state, 'not-checked');
  assert.ok(result.checks.syncState.blockers.includes('READINESS_CONFIGURATION_UNAVAILABLE'));
});
