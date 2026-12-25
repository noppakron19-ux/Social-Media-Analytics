import test from 'node:test';
import assert from 'node:assert/strict';
import { runReadOnlyVerification } from '../server/src/db/verify-db.ts';

const TARGET_PAGE = '472557406152242';
const PAGE_UUID = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';

const COLUMN_ROWS = [
  ['facebook_pages', ['id', 'external_page_id', 'name', 'is_active']],
  ['posts', ['id', 'page_id', 'facebook_post_id', 'message', 'created_time', 'post_type', 'permalink_url', 'media_url', 'like_count', 'comment_count', 'share_count', 'synced_at', 'updated_at']],
  ['post_analysis', ['id', 'post_id', 'category_id', 'summary', 'keywords', 'sentiment', 'analysis_status', 'analysis_provider', 'analysis_model', 'analyzed_at', 'created_at', 'updated_at']],
  ['sync_logs', ['id', 'page_id', 'status', 'fetched_count', 'inserted_count', 'updated_count', 'failed_count', 'error_message', 'started_at', 'completed_at']],
  ['categories', ['id', 'name', 'is_active']],
].flatMap(([table, columns]) => columns.map((column) => ({ table_name: table, column_name: column })));

function makeHarness(options = {}) {
  const events = [];
  const output = [];
  let connectCalls = 0;
  let releaseCalls = 0;
  let endCalls = 0;
  const client = {
    async query(sql, values) {
      const statement = String(sql).trim().replace(/\s+/g, ' ');
      events.push({ type: 'query', clientId: 'shared-client', statement, values });
      if (options.failOn?.(statement)) {
        const error = new Error(options.errorMessage ?? 'mock private diagnostic value');
        error.code = options.errorCode ?? '42P01';
        throw error;
      }
      if (statement === 'BEGIN TRANSACTION READ ONLY') return { rows: [], rowCount: null };
      if (statement === 'ROLLBACK') {
        if (options.rollbackError) {
          const error = new Error('rollback details must stay hidden');
          error.code = options.rollbackError;
          throw error;
        }
        return { rows: [], rowCount: null };
      }
      if (statement.startsWith('SELECT current_database()')) {
        return { rows: [{ database: 'social_analytics', schema: 'public', db_user: 'mock_user', server_version: 'PostgreSQL 16.16 mock' }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT table_name, column_name FROM information_schema.columns')) {
        return { rows: options.columnRows ?? COLUMN_ROWS, rowCount: (options.columnRows ?? COLUMN_ROWS).length };
      }
      if (statement.startsWith('SELECT c.relname AS table_name, con.conname')) {
        return { rows: [], rowCount: 0 };
      }
      if (statement.startsWith('SELECT tablename, indexname, indexdef FROM pg_indexes')) {
        return { rows: [], rowCount: 0 };
      }
      if (statement.startsWith('SELECT c.relname AS table_name, t.tgname FROM pg_trigger')) {
        return { rows: [], rowCount: 0 };
      }
      if (statement.startsWith('SELECT id, external_page_id, is_active FROM public.facebook_pages')) {
        const rows = options.pageRows ?? [{ id: PAGE_UUID, external_page_id: TARGET_PAGE, is_active: true }];
        return { rows, rowCount: rows.length };
      }
      if (statement.startsWith('SELECT count(*) AS category_count FROM public.categories')) {
        return { rows: [{ category_count: options.categoryCount ?? 2 }], rowCount: 1 };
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
      const countAliases = [
        'duplicate_facebook_post_ids',
        'orphan_posts',
        'orphan_post_analysis',
        'negative_post_engagement',
        'invalid_sync_logs',
      ];
      for (const alias of countAliases) {
        if (statement.startsWith(`SELECT count(*) AS ${alias} `)) {
          return { rows: [{ [alias]: 0 }], rowCount: 1 };
        }
      }
      if (statement.startsWith("SELECT status, count(*) AS count FROM public.sync_logs WHERE status IN ('running', 'partial')")) {
        return { rows: [], rowCount: 0 };
      }
      throw new Error(`Unexpected test SQL: ${statement}`);
    },
    release() {
      releaseCalls += 1;
      events.push({ type: 'release' });
    },
  };
  const pool = {
    async connect() {
      connectCalls += 1;
      events.push({ type: 'connect' });
      if (options.connectError) {
        const error = new Error('connection details must stay hidden');
        error.code = options.connectError;
        throw error;
      }
      return client;
    },
    async end() {
      endCalls += 1;
      events.push({ type: 'pool-end' });
      if (options.poolEndError) {
        const error = new Error('pool details must stay hidden');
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
  };
}

test('uses one client, begins read-only before SELECTs, rolls back, releases once, and ends pool once', async () => {
  const h = makeHarness();
  const exitCode = await runReadOnlyVerification(h.pool, TARGET_PAGE, h.writeLine);
  const statements = h.events.filter((event) => event.type === 'query').map((event) => event.statement);
  assert.equal(statements[0], 'BEGIN TRANSACTION READ ONLY');
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.ok(statements.slice(1, -1).every((statement) => statement.startsWith('SELECT ')));
  assert.equal(new Set(h.events.filter((event) => event.type === 'query').map((event) => event.clientId)).size, 1);
  assert.deepEqual(
    h.events.find((event) => event.statement?.startsWith('SELECT id, external_page_id, is_active')).values,
    [TARGET_PAGE]
  );
  assert.deepEqual(h.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
  assert.equal(exitCode, 2);
  const result = JSON.parse(h.output[0]);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.categories.count, 2);
  assert.equal(result.checks.categories.status, 'present');
  assert.equal(h.output[0].includes('category-secret-ish-id'), false);
  assert.equal(h.output[0].includes('Category One'), false);
});

test('rollback failure does not hide the primary SQL failure or expose raw errors', async () => {
  const secret = 'private-password-like-data';
  const h = makeHarness({
    failOn: (statement) => statement.startsWith('SELECT count(*) AS category_count'),
    errorCode: '42P01',
    errorMessage: `missing relation with ${secret}`,
    rollbackError: '08006',
  });
  const exitCode = await runReadOnlyVerification(h.pool, TARGET_PAGE, h.writeLine);
  const result = JSON.parse(h.output[0]);
  assert.equal(exitCode, 1);
  assert.deepEqual(result, {
    status: 'failed',
    stage: 'query.categories',
    errorCode: '42P01',
    rollbackErrorCode: '08006',
  });
  assert.equal(h.output[0].includes(secret), false);
  assert.equal(h.output[0].includes('missing relation'), false);
  assert.deepEqual(h.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
});

test('a failed connection still closes the pool exactly once without releasing a nonexistent client', async () => {
  const h = makeHarness({ connectError: 'ENOTFOUND' });
  const exitCode = await runReadOnlyVerification(h.pool, TARGET_PAGE, h.writeLine);
  assert.equal(exitCode, 1);
  assert.deepEqual(JSON.parse(h.output[0]), {
    status: 'failed', stage: 'pool.connect', errorCode: 'ENOTFOUND',
  });
  assert.deepEqual(h.counts(), { connectCalls: 1, releaseCalls: 0, endCalls: 1 });
});

test('rollback and pool-end errors are reported as fixed safe codes', async () => {
  const h = makeHarness({ rollbackError: '08006', poolEndError: 'ECONNRESET' });
  const exitCode = await runReadOnlyVerification(h.pool, TARGET_PAGE, h.writeLine);
  assert.equal(exitCode, 1);
  assert.deepEqual(JSON.parse(h.output[0]), {
    status: 'failed',
    stage: 'transaction.rollback',
    errorCode: '08006',
    poolShutdownErrorCode: 'ECONNRESET',
  });
  assert.deepEqual(h.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
});

test('missing Page or empty Categories are reported without exposing rows', async (t) => {
  await t.test('Page missing', async () => {
    const h = makeHarness({ pageRows: [] });
    assert.equal(await runReadOnlyVerification(h.pool, TARGET_PAGE, h.writeLine), 2);
    const result = JSON.parse(h.output[0]);
    assert.equal(result.checks.targetPage.found, false);
    assert.equal(result.checks.targetPage.status, 'incomplete');
    assert.deepEqual(h.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
  });
  await t.test('Categories empty is reported without printing rows', async () => {
    const h = makeHarness({ categoryCount: 0 });
    assert.equal(await runReadOnlyVerification(h.pool, TARGET_PAGE, h.writeLine), 2);
    const result = JSON.parse(h.output[0]);
    assert.equal(result.checks.categories.status, 'empty');
    assert.equal(result.checks.categories.count, 0);
    assert.deepEqual(h.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
  });
});
