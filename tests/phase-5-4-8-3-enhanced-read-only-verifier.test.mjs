import test from 'node:test';
import assert from 'node:assert/strict';
import {
  runReadOnlyVerification,
  EXPECTED_DATABASE,
  EXPECTED_SCHEMA,
  EXPECTED_EXTERNAL_PAGE_ID,
  EXPECTED_INTERNAL_PAGE_UUID,
} from '../server/src/db/verify-db.ts';

const TARGET_PAGE = EXPECTED_EXTERNAL_PAGE_ID;
const PAGE_UUID = EXPECTED_INTERNAL_PAGE_UUID;

const REQUIRED_COLUMNS = {
  facebook_pages: ['id', 'external_page_id', 'name', 'is_active'],
  posts: [
    'id', 'page_id', 'facebook_post_id', 'message', 'created_time', 'post_type',
    'permalink_url', 'media_url', 'like_count', 'comment_count', 'share_count',
    'synced_at', 'updated_at',
  ],
  post_analysis: [
    'id', 'post_id', 'category_id', 'summary', 'keywords', 'sentiment',
    'analysis_status', 'analysis_provider', 'analysis_model', 'analyzed_at',
    'created_at', 'updated_at',
  ],
  sync_logs: [
    'id', 'page_id', 'status', 'fetched_count', 'inserted_count', 'updated_count',
    'failed_count', 'error_message', 'started_at', 'completed_at',
  ],
  categories: ['id', 'name', 'is_active'],
};

function defaultColumnRows() {
  return Object.entries(REQUIRED_COLUMNS).flatMap(([table, columns]) =>
    columns.map((column) => ({ table_name: table, column_name: column }))
  );
}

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
  { table_name: 'posts', conname: 'posts_like_count_check', contype: 'c', definition: 'CHECK (((like_count IS NULL) OR (like_count >= 0)))' },
  { table_name: 'posts', conname: 'posts_comment_count_check', contype: 'c', definition: 'CHECK (((comment_count IS NULL) OR (comment_count >= 0)))' },
  { table_name: 'posts', conname: 'posts_share_count_check', contype: 'c', definition: 'CHECK (((share_count IS NULL) OR (share_count >= 0)))' },
  { table_name: 'post_analysis', conname: 'post_analysis_analysis_status_check', contype: 'c', definition: "CHECK (((analysis_status)::text = ANY ((ARRAY['pending'::character varying, 'completed'::character varying, 'failed'::character varying])::text[])))" },
  { table_name: 'sync_logs', conname: 'sync_logs_status_check', contype: 'c', definition: "CHECK (((status)::text = ANY ((ARRAY['running'::character varying, 'success'::character varying, 'partial'::character varying, 'failed'::character varying])::text[])))" },
  { table_name: 'sync_logs', conname: 'sync_logs_fetched_count_check', contype: 'c', definition: 'CHECK ((fetched_count >= 0))' },
  { table_name: 'sync_logs', conname: 'sync_logs_inserted_count_check', contype: 'c', definition: 'CHECK ((inserted_count >= 0))' },
  { table_name: 'sync_logs', conname: 'sync_logs_updated_count_check', contype: 'c', definition: 'CHECK ((updated_count >= 0))' },
  { table_name: 'sync_logs', conname: 'sync_logs_failed_count_check', contype: 'c', definition: 'CHECK ((failed_count >= 0))' },
];

const DEFAULT_INDEXES = [
  ['posts', 'posts_pkey'],
  ['posts', 'posts_facebook_post_id_key'],
  ['posts', 'idx_posts_page_created'],
  ['posts', 'idx_posts_created_time'],
  ['posts', 'idx_posts_type'],
  ['post_analysis', 'post_analysis_pkey'],
  ['post_analysis', 'post_analysis_post_id_key'],
  ['post_analysis', 'idx_analysis_category'],
  ['post_analysis', 'idx_analysis_status'],
  ['sync_logs', 'sync_logs_pkey'],
  ['sync_logs', 'idx_sync_logs_started'],
].map(([tablename, indexname]) => ({ tablename, indexname, indexdef: `CREATE INDEX ${indexname} ON public.${tablename}` }));

const DEFAULT_PRIVILEGES = {
  schema_usage: true,
  page_select: true,
  posts_select: true,
  posts_insert: true,
  posts_update: true,
  sync_logs_select: true,
  sync_logs_insert: true,
  sync_logs_update: true,
  uuid_function_execute: true,
};

const DEFAULT_COUNTS = {
  duplicate_facebook_post_ids: 0,
  orphan_posts: 0,
  orphan_post_analysis: 0,
  negative_post_engagement: 0,
  invalid_sync_logs: 0,
};

const NOT_CHECKED_CHECKPOINT = {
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

const ABSENT_CHECKPOINT = {
  ...NOT_CHECKED_CHECKPOINT,
  status: 'absent',
};

function errorWithCode(code, message = 'private diagnostic detail must not be printed') {
  const error = new Error(message);
  error.code = code;
  return error;
}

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
        throw errorWithCode(options.errorCode ?? '42P01', options.errorMessage);
      }
      if (statement === 'BEGIN TRANSACTION READ ONLY') {
        return { rows: [], rowCount: null };
      }
      if (statement === 'ROLLBACK') {
        if (options.rollbackError) throw errorWithCode(options.rollbackError);
        return { rows: [], rowCount: null };
      }
      if (statement.startsWith('SELECT current_database()')) {
        const row = options.identity ?? {
          database: EXPECTED_DATABASE,
          schema: EXPECTED_SCHEMA,
          db_user: 'mock_app_user',
          server_version: 'PostgreSQL 16.16 mock',
        };
        return { rows: row ? [row] : [], rowCount: row ? 1 : 0 };
      }
      if (statement.startsWith('SELECT table_name, column_name FROM information_schema.columns')) {
        const rows = options.columnRows ?? defaultColumnRows();
        return { rows, rowCount: rows.length };
      }
      if (statement.startsWith('SELECT c.relname AS table_name, con.conname')) {
        const rows = options.constraintRows ?? DEFAULT_CONSTRAINTS;
        return { rows, rowCount: rows.length };
      }
      if (statement.startsWith('SELECT tablename, indexname, indexdef FROM pg_indexes')) {
        const rows = options.indexRows ?? DEFAULT_INDEXES;
        return { rows, rowCount: rows.length };
      }
      if (statement.startsWith('SELECT c.relname AS table_name, t.tgname FROM pg_trigger')) {
        const rows = options.triggerRows ?? [];
        return { rows, rowCount: rows.length };
      }
      if (statement.startsWith('SELECT id, external_page_id, is_active FROM public.facebook_pages')) {
        const rows = options.pageRows ?? [{ id: PAGE_UUID, external_page_id: TARGET_PAGE, is_active: true }];
        return { rows, rowCount: rows.length };
      }
      if (statement.startsWith('SELECT count(*) AS category_count FROM public.categories')) {
        return { rows: [{ category_count: options.categoryCount ?? 3 }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT has_schema_privilege')) {
        const row = options.privilegeRow ?? DEFAULT_PRIVILEGES;
        return { rows: [row], rowCount: 1 };
      }
      if (statement.startsWith('SELECT count(*) AS duplicate_facebook_post_ids')) {
        return { rows: [{ duplicate_facebook_post_ids: options.counts?.duplicate_facebook_post_ids ?? DEFAULT_COUNTS.duplicate_facebook_post_ids }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT count(*) AS orphan_posts')) {
        return { rows: [{ orphan_posts: options.counts?.orphan_posts ?? DEFAULT_COUNTS.orphan_posts }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT count(*) AS orphan_post_analysis')) {
        return { rows: [{ orphan_post_analysis: options.counts?.orphan_post_analysis ?? DEFAULT_COUNTS.orphan_post_analysis }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT count(*) AS negative_post_engagement')) {
        return { rows: [{ negative_post_engagement: options.counts?.negative_post_engagement ?? DEFAULT_COUNTS.negative_post_engagement }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT count(*) AS invalid_sync_logs')) {
        return { rows: [{ invalid_sync_logs: options.counts?.invalid_sync_logs ?? DEFAULT_COUNTS.invalid_sync_logs }], rowCount: 1 };
      }
      if (statement.startsWith("SELECT count(*) FILTER (WHERE status = 'running') AS running_count")) {
        const row = options.syncCounts ?? {
          running_count: options.runningCount ?? 0,
          failed_count: options.failedCount ?? 0,
        };
        return { rows: [row], rowCount: 1 };
      }
      if (statement.startsWith('SELECT id, page_id, status, fetched_count, inserted_count, updated_count, failed_count, started_at, completed_at FROM public.sync_logs WHERE status = \'partial\'')) {
        const rows = options.partialRows ?? [];
        return { rows, rowCount: rows.length };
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
      if (options.connectError) throw errorWithCode(options.connectError);
      return client;
    },
    async end() {
      endCalls += 1;
      events.push({ type: 'pool-end' });
      if (options.poolEndError) throw errorWithCode(options.poolEndError);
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

async function run(options = {}, trackedPageId = TARGET_PAGE, readiness = {}) {
  const harness = makeHarness(options);
  const exitCode = await runReadOnlyVerification(harness.pool, trackedPageId, harness.writeLine, {
    expectedGraphApiVersion: readiness.expectedGraphApiVersion ?? 'v27.0',
    inspectCheckpoint: readiness.inspectCheckpoint ?? (async () => readiness.checkpoint ?? ABSENT_CHECKPOINT),
  });
  return { harness, exitCode, result: harness.json() };
}

test('healthy schema completes in one read-only transaction and returns sanitized verified output', async () => {
  const { harness, exitCode, result } = await run();

  const statements = harness.events
    .filter((event) => event.type === 'query')
    .map((event) => event.statement);
  assert.equal(statements[0], 'BEGIN TRANSACTION READ ONLY');
  assert.equal(statements.at(-1), 'ROLLBACK');
  assert.ok(statements.slice(1, -1).every((statement) => statement.startsWith('SELECT ')));
  assert.equal(new Set(harness.events.filter((event) => event.type === 'query').map((event) => event.clientId)).size, 1);
  assert.deepEqual(
    harness.events.find((event) => event.statement?.startsWith('SELECT id, external_page_id, is_active')).values,
    [TARGET_PAGE]
  );
  assert.deepEqual(harness.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
  assert.equal(exitCode, 0);
  assert.equal(result.status, 'verified');
  assert.equal(result.checks.database.status, 'verified');
  assert.equal(result.checks.database.currentDatabase, EXPECTED_DATABASE);
  assert.equal(result.checks.database.currentSchema, EXPECTED_SCHEMA);
  assert.equal(result.checks.database.serverVersion, 'PostgreSQL 16.16 mock');
  assert.equal(result.checks.targetPage.status, 'verified');
  assert.equal(result.checks.targetPage.matchingRows, 1);
  assert.equal(result.checks.targetPage.internalUuidMatches, true);
  assert.equal(result.checks.schema.status, 'verified');
  assert.equal(result.checks.constraints.status, 'verified');
  assert.equal(result.checks.indexes.status, 'verified');
  assert.equal(result.checks.triggers.status, 'verified');
  assert.equal(result.checks.privileges.status, 'verified');
  assert.equal(result.checks.dataIntegrity.status, 'verified');
  assert.equal(result.checks.syncState.status, 'verified');
  assert.equal(result.checks.categories.count, 3);
  assert.equal(harness.output[0].includes('mock_app_user'), true);
  assert.equal(harness.output[0].includes('private diagnostic detail'), false);
});

test('wrong database is incomplete', async () => {
  const { exitCode, result } = await run({
    identity: { database: 'other_db', schema: EXPECTED_SCHEMA, db_user: 'u', server_version: '16' },
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.database.status, 'incomplete');
});

test('wrong schema is incomplete', async () => {
  const { exitCode, result } = await run({
    identity: { database: EXPECTED_DATABASE, schema: 'other_schema', db_user: 'u', server_version: '16' },
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.database.currentSchema, 'other_schema');
  assert.equal(result.checks.database.status, 'incomplete');
});

test('configured Page ID mismatch is incomplete', async () => {
  const { exitCode, result } = await run({}, '472557406152243');
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.targetPage.configuredPageMatches, false);
  assert.equal(result.checks.targetPage.status, 'incomplete');
});

test('missing Page is incomplete', async () => {
  const { exitCode, result } = await run({ pageRows: [] });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.targetPage.found, false);
  assert.equal(result.checks.targetPage.matchingRows, 0);
  assert.equal(result.checks.targetPage.status, 'incomplete');
});

test('duplicate Page rows are incomplete', async () => {
  const { exitCode, result } = await run({
    pageRows: [
      { id: PAGE_UUID, external_page_id: TARGET_PAGE, is_active: true },
      { id: PAGE_UUID, external_page_id: TARGET_PAGE, is_active: true },
    ],
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.targetPage.matchingRows, 2);
  assert.equal(result.checks.targetPage.internalUuidMatches, false);
  assert.equal(result.checks.targetPage.status, 'incomplete');
});

test('wrong Page UUID is incomplete', async () => {
  const { exitCode, result } = await run({
    pageRows: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', external_page_id: TARGET_PAGE, is_active: true }],
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.targetPage.internalUuidMatches, false);
  assert.equal(result.checks.targetPage.status, 'incomplete');
});

test('inactive Page is incomplete', async () => {
  const { exitCode, result } = await run({
    pageRows: [{ id: PAGE_UUID, external_page_id: TARGET_PAGE, is_active: false }],
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.targetPage.isActive, false);
  assert.equal(result.checks.targetPage.status, 'incomplete');
});

test('missing required table is incomplete and skips dependent checks', async () => {
  const columnRows = defaultColumnRows().filter((row) => row.table_name !== 'post_analysis');
  const { harness, exitCode, result } = await run({ columnRows });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.ok(result.checks.schema.missingTables.includes('post_analysis'));
  assert.equal(result.checks.schema.status, 'incomplete');
  assert.equal(result.checks.dataIntegrity.orphanPostAnalysis, null);
  assert.equal(result.checks.dataIntegrity.status, 'incomplete');
  assert.equal(harness.events.some((event) => event.statement?.startsWith('SELECT count(*) AS orphan_post_analysis')), false);
});

test('missing required column is incomplete', async () => {
  const columnRows = defaultColumnRows().filter((row) => !(row.table_name === 'posts' && row.column_name === 'permalink_url'));
  const { exitCode, result } = await run({ columnRows });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.checks.schema.missingColumns, [{ table: 'posts', column: 'permalink_url' }]);
  assert.equal(result.checks.schema.status, 'incomplete');
});

test('missing constraints are reported with primary, unique, foreign-key, and check gaps', async () => {
  const removed = new Set([
    'posts_pkey',
    'posts_facebook_post_id_key',
    'posts_page_id_fkey',
    'post_analysis_post_id_fkey',
    'sync_logs_status_check',
    'sync_logs_failed_count_check',
  ]);
  const constraintRows = DEFAULT_CONSTRAINTS.filter((row) => !removed.has(row.conname));
  const { exitCode, result } = await run({ constraintRows });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.constraints.status, 'incomplete');
  for (const expected of [
    'posts: primary key (id)',
    'posts: unique (facebook_post_id)',
    'posts: foreign key (page_id) -> facebook_pages(id)',
    'post_analysis: foreign key (post_id) -> posts(id) on delete cascade',
    'sync_logs: check status in (running, success, partial, failed)',
    'sync_logs: check failed_count >= 0',
  ]) {
    assert.ok(result.checks.constraints.missing.includes(expected), `missing ${expected}`);
  }
});

test('missing indexes are reported', async () => {
  const indexRows = DEFAULT_INDEXES.filter((row) => !['idx_posts_page_created', 'idx_analysis_status', 'idx_sync_logs_started'].includes(row.indexname));
  const { exitCode, result } = await run({ indexRows });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.indexes.status, 'incomplete');
  assert.deepEqual(result.checks.indexes.missing, [
    'posts.idx_posts_page_created',
    'post_analysis.idx_analysis_status',
    'sync_logs.idx_sync_logs_started',
  ]);
});

test('unexpected user-defined triggers are reported as incomplete', async () => {
  const { exitCode, result } = await run({
    triggerRows: [
      { table_name: 'sync_logs', tgname: 'trg_sync' },
      { table_name: 'posts', tgname: 'trg_posts' },
    ],
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.triggers.status, 'incomplete');
  assert.deepEqual(result.checks.triggers.unexpected, ['posts.trg_posts', 'sync_logs.trg_sync']);
});

test('missing privileges are reported without any write test', async () => {
  const { harness, exitCode, result } = await run({
    privilegeRow: {
      ...DEFAULT_PRIVILEGES,
      schema_usage: false,
      posts_insert: false,
      sync_logs_update: false,
      uuid_function_execute: false,
    },
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.privileges.status, 'incomplete');
  assert.deepEqual(result.checks.privileges.missing, [
    'schemaUsage',
    'postsInsert',
    'syncLogsUpdate',
    'uuidFunctionExecute',
  ]);
  const statements = harness.events.filter((event) => event.type === 'query').map((event) => event.statement);
  assert.ok(statements.every((statement) =>
    statement === 'BEGIN TRANSACTION READ ONLY' ||
    statement === 'ROLLBACK' ||
    statement.startsWith('SELECT ') ||
    statement.startsWith('SELECT\n')
  ));
});

test('data integrity failures are reported as aggregate counts only', async () => {
  const { harness, exitCode, result } = await run({
    counts: {
      duplicate_facebook_post_ids: 2,
      orphan_posts: 1,
      orphan_post_analysis: 3,
      negative_post_engagement: 4,
      invalid_sync_logs: 5,
    },
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.deepEqual(result.checks.dataIntegrity, {
    status: 'incomplete',
    duplicateFacebookPostIds: 2,
    orphanPosts: 1,
    orphanPostAnalysis: 3,
    negativePostEngagement: 4,
    invalidSyncLogs: 5,
  });
  const statements = harness.events.filter((event) => event.type === 'query').map((event) => event.statement);
  assert.equal(statements.some((statement) => statement.includes('message')), false);
});

test('existing running and partial Sync Logs require review', async () => {
  const { exitCode, result } = await run({
    runningCount: 2,
    partialRows: [{
      id: '11111111-1111-4111-8111-111111111111',
      page_id: PAGE_UUID,
      status: 'partial',
      fetched_count: 1,
      inserted_count: 1,
      updated_count: 0,
      failed_count: 0,
      started_at: '2026-12-28T01:58:49.125Z',
      completed_at: '2026-12-28T01:58:50.252Z',
    }],
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.syncState.runningLogs, 2);
  assert.equal(result.checks.syncState.partialLogs, 1);
  assert.equal(result.checks.syncState.state, 'review-required');
  assert.equal(result.checks.syncState.status, 'incomplete');
});

test('empty Categories is reported but does not by itself block verified status', async () => {
  const { exitCode, result } = await run({ categoryCount: 0 });
  assert.equal(exitCode, 0);
  assert.equal(result.status, 'verified');
  assert.equal(result.checks.categories.count, 0);
  assert.equal(result.checks.categories.status, 'empty');
});

test('primary SQL failure stays primary, rollback failure is secondary, and secrets are sanitized', async () => {
  const secret = 'very-private-password-value';
  const { harness, exitCode, result } = await run({
    failOn: (statement) => statement.startsWith('SELECT c.relname AS table_name, con.conname'),
    errorCode: '42P01',
    errorMessage: `relation failed with ${secret}`,
    rollbackError: '08006',
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(result, {
    status: 'failed',
    stage: 'query.constraints',
    errorCode: '42P01',
    rollbackErrorCode: '08006',
  });
  assert.equal(harness.output[0].includes(secret), false);
  assert.equal(harness.output[0].includes('relation failed'), false);
  assert.deepEqual(harness.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
});

test('connection failure still closes the pool once without releasing a client', async () => {
  const { harness, exitCode, result } = await run({
    connectError: 'ENOTFOUND',
    errorMessage: 'host secret connection string',
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(result, {
    status: 'failed',
    stage: 'pool.connect',
    errorCode: 'ENOTFOUND',
  });
  assert.equal(harness.output[0].includes('secret'), false);
  assert.deepEqual(harness.counts(), { connectCalls: 1, releaseCalls: 0, endCalls: 1 });
});

test('rollback and pool-end failures are reported as fixed safe codes', async () => {
  const { harness, exitCode, result } = await run({
    rollbackError: '08006',
    poolEndError: 'ECONNRESET',
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(result, {
    status: 'failed',
    stage: 'transaction.rollback',
    errorCode: '08006',
    poolShutdownErrorCode: 'ECONNRESET',
  });
  assert.deepEqual(harness.counts(), { connectCalls: 1, releaseCalls: 1, endCalls: 1 });
});

test('unexpected query failure returns failed and never verified', async () => {
  const { exitCode, result, harness } = await run({
    failOn: (statement) => statement.startsWith('SELECT count(*) AS duplicate_facebook_post_ids'),
    errorCode: '57014',
    errorMessage: 'statement timeout for secret-detail',
  });
  assert.equal(exitCode, 1);
  assert.equal(result.status, 'failed');
  assert.equal(result.stage, 'query.data-integrity.duplicates');
  assert.equal(result.errorCode, '57014');
  assert.equal(harness.output[0].includes('secret-detail'), false);
});

test('malformed count result cannot yield verified status', async () => {
  const { exitCode, result } = await run({
    counts: { duplicate_facebook_post_ids: 'not-a-number' },
  });
  assert.equal(exitCode, 2);
  assert.equal(result.status, 'incomplete');
  assert.equal(result.checks.dataIntegrity.duplicateFacebookPostIds, null);
  assert.equal(result.checks.dataIntegrity.status, 'incomplete');
});
