import test, { before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { PostRepository } from '../server/src/sync/postRepository.ts';
import { SyncLogRepository } from '../server/src/sync/syncLogRepository.ts';
import { SyncService } from '../server/src/sync/syncService.ts';
import { mapMetaPosts } from '../server/src/sync/postMapper.ts';
import { resolveFacebookPage, PageResolutionError } from '../server/src/sync/pageRepository.ts';
import { CheckpointStore } from '../server/src/sync/checkpointStore.ts';

const { Client, Pool } = pg;

const PAGE_A_ID = '11111111-1111-4111-8111-111111111111';
const PAGE_B_ID = '22222222-2222-4222-8222-222222222222';
const PAGE_INACTIVE_ID = '33333333-3333-4333-8333-333333333333';
const NONEXISTENT_PAGE_ID = '44444444-4444-4444-8444-444444444444';
const PAGE_A_EXTERNAL = '900000000000001';
const PAGE_B_EXTERNAL = '900000000000002';
const PAGE_INACTIVE_EXTERNAL = '900000000000003';
const PAGE_MISSING_EXTERNAL = '900000000000999';
const CATEGORY_ID = '55555555-5555-4555-8555-555555555555';
const RUN_TIMESTAMP = '2026-12-20T10:30:00.000Z';

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Refusing to run: missing explicit test-only setting ${name}.`);
  return value;
}

function loadTestConfig() {
  if (process.env.PHASE_5_6_3_TEST_PG_ENABLED !== '1') {
    throw new Error('Refusing to run without PHASE_5_6_3_TEST_PG_ENABLED=1 and explicit temporary-database settings.');
  }
  const host = requiredEnv('PHASE_5_6_3_TEST_PG_HOST');
  if (host !== '127.0.0.1') {
    throw new Error('Refusing to run: temporary PostgreSQL must be reached through 127.0.0.1 only.');
  }
  const port = Number(requiredEnv('PHASE_5_6_3_TEST_PG_PORT'));
  if (!Number.isSafeInteger(port) || port < 1 || port > 65535) {
    throw new Error('Refusing to run: invalid test-only PostgreSQL port.');
  }
  const database = requiredEnv('PHASE_5_6_3_TEST_PG_DATABASE');
  if (database === 'social_analytics' || !/^social_analytics_test_[a-f0-9]+$/.test(database)) {
    throw new Error('Refusing to run: database must be an explicitly named temporary test database.');
  }
  const user = requiredEnv('PHASE_5_6_3_TEST_PG_USER');
  if (!/^social_test_[a-f0-9]+$/.test(user)) {
    throw new Error('Refusing to run: user must be an explicitly named temporary test role.');
  }
  const password = requiredEnv('PHASE_5_6_3_TEST_PG_PASSWORD');
  if (password.length < 24) {
    throw new Error('Refusing to run: synthetic test password is too short.');
  }
  return { host, port, database, user, password };
}

const TEST_CONFIG = loadTestConfig();

const PG_CLIENT_BASE = {
  host: TEST_CONFIG.host,
  port: TEST_CONFIG.port,
  database: TEST_CONFIG.database,
  user: TEST_CONFIG.user,
  password: TEST_CONFIG.password,
  connectionTimeoutMillis: 5_000,
  application_name: 'phase-5-6-3-temp-postgres-smoke',
};

const SCHEMA_SQL = `
CREATE TABLE public.categories (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  name varchar NOT NULL,
  description text,
  is_active boolean NOT NULL DEFAULT true,
  CONSTRAINT categories_pkey PRIMARY KEY (id),
  CONSTRAINT categories_name_key UNIQUE (name)
);

CREATE TABLE public.facebook_pages (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  external_page_id varchar NOT NULL,
  name varchar NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  CONSTRAINT facebook_pages_pkey PRIMARY KEY (id),
  CONSTRAINT facebook_pages_external_page_id_key UNIQUE (external_page_id)
);

CREATE TABLE public.posts (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  page_id uuid NOT NULL,
  facebook_post_id varchar(150) NOT NULL,
  message text,
  created_time timestamp with time zone NOT NULL,
  post_type varchar(50),
  permalink_url text,
  media_url text,
  like_count integer,
  comment_count integer,
  share_count integer,
  synced_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT posts_pkey PRIMARY KEY (id),
  CONSTRAINT posts_facebook_post_id_key UNIQUE (facebook_post_id),
  CONSTRAINT posts_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.facebook_pages(id),
  CONSTRAINT posts_like_count_check CHECK (like_count IS NULL OR like_count >= 0),
  CONSTRAINT posts_comment_count_check CHECK (comment_count IS NULL OR comment_count >= 0),
  CONSTRAINT posts_share_count_check CHECK (share_count IS NULL OR share_count >= 0)
);

CREATE TABLE public.post_analysis (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  post_id uuid NOT NULL,
  category_id uuid,
  summary text,
  keywords jsonb NOT NULL DEFAULT '[]'::jsonb,
  sentiment varchar(30),
  analysis_status varchar(30) NOT NULL DEFAULT 'pending',
  analysis_provider varchar(100),
  analysis_model varchar(100),
  analyzed_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT post_analysis_pkey PRIMARY KEY (id),
  CONSTRAINT post_analysis_post_id_key UNIQUE (post_id),
  CONSTRAINT post_analysis_post_id_fkey FOREIGN KEY (post_id) REFERENCES public.posts(id) ON DELETE CASCADE,
  CONSTRAINT post_analysis_category_id_fkey FOREIGN KEY (category_id) REFERENCES public.categories(id),
  CONSTRAINT post_analysis_analysis_status_check CHECK (analysis_status IN ('pending', 'completed', 'failed'))
);

CREATE TABLE public.sync_logs (
  id uuid NOT NULL DEFAULT gen_random_uuid(),
  page_id uuid NOT NULL,
  status varchar(30) NOT NULL,
  fetched_count integer NOT NULL DEFAULT 0,
  inserted_count integer NOT NULL DEFAULT 0,
  updated_count integer NOT NULL DEFAULT 0,
  failed_count integer NOT NULL DEFAULT 0,
  error_message text,
  started_at timestamp with time zone NOT NULL DEFAULT now(),
  completed_at timestamp with time zone,
  CONSTRAINT sync_logs_pkey PRIMARY KEY (id),
  CONSTRAINT sync_logs_page_id_fkey FOREIGN KEY (page_id) REFERENCES public.facebook_pages(id),
  CONSTRAINT sync_logs_status_check CHECK (status IN ('running', 'success', 'partial', 'failed')),
  CONSTRAINT sync_logs_fetched_count_check CHECK (fetched_count >= 0),
  CONSTRAINT sync_logs_inserted_count_check CHECK (inserted_count >= 0),
  CONSTRAINT sync_logs_updated_count_check CHECK (updated_count >= 0),
  CONSTRAINT sync_logs_failed_count_check CHECK (failed_count >= 0)
);

CREATE INDEX idx_posts_page_created ON public.posts (page_id, created_time DESC, id DESC);
CREATE INDEX idx_posts_created_time ON public.posts (created_time DESC);
CREATE INDEX idx_posts_type ON public.posts (post_type);
CREATE INDEX idx_analysis_category ON public.post_analysis (category_id);
CREATE INDEX idx_analysis_status ON public.post_analysis (analysis_status);
CREATE INDEX idx_sync_logs_started ON public.sync_logs (started_at DESC);
`;

let client;
let pool;

async function assertTemporaryDatabase(queryClient) {
  const result = await queryClient.query(
    `SELECT current_database() AS database,
            current_user AS user_name,
            current_setting('server_version_num') AS server_version_num`
  );
  const row = result.rows[0];
  assert.equal(row.database, TEST_CONFIG.database, 'unexpected database identity');
  assert.equal(row.user_name, TEST_CONFIG.user, 'unexpected database role');
  const versionNum = Number(row.server_version_num);
  assert.ok(Number.isSafeInteger(versionNum) && versionNum >= 160000 && versionNum < 170000,
    `expected PostgreSQL 16, got server_version_num=${row.server_version_num}`);
  return { database: row.database, user: row.user_name, versionNum };
}

async function seedPages() {
  await client.query(
    `INSERT INTO public.facebook_pages (id, external_page_id, name, is_active)
     VALUES
       ($1, $2, 'Synthetic Active Page A', true),
       ($3, $4, 'Synthetic Active Page B', true),
       ($5, $6, 'Synthetic Inactive Page', false)`,
    [PAGE_A_ID, PAGE_A_EXTERNAL, PAGE_B_ID, PAGE_B_EXTERNAL, PAGE_INACTIVE_ID, PAGE_INACTIVE_EXTERNAL]
  );
}

function postInput(overrides = {}) {
  return {
    facebook_post_id: 'synthetic_post_10001',
    page_id: PAGE_A_ID,
    message: 'synthetic fixture message',
    created_time: '2026-12-20T10:00:00.000Z',
    post_type: 'text',
    permalink_url: 'https://example.test/synthetic/posts/10001',
    media_url: 'https://cdn.example.test/synthetic/image.jpg',
    like_count: 5,
    share_count: 2,
    comment_count: 1,
    ...overrides,
  };
}

function metaPostDto(id = 'synthetic_meta_post_1', overrides = {}) {
  return {
    id,
    message: 'Synthetic service fixture message',
    created_time: '2026-12-20T10:00:00+00:00',
    permalink_url: 'https://example.test/synthetic/service/1',
    full_picture: 'https://cdn.example.test/synthetic/service-1.jpg',
    attachments: { data: [{ media_type: 'photo', type: 'photo' }] },
    shares: { count: 2 },
    likes: { summary: { total_count: 7 } },
    comments: { summary: { total_count: 3 } },
    ...overrides,
  };
}

function advisoryLockKey(externalPageId) {
  return createHash('sha256')
    .update(`social-media-analytics:facebook-page:${externalPageId}`)
    .digest()
    .readBigInt64BE(0)
    .toString();
}

async function getPostByFacebookId(facebookPostId) {
  const result = await client.query(
    `SELECT id, page_id, facebook_post_id, message, created_time, post_type,
            permalink_url, media_url, like_count, share_count, comment_count,
            synced_at, updated_at
     FROM public.posts
     WHERE facebook_post_id = $1`,
    [facebookPostId]
  );
  return result.rows[0] ?? null;
}

async function getSyncLog(logId) {
  const result = await client.query(
    `SELECT id, page_id, status, fetched_count, inserted_count, updated_count,
            failed_count, error_message, started_at, completed_at
     FROM public.sync_logs
     WHERE id = $1`,
    [logId]
  );
  return result.rows[0] ?? null;
}

async function makeCheckpointDirectory(t) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'phase-5-6-3-checkpoint-'));
  t.after(async () => fs.rm(directory, { recursive: true, force: true }));
  return directory;
}

function createSyncHarness(targetPool, checkpointDirectory, options = {}) {
  const config = {
    pageId: options.pageId ?? PAGE_A_EXTERNAL,
    graphApiVersion: 'v27.0',
    pageAccessToken: 'synthetic-test-token-not-a-credential',
    pageSize: 50,
    maxPages: 5,
    retryCount: 2,
    checkpointPath: checkpointDirectory,
  };
  const pages = [...(options.pages ?? [{ posts: [metaPostDto()], nextContinuationUrl: null }])];
  const graphCalls = [];
  const graphClient = {
    async fetchPage(continuationUrl) {
      graphCalls.push(continuationUrl ?? null);
      if (options.graphError) throw options.graphError;
      const next = pages.shift();
      if (!next) throw Object.assign(new Error('synthetic graph page exhausted'), { code: 'TEST_PAGE_EXHAUSTED' });
      return next;
    },
  };
  const postRepository = new PostRepository(targetPool);
  const syncLogRepository = options.syncLogRepository ?? new SyncLogRepository(targetPool);
  const service = new SyncService({
    loadConfig: () => config,
    resolvePage: (externalPageId) => resolveFacebookPage(externalPageId, targetPool),
    pool: targetPool,
    createGraphClient: () => graphClient,
    mapPosts: mapMetaPosts,
    postRepository,
    syncLogRepository,
    createCheckpointStore: (syncConfig) => new CheckpointStore(syncConfig),
    now: () => options.now ?? RUN_TIMESTAMP,
  });
  return { service, config, graphCalls };
}

async function assertPoolCleanlyIdle(checkedPool) {
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(checkedPool.waitingCount, 0, 'pool should not have waiting clients');
  assert.equal(checkedPool.idleCount, checkedPool.totalCount, 'all pool clients should be idle/released');
}

before(async () => {
  client = new Client({ ...PG_CLIENT_BASE, application_name: 'phase-5-6-3-schema-bootstrap' });
  await client.connect();
  await assertTemporaryDatabase(client);
  await client.query(SCHEMA_SQL);
  pool = new Pool({ ...PG_CLIENT_BASE, max: 5, application_name: 'phase-5-6-3-repository-tests' });
});

beforeEach(async () => {
  await assertTemporaryDatabase(client);
  await client.query(
    'TRUNCATE public.post_analysis, public.posts, public.sync_logs, public.facebook_pages, public.categories CASCADE'
  );
  await seedPages();
});

after(async () => {
  if (pool) await pool.end();
  if (client) await client.end();
});

test('1. inserts a new Post and replays the same Post without duplication', async () => {
  const repository = new PostRepository(pool);
  const input = postInput();
  const first = await repository.persistPosts([input], '2026-12-20T10:00:00.000Z');
  assert.equal(first.insertedCount, 1);
  assert.equal(first.updatedCount, 0);
  assert.equal(first.unchangedCount, 0);
  assert.equal(first.failedCount, 0);

  const inserted = await getPostByFacebookId(input.facebook_post_id);
  assert.ok(inserted);
  assert.equal(inserted.page_id, PAGE_A_ID);
  assert.equal(inserted.message, input.message);
  assert.equal(inserted.created_time.toISOString(), '2026-12-20T10:00:00.000Z');
  assert.equal(inserted.synced_at.toISOString(), '2026-12-20T10:00:00.000Z');
  assert.equal(inserted.updated_at.toISOString(), '2026-12-20T10:00:00.000Z');

  const replay = await repository.persistPosts([structuredClone(input)], '2026-12-20T10:05:00.000Z');
  assert.equal(replay.insertedCount, 0);
  assert.equal(replay.updatedCount, 0);
  assert.equal(replay.unchangedCount, 1);
  assert.equal(replay.failedCount, 0);

  const count = await client.query('SELECT count(*)::int AS count FROM public.posts WHERE facebook_post_id = $1', [input.facebook_post_id]);
  assert.equal(count.rows[0].count, 1);
  const replayRow = await getPostByFacebookId(input.facebook_post_id);
  assert.equal(replayRow.synced_at.toISOString(), '2026-12-20T10:00:00.000Z');
  assert.equal(replayRow.updated_at.toISOString(), '2026-12-20T10:00:00.000Z');
});

test('2. applies a changed update and leaves a no-op update unchanged', async () => {
  const repository = new PostRepository(pool);
  const input = postInput();
  await repository.persistPosts([input], '2026-12-20T10:00:00.000Z');
  const before = await getPostByFacebookId(input.facebook_post_id);

  const changed = { ...input, message: 'synthetic changed message', like_count: 9, comment_count: 4 };
  const update = await repository.persistPosts([changed], '2026-12-20T10:10:00.000Z');
  assert.equal(update.insertedCount, 0);
  assert.equal(update.updatedCount, 1);
  assert.equal(update.unchangedCount, 0);
  assert.equal(update.failedCount, 0);

  const afterUpdate = await getPostByFacebookId(input.facebook_post_id);
  assert.equal(afterUpdate.id, before.id);
  assert.equal(afterUpdate.page_id, PAGE_A_ID);
  assert.equal(afterUpdate.message, 'synthetic changed message');
  assert.equal(afterUpdate.like_count, 9);
  assert.equal(afterUpdate.comment_count, 4);
  assert.equal(afterUpdate.synced_at.toISOString(), '2026-12-20T10:10:00.000Z');
  assert.equal(afterUpdate.updated_at.toISOString(), '2026-12-20T10:10:00.000Z');

  const noop = await repository.persistPosts([changed], '2026-12-20T10:20:00.000Z');
  assert.equal(noop.insertedCount, 0);
  assert.equal(noop.updatedCount, 0);
  assert.equal(noop.unchangedCount, 1);
  assert.equal(noop.failedCount, 0);

  const afterNoop = await getPostByFacebookId(input.facebook_post_id);
  assert.equal(afterNoop.id, before.id);
  assert.equal(afterNoop.message, 'synthetic changed message');
  assert.equal(afterNoop.synced_at.toISOString(), '2026-12-20T10:10:00.000Z');
  assert.equal(afterNoop.updated_at.toISOString(), '2026-12-20T10:10:00.000Z');
});

test('3. advances synced_at and updated_at together only for real changes', async () => {
  const repository = new PostRepository(pool);
  const input = postInput({ facebook_post_id: 'synthetic_post_timestamps' });
  await repository.persistPosts([input], '2026-12-20T11:00:00.000Z');
  const seeded = await getPostByFacebookId(input.facebook_post_id);
  assert.ok(seeded);

  const changed = { ...input, share_count: 12 };
  await repository.persistPosts([changed], '2026-12-20T11:05:00.000Z');
  const updated = await getPostByFacebookId(input.facebook_post_id);
  assert.ok(updated);
  assert.equal(updated.id, seeded.id);
  assert.equal(updated.synced_at.toISOString(), '2026-12-20T11:05:00.000Z');
  assert.equal(updated.updated_at.toISOString(), updated.synced_at.toISOString());

  const noop = await repository.persistPosts([changed], '2026-12-20T11:10:00.000Z');
  assert.equal(noop.unchangedCount, 1);
  const replay = await getPostByFacebookId(input.facebook_post_id);
  assert.equal(replay.synced_at.toISOString(), '2026-12-20T11:05:00.000Z');
  assert.equal(replay.updated_at.toISOString(), '2026-12-20T11:05:00.000Z');
});

test('4. preserves stored values on incoming NULLs and stores optional NULLs on insert', async () => {
  const repository = new PostRepository(pool);
  const existing = postInput({
    facebook_post_id: 'synthetic_post_null_preservation',
    message: 'stored message',
    post_type: 'photo',
    permalink_url: 'https://example.test/synthetic/stored-post',
    media_url: 'https://cdn.example.test/synthetic/stored.jpg',
    like_count: 11,
    share_count: 6,
    comment_count: 3,
  });
  await repository.persistPosts([existing], '2026-12-20T12:00:00.000Z');

  const incomingNulls = {
    ...existing,
    message: null,
    post_type: null,
    permalink_url: null,
    media_url: null,
    like_count: null,
    share_count: null,
    comment_count: null,
  };
  const result = await repository.persistPosts([incomingNulls], '2026-12-20T12:05:00.000Z');
  assert.equal(result.updatedCount, 0);
  assert.equal(result.unchangedCount, 1);

  const preserved = await getPostByFacebookId(existing.facebook_post_id);
  assert.equal(preserved.message, 'stored message');
  assert.equal(preserved.post_type, 'photo');
  assert.equal(preserved.permalink_url, existing.permalink_url);
  assert.equal(preserved.media_url, existing.media_url);
  assert.equal(preserved.like_count, 11);
  assert.equal(preserved.share_count, 6);
  assert.equal(preserved.comment_count, 3);
  assert.equal(preserved.synced_at.toISOString(), '2026-12-20T12:00:00.000Z');
  assert.equal(preserved.updated_at.toISOString(), '2026-12-20T12:00:00.000Z');

  const optionalNullPost = postInput({
    facebook_post_id: 'synthetic_post_null_insert',
    message: '   ',
    post_type: 'not-a-valid-post-type',
    permalink_url: 'http://insecure.example.test/post',
    media_url: 'https://user:pass@example.test/post',
    like_count: -1,
    share_count: 2_147_483_648,
    comment_count: 2.5,
  });
  const insertResult = await repository.persistPosts([optionalNullPost], '2026-12-20T12:10:00.000Z');
  assert.equal(insertResult.insertedCount, 1);
  const inserted = await getPostByFacebookId(optionalNullPost.facebook_post_id);
  assert.equal(inserted.message, null);
  assert.equal(inserted.post_type, null);
  assert.equal(inserted.permalink_url, null);
  assert.equal(inserted.media_url, null);
  assert.equal(inserted.like_count, null);
  assert.equal(inserted.share_count, null);
  assert.equal(inserted.comment_count, null);
});

test('5. rejects a cross-Page integrity mismatch and rolls back the whole batch', async () => {
  const repository = new PostRepository(pool);
  const existing = postInput({ facebook_post_id: 'synthetic_post_integrity', message: 'original stored message' });
  await repository.persistPosts([existing], '2026-12-20T13:00:00.000Z');
  const stored = await getPostByFacebookId(existing.facebook_post_id);

  await client.query(
    'INSERT INTO public.categories (id, name, is_active) VALUES ($1, $2, true)',
    [CATEGORY_ID, 'Synthetic Category']
  );
  const insertedAnalysis = await client.query(
    `INSERT INTO public.post_analysis (post_id, category_id, summary, analysis_status)
     VALUES ($1, $2, 'synthetic analysis summary', 'pending')
     RETURNING id, post_id, category_id, summary, analysis_status, keywords`,
    [stored.id, CATEGORY_ID]
  );
  const analysisBefore = insertedAnalysis.rows[0];

  const result = await repository.persistPosts([
    postInput({ facebook_post_id: 'synthetic_post_new_before_mismatch', page_id: PAGE_A_ID }),
    postInput({
      facebook_post_id: existing.facebook_post_id,
      page_id: PAGE_B_ID,
      message: 'attempted cross-page reassignment',
    }),
  ], '2026-12-20T13:05:00.000Z');

  assert.equal(result.insertedCount, 0);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.unchangedCount, 0);
  assert.equal(result.failedCount, 2);
  assert.deepEqual(result.errors, [{ code: 'PAGE_INTEGRITY_ERROR', count: 2 }]);

  assert.equal(await getPostByFacebookId('synthetic_post_new_before_mismatch'), null);
  const unchanged = await getPostByFacebookId(existing.facebook_post_id);
  assert.equal(unchanged.id, stored.id);
  assert.equal(unchanged.page_id, PAGE_A_ID);
  assert.equal(unchanged.message, 'original stored message');
  assert.equal(unchanged.synced_at.toISOString(), '2026-12-20T13:00:00.000Z');
  assert.equal(unchanged.updated_at.toISOString(), '2026-12-20T13:00:00.000Z');

  const analysisAfter = await client.query('SELECT id, post_id, category_id, summary, analysis_status, keywords FROM public.post_analysis');
  assert.equal(analysisAfter.rowCount, 1);
  assert.deepEqual(analysisAfter.rows[0], analysisBefore);
});

test('6. handles a real SQL constraint failure and rolls back the batch', async () => {
  const repository = new PostRepository(pool);
  const existing = postInput({ facebook_post_id: 'synthetic_post_existing', message: 'existing stable message' });
  await repository.persistPosts([existing], '2026-12-20T14:00:00.000Z');
  const stored = await getPostByFacebookId(existing.facebook_post_id);

  const result = await repository.persistPosts([
    postInput({ facebook_post_id: existing.facebook_post_id, message: 'should not commit' }),
    postInput({ facebook_post_id: 'synthetic_post_valid_but_rolled_back', page_id: PAGE_A_ID }),
    postInput({ facebook_post_id: 'synthetic_post_fk_violation', page_id: NONEXISTENT_PAGE_ID }),
  ], '2026-12-20T14:05:00.000Z');

  assert.equal(result.insertedCount, 0);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.unchangedCount, 0);
  assert.equal(result.failedCount, 3);
  assert.deepEqual(result.errors, [{ code: 'BATCH_ROLLED_BACK', count: 3 }]);

  assert.equal(await getPostByFacebookId('synthetic_post_valid_but_rolled_back'), null);
  assert.equal(await getPostByFacebookId('synthetic_post_fk_violation'), null);
  const unchanged = await getPostByFacebookId(existing.facebook_post_id);
  assert.equal(unchanged.id, stored.id);
  assert.equal(unchanged.message, 'existing stable message');
  assert.equal(unchanged.synced_at.toISOString(), '2026-12-20T14:00:00.000Z');
  assert.equal(unchanged.updated_at.toISOString(), '2026-12-20T14:00:00.000Z');
});

test('7. rolls back Post writes when Sync Log counter persistence fails', async (t) => {
  const checkpointDirectory = await makeCheckpointDirectory(t);
  const dedicatedPool = new Pool({ ...PG_CLIENT_BASE, max: 4, application_name: 'phase-5-6-3-counter-rollback' });
  t.after(async () => dedicatedPool.end());

  const realLogRepository = new SyncLogRepository(dedicatedPool);
  let failFirstCounterCall = true;
  const failingLogRepository = {
    createRunningLog: (...args) => realLogRepository.createRunningLog(...args),
    getById: (...args) => realLogRepository.getById(...args),
    incrementCounters: async (...args) => {
      if (failFirstCounterCall) {
        failFirstCounterCall = false;
        throw new Error('synthetic counter persistence failure');
      }
      return realLogRepository.incrementCounters(...args);
    },
    recordError: (...args) => realLogRepository.recordError(...args),
    complete: (...args) => realLogRepository.complete(...args),
  };

  const { service } = createSyncHarness(dedicatedPool, checkpointDirectory, { syncLogRepository: failingLogRepository });
  const result = await service.run();

  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'SYNC_OPERATION_FAILED');
  assert.equal(result.insertedCount, 0);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 1);
  assert.equal(await getPostByFacebookId('synthetic_meta_post_1'), null);

  const log = await getSyncLog(result.syncLogId);
  assert.ok(log);
  assert.equal(log.status, 'failed');
  assert.equal(log.fetched_count, 1);
  assert.equal(log.inserted_count, 0);
  assert.equal(log.updated_count, 0);
  assert.equal(log.failed_count, 1);
  assert.equal(log.error_message, 'SYNC_OPERATION_FAILED');
  assert.ok(log.completed_at instanceof Date);

  const runningCount = await client.query("SELECT count(*)::int AS count FROM public.sync_logs WHERE status = 'running'");
  assert.equal(runningCount.rows[0].count, 0);
  await assertPoolCleanlyIdle(dedicatedPool);

  const lockCheck = new Client({ ...PG_CLIENT_BASE, application_name: 'phase-5-6-3-lock-check-after-failure' });
  await lockCheck.connect();
  try {
    const key = advisoryLockKey(PAGE_A_EXTERNAL);
    const acquired = await lockCheck.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [key]);
    assert.equal(acquired.rows[0].acquired, true);
    const released = await lockCheck.query('SELECT pg_advisory_unlock($1::bigint) AS released', [key]);
    assert.equal(released.rows[0].released, true);
  } finally {
    await lockCheck.end();
  }
});

test('8. commits Post writes and Sync Log changes together on success', async (t) => {
  const checkpointDirectory = await makeCheckpointDirectory(t);
  const dedicatedPool = new Pool({ ...PG_CLIENT_BASE, max: 4, application_name: 'phase-5-6-3-success-commit' });
  t.after(async () => dedicatedPool.end());

  const { service, graphCalls } = createSyncHarness(dedicatedPool, checkpointDirectory);
  const result = await service.run();

  assert.deepEqual(graphCalls, [null]);
  assert.equal(result.status, 'success');
  assert.equal(result.pagesFetched, 1);
  assert.equal(result.fetchedCount, 1);
  assert.equal(result.insertedCount, 1);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 0);
  assert.equal(result.errorCode, undefined);

  const post = await getPostByFacebookId('synthetic_meta_post_1');
  assert.ok(post);
  assert.equal(post.page_id, PAGE_A_ID);
  assert.equal(post.message, 'Synthetic service fixture message');
  assert.equal(post.like_count, 7);
  assert.equal(post.share_count, 2);
  assert.equal(post.comment_count, 3);
  assert.equal(post.synced_at.toISOString(), RUN_TIMESTAMP);
  assert.equal(post.updated_at.toISOString(), RUN_TIMESTAMP);

  const log = await getSyncLog(result.syncLogId);
  assert.ok(log);
  assert.equal(log.page_id, PAGE_A_ID);
  assert.equal(log.status, 'success');
  assert.equal(log.fetched_count, 1);
  assert.equal(log.inserted_count, 1);
  assert.equal(log.updated_count, 0);
  assert.equal(log.failed_count, 0);
  assert.equal(log.error_message, null);
  assert.ok(log.started_at instanceof Date);
  assert.ok(log.completed_at instanceof Date);

  await assertPoolCleanlyIdle(dedicatedPool);
});

test('9. prevents concurrent advisory-lock ownership across independent PostgreSQL sessions', async () => {
  const sessionOne = new Client({ ...PG_CLIENT_BASE, application_name: 'phase-5-6-3-lock-session-one' });
  const sessionTwo = new Client({ ...PG_CLIENT_BASE, application_name: 'phase-5-6-3-lock-session-two' });
  await sessionOne.connect();
  await sessionTwo.connect();
  const key = advisoryLockKey(PAGE_A_EXTERNAL);

  try {
    const first = await sessionOne.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [key]);
    assert.equal(first.rows[0].acquired, true);
    const contended = await sessionTwo.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [key]);
    assert.equal(contended.rows[0].acquired, false);

    const checkpointDirectory = await fs.mkdtemp(path.join(os.tmpdir(), 'phase-5-6-3-lock-service-'));
    const servicePool = new Pool({ ...PG_CLIENT_BASE, max: 3, application_name: 'phase-5-6-3-already-running' });
    try {
      const { service, graphCalls } = createSyncHarness(servicePool, checkpointDirectory);
      const result = await service.run();
      assert.equal(result.status, 'already_running');
      assert.equal(result.pagesFetched, 0);
      assert.deepEqual(graphCalls, []);
      const logs = await client.query('SELECT count(*)::int AS count FROM public.sync_logs');
      assert.equal(logs.rows[0].count, 0);
      assert.equal(await getPostByFacebookId('synthetic_meta_post_1'), null);
      await assertPoolCleanlyIdle(servicePool);
    } finally {
      await servicePool.end();
      await fs.rm(checkpointDirectory, { recursive: true, force: true });
    }

    const unlocked = await sessionOne.query('SELECT pg_advisory_unlock($1::bigint) AS released', [key]);
    assert.equal(unlocked.rows[0].released, true);
    const reacquired = await sessionTwo.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [key]);
    assert.equal(reacquired.rows[0].acquired, true);
    const releasedByTwo = await sessionTwo.query('SELECT pg_advisory_unlock($1::bigint) AS released', [key]);
    assert.equal(releasedByTwo.rows[0].released, true);
  } finally {
    await sessionOne.end().catch(() => {});
    await sessionTwo.end().catch(() => {});
  }
});

test('10. releases the advisory lock and returns pool clients after a service failure', async (t) => {
  const checkpointDirectory = await makeCheckpointDirectory(t);
  const dedicatedPool = new Pool({ ...PG_CLIENT_BASE, max: 4, application_name: 'phase-5-6-3-cleanup-check' });
  t.after(async () => dedicatedPool.end());

  const graphError = Object.assign(new Error('synthetic graph failure before any database write'), { code: 'SYNTHETIC_GRAPH_FAILURE' });
  const { service } = createSyncHarness(dedicatedPool, checkpointDirectory, {
    graphError,
    pages: [{ posts: [metaPostDto()], nextContinuationUrl: null }],
  });
  const result = await service.run();

  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'SYNTHETIC_GRAPH_FAILURE');
  assert.equal(await getPostByFacebookId('synthetic_meta_post_1'), null);
  const log = await getSyncLog(result.syncLogId);
  assert.equal(log.status, 'failed');
  assert.equal(log.fetched_count, 0);
  assert.equal(log.failed_count, 0);
  await assertPoolCleanlyIdle(dedicatedPool);

  const lockCheck = new Client({ ...PG_CLIENT_BASE, application_name: 'phase-5-6-3-lock-check-after-error' });
  await lockCheck.connect();
  try {
    const key = advisoryLockKey(PAGE_A_EXTERNAL);
    const acquired = await lockCheck.query('SELECT pg_try_advisory_lock($1::bigint) AS acquired', [key]);
    assert.equal(acquired.rows[0].acquired, true);
    const released = await lockCheck.query('SELECT pg_advisory_unlock($1::bigint) AS released', [key]);
    assert.equal(released.rows[0].released, true);
  } finally {
    await lockCheck.end();
  }
});

test('11. resolves active synthetic Pages and rejects missing, inactive, invalid-ID, and invalid-record cases', async () => {
  const resolved = await resolveFacebookPage(PAGE_A_EXTERNAL, client);
  assert.deepEqual(resolved, { id: PAGE_A_ID, externalPageId: PAGE_A_EXTERNAL });

  await assert.rejects(
    resolveFacebookPage(PAGE_MISSING_EXTERNAL, client),
    (error) => error instanceof PageResolutionError && error.code === 'PAGE_NOT_FOUND'
  );
  await assert.rejects(
    resolveFacebookPage(PAGE_INACTIVE_EXTERNAL, client),
    (error) => error instanceof PageResolutionError && error.code === 'PAGE_INACTIVE'
  );
  await assert.rejects(
    resolveFacebookPage('not-a-numeric-page-id', client),
    (error) => error instanceof PageResolutionError && error.code === 'INVALID_EXTERNAL_PAGE_ID'
  );

  const invalidRecordClient = {
    async query() {
      return {
        rows: [{ id: 'not-a-uuid', external_page_id: PAGE_A_EXTERNAL, is_active: true }],
        rowCount: 1,
      };
    },
  };
  await assert.rejects(
    resolveFacebookPage(PAGE_A_EXTERNAL, invalidRecordClient),
    (error) => error instanceof PageResolutionError && error.code === 'INVALID_PAGE_RECORD'
  );
});
