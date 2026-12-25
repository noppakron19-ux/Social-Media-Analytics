import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { loadSyncConfig } from '../server/src/sync/syncConfig.ts';
import { mapMetaPosts } from '../server/src/sync/postMapper.ts';
import { PostRepository } from '../server/src/sync/postRepository.ts';
import { SyncLogRepository } from '../server/src/sync/syncLogRepository.ts';
import { CheckpointStore, CHECKPOINT_FILE_NAME, CHECKPOINT_FORMAT_VERSION } from '../server/src/sync/checkpointStore.ts';
import { SyncService } from '../server/src/sync/syncService.ts';
import { createMetaGraphClient } from '../server/src/meta/graphClient.ts';

const EXTERNAL_PAGE_ID = '472557406152242';
const PAGE_UUID = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';
const OTHER_PAGE_UUID = '4672fec7-83f3-41e4-ba6a-a59e02abe697';
const GRAPH_VERSION = 'v27.0';
const TOKEN = 'fixture-phase-5-3-7-token-not-a-credential';
const LOG_ID = '9272fec7-83f3-41e4-ba6a-a59e02abe697';
const FOREIGN_LOG_ID = '8272fec7-83f3-41e4-ba6a-a59e02abe697';
const OLD_TIMESTAMP = '2026-12-19T10:00:00.000Z';
const MAX_POSTGRES_INTEGER = 2_147_483_647;

function cloneMap(map) {
  return new Map([...map.entries()].map(([key, value]) => [key, structuredClone(value)]));
}

function nextUrl(options = {}) {
  const {
    after = 'cursor-2',
    tokenValue = TOKEN,
    host = 'graph.facebook.com',
    version = GRAPH_VERSION,
    pageId = EXTERNAL_PAGE_ID,
    pathname = `/${version}/${pageId}/published_posts`,
    extra = {},
  } = options;
  const url = new URL(`https://${host}${pathname}`);
  url.searchParams.set('after', after);
  url.searchParams.set('limit', '50');
  url.searchParams.set('fields', 'id');
  if (tokenValue !== null) url.searchParams.set('access_token', tokenValue);
  for (const [key, value] of Object.entries(extra)) url.searchParams.set(key, value);
  return url.toString();
}

function metaPost(id, overrides = {}) {
  return {
    id,
    message: `fixture message for ${id}`,
    created_time: '2026-12-18T10:15:30+07:00',
    permalink_url: `https://www.facebook.com/${EXTERNAL_PAGE_ID}/posts/${id}`,
    full_picture: 'https://scontent.example.test/image.jpg',
    shares: { count: 2 },
    likes: { summary: { total_count: 5 } },
    comments: { summary: { total_count: 1 } },
    attachments: { data: [{ media_type: 'photo', type: 'photo' }] },
    ...overrides,
  };
}

function metaResponse({ posts = [], next = null, status = 200, payload, headers = {} } = {}) {
  const body = payload ?? { data: posts, paging: next ? { next } : {} };
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

function validCheckpoint(overrides = {}) {
  return {
    formatVersion: CHECKPOINT_FORMAT_VERSION,
    pageId: EXTERNAL_PAGE_ID,
    graphApiVersion: GRAPH_VERSION,
    syncRunId: LOG_ID,
    pageOrdinal: 2,
    continuationUrl: nextUrl({ after: 'resume-cursor', tokenValue: null }),
    updatedAt: '2026-12-20T12:00:00.000Z',
    ...overrides,
  };
}

function seedPostFromDto(dto, overrides = {}) {
  const mapped = mapMetaPosts([dto], PAGE_UUID).posts[0];
  return {
    id: '11111111-1111-4111-8111-111111111111',
    ...mapped,
    synced_at: OLD_TIMESTAMP,
    updated_at: OLD_TIMESTAMP,
    ...overrides,
  };
}

function createDatabase(seed = {}) {
  const events = [];
  const options = {
    failLockAcquire: false,
    unlockMode: 'normal',
    failNextCounterUpdate: false,
    ...(seed.dbOptions ?? {}),
  };
  const state = {
    pages: new Map([
      [PAGE_UUID, { id: PAGE_UUID, external_page_id: EXTERNAL_PAGE_ID, is_active: true }],
      [OTHER_PAGE_UUID, { id: OTHER_PAGE_UUID, external_page_id: '999999999999999', is_active: true }],
      ...(seed.pages ?? []).map((page) => [page.id, structuredClone(page)]),
    ]),
    posts: new Map((seed.posts ?? []).map((post) => [post.facebook_post_id, structuredClone(post)])),
    syncLogs: new Map((seed.syncLogs ?? []).map((log) => [log.id, structuredClone(log)])),
    postAnalysis: new Map((seed.postAnalysis ?? []).map((row) => [row.id, structuredClone(row)])),
    categories: new Map((seed.categories ?? []).map((row) => [row.id, structuredClone(row)])),
  };

  const sessions = new Map();
  const idleSessions = [];
  const lockOwners = new Map();
  let sessionSequence = 0;
  let uuidSequence = 0;

  function nextUuid() {
    uuidSequence += 1;
    return `30000000-0000-4000-8000-${String(uuidSequence).padStart(12, '0')}`;
  }

  function snapshotState() {
    return {
      pages: cloneMap(state.pages),
      posts: cloneMap(state.posts),
      syncLogs: cloneMap(state.syncLogs),
      postAnalysis: cloneMap(state.postAnalysis),
      categories: cloneMap(state.categories),
    };
  }

  function restoreState(snapshot) {
    for (const key of ['pages', 'posts', 'syncLogs', 'postAnalysis', 'categories']) {
      state[key].clear();
      for (const [id, row] of snapshot[key]) state[key].set(id, row);
    }
  }

  function destroySession(session) {
    session.destroyed = true;
    for (const key of session.locks.keys()) {
      if (lockOwners.get(key) === session.id) lockOwners.delete(key);
    }
    session.locks.clear();
    session.txSnapshot = undefined;
  }

  function makeClient(session) {
    let released = false;
    return {
      id: session.id,
      async query(sql, values = []) {
        const statement = sql.trim();
        events.push({ type: 'sql', sessionId: session.id, sql: statement, values });

        if (
          /\b(post_analysis|categories|facebook_pages)\b/i.test(statement) ||
          /\b(DELETE|TRUNCATE|ALTER|DROP|CREATE)\b/i.test(statement)
        ) {
          events.push({ type: 'prohibited-sql', sessionId: session.id, sql: statement });
          throw new Error('Prohibited SQL detected by integration mock.');
        }
        if (/\bcreated_at\b/i.test(statement)) {
          throw new Error('posts.created_at is absent from the verified schema.');
        }

        if (statement === 'BEGIN') {
          events.push({ type: 'begin', sessionId: session.id });
          if (session.txSnapshot) throw new Error('Nested transaction detected.');
          session.txSnapshot = snapshotState();
          return { rows: [], rowCount: null };
        }
        if (statement === 'COMMIT') {
          events.push({ type: 'commit', sessionId: session.id });
          if (!session.txSnapshot) throw new Error('COMMIT without transaction.');
          session.txSnapshot = undefined;
          return { rows: [], rowCount: null };
        }
        if (statement === 'ROLLBACK') {
          events.push({ type: 'rollback', sessionId: session.id });
          if (session.txSnapshot) {
            restoreState(session.txSnapshot);
            session.txSnapshot = undefined;
          }
          return { rows: [], rowCount: null };
        }

        if (statement.startsWith('SELECT pg_try_advisory_lock')) {
          const key = String(values[0]);
          events.push({ type: 'lock-acquire', sessionId: session.id, key });
          if (options.failLockAcquire) throw new Error('simulated uncertain lock acquisition');
          const owner = lockOwners.get(key);
          if (owner && owner !== session.id) {
            return { rows: [{ acquired: false }], rowCount: 1 };
          }
          lockOwners.set(key, session.id);
          session.locks.set(key, (session.locks.get(key) ?? 0) + 1);
          return { rows: [{ acquired: true }], rowCount: 1 };
        }

        if (statement.startsWith('SELECT pg_advisory_unlock')) {
          const key = String(values[0]);
          events.push({ type: 'lock-unlock', sessionId: session.id, key });
          if (options.unlockMode === 'throw') throw new Error('simulated lock release failure');
          if (lockOwners.get(key) !== session.id || !session.locks.has(key)) {
            return { rows: [{ released: false }], rowCount: 1 };
          }
          if (options.unlockMode === 'false') return { rows: [{ released: false }], rowCount: 1 };
          const remaining = (session.locks.get(key) ?? 1) - 1;
          if (remaining <= 0) {
            session.locks.delete(key);
            lockOwners.delete(key);
          } else {
            session.locks.set(key, remaining);
          }
          return { rows: [{ released: true }], rowCount: 1 };
        }

        if (statement.startsWith('INSERT INTO public.posts')) {
          if (!/ON CONFLICT \(facebook_post_id\) DO NOTHING/.test(statement)) {
            throw new Error('Post INSERT must use facebook_post_id conflict handling.');
          }
          const inserted = [];
          for (let offset = 0; offset < values.length; offset += 11) {
            const [pageId, postId, message, createdTime, postType, permalink, media, likes, shares, comments, timestamp] =
              values.slice(offset, offset + 11);
            if (state.posts.has(postId)) continue;
            if (!state.pages.has(pageId)) throw new Error('Post page FK violation in mock.');
            if (postType !== null && (typeof postType !== 'string' || postType.length > 50)) {
              throw new Error('post_type exceeds schema bounds.');
            }
            for (const count of [likes, shares, comments]) {
              if (count !== null && (!Number.isInteger(count) || count < 0 || count > MAX_POSTGRES_INTEGER)) {
                throw new Error('Engagement count exceeds PostgreSQL integer bounds.');
              }
            }
            state.posts.set(postId, {
              id: nextUuid(),
              page_id: pageId,
              facebook_post_id: postId,
              message,
              created_time: createdTime,
              post_type: postType,
              permalink_url: permalink,
              media_url: media,
              like_count: likes,
              share_count: shares,
              comment_count: comments,
              synced_at: timestamp,
              updated_at: timestamp,
            });
            inserted.push({ facebook_post_id: postId });
          }
          return { rows: inserted, rowCount: inserted.length };
        }

        if (statement.startsWith('WITH incoming')) {
          if (!/IS DISTINCT FROM/.test(statement)) throw new Error('Post UPDATE must use IS DISTINCT FROM.');
          const updated = [];
          for (let offset = 0; offset < values.length; offset += 11) {
            const [pageId, postId, message, createdTime, postType, permalink, media, likes, shares, comments, timestamp] =
              values.slice(offset, offset + 11);
            const existing = state.posts.get(postId);
            if (!existing || existing.page_id !== pageId) continue;
            const effective = {
              message: message ?? existing.message,
              created_time: createdTime,
              post_type: postType ?? existing.post_type,
              permalink_url: permalink ?? existing.permalink_url,
              media_url: media ?? existing.media_url,
              like_count: likes ?? existing.like_count,
              share_count: shares ?? existing.share_count,
              comment_count: comments ?? existing.comment_count,
            };
            const changed = [
              'message',
              'created_time',
              'post_type',
              'permalink_url',
              'media_url',
              'like_count',
              'share_count',
              'comment_count',
            ].some((field) => existing[field] !== effective[field]);
            if (!changed) continue;
            Object.assign(existing, effective, { synced_at: timestamp, updated_at: timestamp });
            updated.push({ facebook_post_id: postId });
          }
          return { rows: updated, rowCount: updated.length };
        }

        if (statement.startsWith('SELECT facebook_post_id, page_id')) {
          const ids = values[0] ?? [];
          const rows = ids
            .filter((id) => state.posts.has(id))
            .map((id) => ({
              facebook_post_id: id,
              page_id: state.posts.get(id).page_id,
            }));
          return { rows, rowCount: rows.length };
        }

        if (statement.startsWith('INSERT INTO public.sync_logs')) {
          const pageId = values[0];
          if (!state.pages.has(pageId)) throw new Error('Sync log page FK violation in mock.');
          const row = {
            id: nextUuid(),
            page_id: pageId,
            status: 'running',
            fetched_count: 0,
            inserted_count: 0,
            updated_count: 0,
            failed_count: 0,
            error_message: null,
            started_at: '2026-12-21T00:00:00.000Z',
            completed_at: null,
          };
          state.syncLogs.set(row.id, row);
          return { rows: [structuredClone(row)], rowCount: 1 };
        }

        if (statement.startsWith('UPDATE public.sync_logs') && statement.includes('fetched_count = fetched_count +')) {
          if (options.failNextCounterUpdate) {
            options.failNextCounterUpdate = false;
            throw new Error('simulated counter update failure with private details');
          }
          const [logId, fetched, inserted, updated, failed, maximum] = values;
          const row = state.syncLogs.get(logId);
          if (!row || row.status !== 'running') return { rows: [], rowCount: 0 };
          const deltas = [fetched, inserted, updated, failed];
          const names = ['fetched_count', 'inserted_count', 'updated_count', 'failed_count'];
          if (
            deltas.some((delta) => !Number.isSafeInteger(delta) || delta < 0 || delta > MAX_POSTGRES_INTEGER) ||
            names.some((name, index) => row[name] > maximum - deltas[index])
          ) {
            return { rows: [], rowCount: 0 };
          }
          names.forEach((name, index) => {
            row[name] += deltas[index];
          });
          return { rows: [structuredClone(row)], rowCount: 1 };
        }

        if (statement.startsWith('UPDATE public.sync_logs') && statement.includes('SET error_message')) {
          const [logId, errorMessage] = values;
          const row = state.syncLogs.get(logId);
          if (!row || row.status !== 'running') return { rows: [], rowCount: 0 };
          row.error_message = errorMessage;
          return { rows: [structuredClone(row)], rowCount: 1 };
        }

        if (statement.startsWith('UPDATE public.sync_logs') && statement.includes('SET status = $2::varchar(30)')) {
          const [logId, status, errorMessage] = values;
          const row = state.syncLogs.get(logId);
          if (!row || row.status !== 'running') return { rows: [], rowCount: 0 };
          if (!['success', 'partial', 'failed'].includes(status)) return { rows: [], rowCount: 0 };
          if (status === 'success' && row.failed_count !== 0) return { rows: [], rowCount: 0 };
          row.status = status;
          if (errorMessage !== null && errorMessage !== undefined) row.error_message = errorMessage;
          row.completed_at = '2026-12-21T01:00:00.000Z';
          return { rows: [structuredClone(row)], rowCount: 1 };
        }

        if (statement.startsWith('SELECT id, page_id, status')) {
          const row = state.syncLogs.get(values[0]);
          return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
        }

        throw new Error(`Unexpected SQL in integration mock: ${statement.slice(0, 80)}`);
      },
      release(error) {
        if (released) throw new Error('Client released more than once.');
        released = true;
        session.released = true;
        if (error) {
          destroySession(session);
          events.push({ type: 'release', sessionId: session.id, discarded: true, error });
          return;
        }
        events.push({ type: 'release', sessionId: session.id, discarded: false });
        if (!session.destroyed) idleSessions.push(session);
      },
    };
  }

  function pollSession() {
    while (idleSessions.length > 0) {
      const session = idleSessions.pop();
      if (!session.destroyed && !session.txSnapshot) {
        session.released = false;
        return session;
      }
    }
    sessionSequence += 1;
    const session = {
      id: `session-${sessionSequence}`,
      destroyed: false,
      released: false,
      txSnapshot: undefined,
      locks: new Map(),
    };
    sessions.set(session.id, session);
    return session;
  }

  return {
    state,
    events,
    options,
    sessions,
    lockOwners,
    idleSessions,
    pool: {
      async connect() {
        return makeClient(pollSession());
      },
    },
  };
}

async function withConsoleCapture(callback) {
  const messages = [];
  const originals = {};
  for (const method of ['log', 'error', 'warn', 'info', 'debug']) {
    originals[method] = console[method];
    console[method] = (...args) => {
      messages.push(args.map((value) => String(value)).join(' '));
    };
  }
  try {
    const value = await callback(messages);
    return { value, messages };
  } finally {
    for (const method of Object.keys(originals)) console[method] = originals[method];
  }
}

async function makeHarness(t, harnessOptions = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'phase-5-3-7-'));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));
  const checkpointDirectory = path.join(root, 'private-checkpoint');
  const db = harnessOptions.db ?? createDatabase(harnessOptions.seed ?? {});
  const events = db.events;

  if (harnessOptions.seedCheckpoint !== undefined) {
    await fs.mkdir(checkpointDirectory, { recursive: true });
    const content = typeof harnessOptions.seedCheckpoint === 'string'
      ? harnessOptions.seedCheckpoint
      : `${JSON.stringify(harnessOptions.seedCheckpoint, null, 2)}\n`;
    await fs.writeFile(path.join(checkpointDirectory, CHECKPOINT_FILE_NAME), content, { mode: 0o600 });
  }

  const environment = {
    TRACKED_FACEBOOK_PAGE_ID: EXTERNAL_PAGE_ID,
    META_GRAPH_API_VERSION: GRAPH_VERSION,
    META_PAGE_ACCESS_TOKEN: TOKEN,
    META_SYNC_CHECKPOINT_PATH: checkpointDirectory,
    ...(harnessOptions.env ?? {}),
  };

  let nowSequence = 0;
  const now = harnessOptions.now ?? (() => {
    const timestamp = new Date(Date.UTC(2026, 11, 21, 10, 0, 0) + nowSequence * 60_000).toISOString();
    nowSequence += 1;
    return timestamp;
  });

  const fetchState = { calls: [] };
  const fetchImpl = async (url, init) => {
    const record = { url, init };
    fetchState.calls.push(record);
    events.push({ type: 'meta-fetch', url: String(url), init });
    if (harnessOptions.fetchImpl) return harnessOptions.fetchImpl(url, init, fetchState, db);
    const pages = harnessOptions.metaPages ?? [];
    const next = pages.shift();
    if (!next) throw new Error('Unexpected Meta fetch in integration test.');
    if (next instanceof Error) throw next;
    if (typeof next === 'function') return next(url, init, fetchState, db);
    return metaResponse(next);
  };

  const checkpointStores = [];
  function createCheckpointStore(config) {
    const realStore = new CheckpointStore(config);
    const wrapper = {
      async read() {
        events.push({ type: 'checkpoint-read' });
        return realStore.read();
      },
      async write(value) {
        events.push({ type: 'checkpoint-write-attempt', checkpoint: structuredClone(value) });
        if (harnessOptions.checkpointWriteFails) {
          throw Object.assign(new Error('simulated local checkpoint write failure'), { code: 'CHECKPOINT_WRITE_FAILED' });
        }
        await realStore.write(value);
        events.push({ type: 'checkpoint-write', checkpoint: structuredClone(value) });
        if (harnessOptions.onCheckpointWrite) await harnessOptions.onCheckpointWrite(value, config);
      },
      async delete(syncRunId) {
        events.push({ type: 'checkpoint-delete-attempt', runId: syncRunId });
        if (harnessOptions.checkpointDeleteFails) {
          throw Object.assign(new Error('simulated local checkpoint delete failure'), { code: 'CHECKPOINT_DELETE_FAILED' });
        }
        const deleted = await realStore.delete(syncRunId);
        events.push({ type: 'checkpoint-delete', runId: syncRunId, deleted });
        return deleted;
      },
    };
    checkpointStores.push(wrapper);
    return wrapper;
  }

  async function resolvePage(externalPageId) {
    events.push({ type: 'page-resolve', externalPageId });
    if (harnessOptions.pageError) {
      throw Object.assign(new Error('simulated Page resolution failure'), { code: harnessOptions.pageError });
    }
    if (!/^\d+$/.test(externalPageId)) {
      throw Object.assign(new Error('invalid external page id'), { code: 'INVALID_EXTERNAL_PAGE_ID' });
    }
    if (harnessOptions.pageMismatch) {
      return { id: PAGE_UUID, externalPageId: '999999999999999' };
    }
    const page = [...db.state.pages.values()].find((row) => row.external_page_id === externalPageId);
    if (!page) throw Object.assign(new Error('page missing'), { code: 'PAGE_NOT_FOUND' });
    if (!page.is_active) throw Object.assign(new Error('page inactive'), { code: 'PAGE_INACTIVE' });
    return { id: page.id, externalPageId: page.external_page_id };
  }

  const graphOptions = {
    fetchImpl,
    sleep: async () => {},
    random: () => 0,
    baseBackoffMs: 1,
    ...(harnessOptions.graphOptions ?? {}),
  };

  const postRepository = new PostRepository(db.pool, harnessOptions.postBatchSize ?? 100);
  const syncLogRepository = new SyncLogRepository(db.pool);
  const service = new SyncService({
    loadConfig: () => loadSyncConfig(environment),
    resolvePage,
    pool: db.pool,
    createGraphClient: (config) => createMetaGraphClient(config, graphOptions),
    mapPosts: mapMetaPosts,
    postRepository,
    syncLogRepository,
    createCheckpointStore,
    now,
  });

  let config;
  try {
    config = loadSyncConfig(environment);
  } catch {
    config = undefined;
  }

  return {
    root,
    checkpointDirectory,
    checkpointFile: path.join(checkpointDirectory, CHECKPOINT_FILE_NAME),
    environment,
    config,
    db,
    events,
    fetchState,
    checkpointStores,
    postRepository,
    syncLogRepository,
    service,
  };
}

function sqlEvents(h) {
  return h.events.filter((event) => event.type === 'sql');
}

function checkpointFiles(directory) {
  return fs.readdir(directory).catch((error) => {
    if (error.code === 'ENOENT') return [];
    throw error;
  });
}

function assertNoForbiddenSql(h) {
  const forbidden = sqlEvents(h).filter((event) =>
    /\b(post_analysis|categories|facebook_pages)\b/i.test(event.sql) ||
    /\b(DELETE|TRUNCATE|ALTER|DROP|CREATE)\b/i.test(event.sql));
  assert.deepEqual(forbidden, []);
}

function assertNoLeakedSecrets(h, result, extraSensitive = []) {
  const serializedResult = JSON.stringify(result);
  assert.equal(serializedResult.includes(TOKEN), false);
  assert.equal(serializedResult.includes('fixture message for'), false);
  for (const value of extraSensitive) assert.equal(serializedResult.includes(value), false);

  for (const log of h.db.state.syncLogs.values()) {
    assert.equal(String(log.error_message ?? '').includes(TOKEN), false);
    for (const value of extraSensitive) assert.equal(String(log.error_message ?? '').includes(value), false);
  }
  for (const event of h.events) {
    if (event.type !== 'checkpoint-write-attempt' && event.type !== 'checkpoint-delete') continue;
    const serialized = JSON.stringify(event);
    assert.equal(serialized.includes(TOKEN), false);
    assert.equal(serialized.includes('fixture message for'), false);
  }
  assert.equal(h.db.lockOwners.size, 0);
  assert.equal([...h.db.sessions.values()].some((session) => session.txSnapshot), false);
}

function lockEvents(h) {
  return h.events.filter((event) => event.type === 'lock-acquire' || event.type === 'lock-unlock');
}

function releaseEvents(h) {
  return h.events.filter((event) => event.type === 'release');
}

function transactionSegments(h) {
  return h.events.filter((event) => ['begin', 'commit', 'rollback'].includes(event.type));
}

test('end-to-end: config, Page, lock, log, mocked Meta pages, map/dedupe, transaction, checkpoint, finalize, unlock', async (t) => {
  const page1Next = nextUrl({ after: 'cursor-2' });
  const h = await makeHarness(t, {
    metaPages: [
      { posts: [metaPost('e2e-1'), metaPost('e2e-2')], next: page1Next },
      { posts: [metaPost('e2e-3')] },
    ],
    seed: {
      categories: [{ id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'untouched category' }],
      postAnalysis: [{ id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', post_id: 'unused', summary: 'untouched analysis' }],
    },
  });
  assert.ok(h.config);
  assert.equal(h.config.pageId, EXTERNAL_PAGE_ID);
  assert.equal(h.config.graphApiVersion, GRAPH_VERSION);
  assert.equal(h.config.pageSize, 50);
  assert.equal(h.config.maxPages, 5);

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'success');
  assert.equal(result.pagesFetched, 2);
  assert.equal(result.fetchedCount, 3);
  assert.equal(result.insertedCount, 3);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 0);
  assert.equal(result.errorCode, undefined);

  const logs = [...h.db.state.syncLogs.values()];
  assert.equal(logs.length, 1);
  const log = logs[0];
  assert.equal(result.syncLogId, log.id);
  assert.equal(log.status, 'success');
  assert.equal(log.page_id, PAGE_UUID);
  assert.equal(log.fetched_count, 3);
  assert.equal(log.inserted_count, 3);
  assert.equal(log.updated_count, 0);
  assert.equal(log.failed_count, 0);
  assert.equal(log.error_message, null);
  assert.ok(log.completed_at);

  assert.equal(h.db.state.posts.size, 3);
  for (const id of ['e2e-1', 'e2e-2', 'e2e-3']) {
    const row = h.db.state.posts.get(id);
    assert.equal(row.page_id, PAGE_UUID);
    assert.equal(row.post_type, 'photo');
    assert.equal(row.created_time, '2026-12-18T03:15:30.000Z');
    assert.equal(row.like_count, 5);
    assert.equal(row.share_count, 2);
    assert.equal(row.comment_count, 1);
    assert.equal(row.synced_at, row.updated_at);
    assert.equal(row.message, `fixture message for ${id}`);
  }

  assert.equal(h.fetchState.calls.length, 2);
  const firstUrl = new URL(String(h.fetchState.calls[0].url));
  const secondUrl = new URL(String(h.fetchState.calls[1].url));
  assert.equal(firstUrl.hostname, 'graph.facebook.com');
  assert.equal(firstUrl.pathname, `/${GRAPH_VERSION}/${EXTERNAL_PAGE_ID}/published_posts`);
  assert.equal(firstUrl.searchParams.has('access_token'), false);
  assert.equal(secondUrl.searchParams.has('access_token'), false);
  assert.equal(secondUrl.searchParams.get('after'), 'cursor-2');
  for (const call of h.fetchState.calls) {
    assert.equal(call.init.method, 'GET');
    assert.equal(call.init.headers.authorization, `Bearer ${TOKEN}`);
  }

  assert.equal(h.events.some((event) => event.type === 'page-resolve' && event.externalPageId === EXTERNAL_PAGE_ID), true);
  const locks = lockEvents(h);
  assert.equal(locks.length, 2);
  assert.equal(locks[0].type, 'lock-acquire');
  assert.equal(locks[1].type, 'lock-unlock');
  assert.equal(locks[0].sessionId, locks[1].sessionId);

  const segments = transactionSegments(h);
  assert.deepEqual(segments.map((event) => event.type), ['begin', 'commit', 'begin', 'commit']);
  for (let index = 0; index < segments.length; index += 2) {
    const begin = segments[index];
    const commit = segments[index + 1];
    assert.equal(begin.sessionId, commit.sessionId);
    const beginIndex = h.events.indexOf(begin);
    const commitIndex = h.events.indexOf(commit);
    const inside = h.events.slice(beginIndex + 1, commitIndex);
    const postWrites = inside.filter((event) => event.type === 'sql' && (
      event.sql.startsWith('INSERT INTO public.posts') ||
      event.sql.startsWith('WITH incoming') ||
      event.sql.startsWith('SELECT facebook_post_id, page_id')));
    const counterWrites = inside.filter((event) => event.type === 'sql' && event.sql.includes('fetched_count = fetched_count +'));
    assert.ok(postWrites.length > 0);
    assert.equal(counterWrites.length, 1);
    assert.equal(postWrites.every((event) => event.sessionId === begin.sessionId), true);
    assert.equal(counterWrites[0].sessionId, begin.sessionId);
    assert.equal(inside.some((event) => event.type === 'sql' && event.sessionId !== begin.sessionId), false);
  }

  const commitIndices = h.events
    .map((event, index) => (event.type === 'commit' ? index : -1))
    .filter((index) => index >= 0);
  const checkpointWriteIndices = h.events
    .map((event, index) => (event.type === 'checkpoint-write' ? index : -1))
    .filter((index) => index >= 0);
  const metaFetchIndices = h.events
    .map((event, index) => (event.type === 'meta-fetch' ? index : -1))
    .filter((index) => index >= 0);
  assert.equal(checkpointWriteIndices.length, 1);
  assert.ok(commitIndices[0] < checkpointWriteIndices[0]);
  assert.ok(checkpointWriteIndices[0] < metaFetchIndices[1]);

  const writtenCheckpoint = h.events.find((event) => event.type === 'checkpoint-write').checkpoint;
  assert.equal(writtenCheckpoint.syncRunId, log.id);
  assert.equal(writtenCheckpoint.pageOrdinal, 2);
  assert.equal(writtenCheckpoint.pageId, EXTERNAL_PAGE_ID);
  assert.equal(writtenCheckpoint.graphApiVersion, GRAPH_VERSION);
  const checkpointUrl = new URL(writtenCheckpoint.continuationUrl);
  assert.equal(checkpointUrl.searchParams.has('access_token'), false);
  assert.equal(JSON.stringify(writtenCheckpoint).includes(TOKEN), false);
  assert.equal(JSON.stringify(writtenCheckpoint).includes('fixture message'), false);

  const deletes = h.events.filter((event) => event.type === 'checkpoint-delete');
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].runId, log.id);
  assert.deepEqual(await checkpointFiles(h.checkpointDirectory), []);

  assert.deepEqual([...h.db.state.postAnalysis.values()], [
    { id: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', post_id: 'unused', summary: 'untouched analysis' },
  ]);
  assert.deepEqual([...h.db.state.categories.values()], [
    { id: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', name: 'untouched category' },
  ]);
  assert.equal(h.db.state.pages.get(PAGE_UUID).is_active, true);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);

  const postInsertSql = sqlEvents(h).find((event) => event.sql.startsWith('INSERT INTO public.posts')).sql;
  assert.match(postInsertSql, /page_id, facebook_post_id, message, created_time, post_type/);
  assert.match(postInsertSql, /permalink_url, media_url, like_count, share_count, comment_count, synced_at, updated_at/);
  assert.match(postInsertSql, /ON CONFLICT \(facebook_post_id\) DO NOTHING/);
  assert.equal(postInsertSql.includes('created_at'), false);
  const counterSql = sqlEvents(h).find((event) => event.sql.includes('fetched_count = fetched_count +')).sql;
  assert.match(counterSql, /status = 'running'/);
  assert.match(counterSql, /\$6::bigint - \$2::integer/);
  const completeSql = sqlEvents(h).find((event) => event.sql.includes('SET status = $2::varchar(30)')).sql;
  assert.match(completeSql, /completed_at = now\(\)/);
  assert.match(completeSql, /status = 'running'/);
  assert.equal(releaseEvents(h).some((event) => event.discarded), false);
});

test('deduplicates Meta posts, updates changed posts, preserves unchanged timestamps, and counts real outcomes', async (t) => {
  const unchangedDto = metaPost('existing-unchanged');
  const changedDto = metaPost('existing-changed', { message: 'new incoming message' });
  const h = await makeHarness(t, {
    seed: {
      posts: [
        seedPostFromDto(unchangedDto, { id: '11111111-1111-4111-8111-111111111111' }),
        seedPostFromDto(metaPost('existing-changed', { message: 'old message' }), {
          id: '22222222-2222-4222-8222-222222222222',
        }),
      ],
      postAnalysis: [
        { id: '33333333-3333-4333-8333-333333333333', post_id: '11111111-1111-4111-8111-111111111111', summary: 'keep' },
      ],
    },
    metaPages: [{
      posts: [
        metaPost('new-post', { message: 'first occurrence' }),
        metaPost('new-post', { message: 'latest occurrence' }),
        changedDto,
        unchangedDto,
        metaPost('invalid-post', { created_time: 'not-a-timestamp' }),
      ],
    }],
  });

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'partial');
  assert.equal(result.fetchedCount, 3);
  assert.equal(result.insertedCount, 1);
  assert.equal(result.updatedCount, 1);
  assert.equal(result.failedCount, 1);

  const log = [...h.db.state.syncLogs.values()][0];
  assert.equal(log.status, 'partial');
  assert.equal(log.fetched_count, 3);
  assert.equal(log.inserted_count, 1);
  assert.equal(log.updated_count, 1);
  assert.equal(log.failed_count, 1);
  assert.ok(log.completed_at);

  assert.equal(h.db.state.posts.size, 3);
  assert.equal(h.db.state.posts.get('new-post').message, 'latest occurrence');
  assert.equal(h.db.state.posts.get('existing-unchanged').id, '11111111-1111-4111-8111-111111111111');
  assert.equal(h.db.state.posts.get('existing-unchanged').synced_at, OLD_TIMESTAMP);
  assert.equal(h.db.state.posts.get('existing-unchanged').updated_at, OLD_TIMESTAMP);
  assert.equal(h.db.state.posts.get('existing-changed').id, '22222222-2222-4222-8222-222222222222');
  assert.equal(h.db.state.posts.get('existing-changed').message, 'new incoming message');
  assert.notEqual(h.db.state.posts.get('existing-changed').synced_at, OLD_TIMESTAMP);
  assert.equal(
    h.db.state.posts.get('existing-changed').synced_at,
    h.db.state.posts.get('existing-changed').updated_at
  );
  assert.deepEqual([...h.db.state.postAnalysis.values()][0], {
    id: '33333333-3333-4333-8333-333333333333',
    post_id: '11111111-1111-4111-8111-111111111111',
    summary: 'keep',
  });
  assert.equal(h.events.some((event) => event.type === 'checkpoint-write'), false);
  const postUpdateSql = sqlEvents(h).find((event) => event.sql.startsWith('WITH incoming')).sql;
  assert.match(postUpdateSql, /p\.page_id = i\.page_id/);
  assert.match(postUpdateSql, /IS DISTINCT FROM/);
  assert.match(postUpdateSql, /COALESCE\(i\.message, p\.message\)/);
  assert.match(postUpdateSql, /synced_at = i\.run_timestamp/);
  assert.equal(postUpdateSql.includes('created_at'), false);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('cross-Page Post reassignment is rejected and rolls back the page transaction', async (t) => {
  const foreignPost = seedPostFromDto(
    metaPost('shared-post-id', { message: 'foreign-owned message' }),
    {
      id: '44444444-4444-4444-8444-444444444444',
      page_id: OTHER_PAGE_UUID,
    }
  );
  const h = await makeHarness(t, {
    seed: {
      posts: [foreignPost],
      postAnalysis: [{ id: '55555555-5555-4555-8555-555555555555', post_id: foreignPost.id, summary: 'foreign analysis' }],
    },
    metaPages: [{ posts: [metaPost('shared-post-id', { message: 'incoming reassignment' })] }],
  });

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'PAGE_INTEGRITY_ERROR');
  assert.equal(result.insertedCount, 0);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 1);

  const log = [...h.db.state.syncLogs.values()][0];
  assert.equal(log.status, 'failed');
  assert.equal(log.error_message, 'PAGE_INTEGRITY_ERROR');
  assert.equal(log.fetched_count, 1);
  assert.equal(log.inserted_count, 0);
  assert.equal(log.updated_count, 0);
  assert.equal(log.failed_count, 1);

  const preserved = h.db.state.posts.get('shared-post-id');
  assert.equal(h.db.state.posts.size, 1);
  assert.equal(preserved.id, '44444444-4444-4444-8444-444444444444');
  assert.equal(preserved.page_id, OTHER_PAGE_UUID);
  assert.equal(preserved.message, 'foreign-owned message');
  assert.equal(preserved.synced_at, OLD_TIMESTAMP);
  assert.equal(preserved.updated_at, OLD_TIMESTAMP);
  assert.equal([...h.db.state.postAnalysis.values()][0].summary, 'foreign analysis');
  assert.equal(h.events.some((event) => event.type === 'rollback'), true);
  assert.equal(h.events.some((event) => event.type === 'commit'), false);
  assert.equal(h.events.some((event) => event.type === 'checkpoint-write-attempt'), false);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('a failed counter update rolls back committed Post writes and keeps counters acyclic to real outcomes', async (t) => {
  const h = await makeHarness(t, {
    metaPages: [{ posts: [metaPost('rolled-back-post')] }],
  });
  h.db.options.failNextCounterUpdate = true;

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'SYNC_OPERATION_FAILED');
  assert.equal(result.fetchedCount, 1);
  assert.equal(result.insertedCount, 0);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 1);

  const log = [...h.db.state.syncLogs.values()][0];
  assert.equal(log.status, 'failed');
  assert.equal(log.error_message, 'SYNC_OPERATION_FAILED');
  assert.equal(log.fetched_count, 1);
  assert.equal(log.inserted_count, 0);
  assert.equal(log.updated_count, 0);
  assert.equal(log.failed_count, 1);
  assert.equal(h.db.state.posts.has('rolled-back-post'), false);

  const segments = transactionSegments(h);
  assert.deepEqual(segments.map((event) => event.type), ['begin', 'rollback']);
  const rollbackIndex = h.events.indexOf(segments[1]);
  const failedCounterUpdates = h.events.filter((event) =>
    event.type === 'sql' &&
    event.sql.includes('fetched_count = fetched_count +') &&
    event.sessionId !== segments[0].sessionId);
  assert.equal(failedCounterUpdates.length, 1);
  assert.ok(h.events.indexOf(failedCounterUpdates[0]) > rollbackIndex);
  assert.equal(h.events.some((event) => event.type === 'commit'), false);
  assert.equal(h.events.some((event) => event.type === 'checkpoint-write-attempt'), false);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result, ['simulated counter update failure with private details']);
});

test('corrupt or mismatched checkpoint stops safely before Meta and quarantines the file', async (t) => {
  await t.test('invalid JSON checkpoint', async (subtest) => {
    const h = await makeHarness(subtest, {
      seedCheckpoint: '{not-valid-json',
      metaPages: [{ posts: [metaPost('never-fetched')] }],
    });
    const { value: result, messages } = await withConsoleCapture(() => h.service.run());
    assert.deepEqual(messages, []);
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'CHECKPOINT_CORRUPTED_QUARANTINED');
    assert.equal(result.pagesFetched, 0);
    assert.equal(h.fetchState.calls.length, 0);
    assert.equal(h.db.state.posts.size, 0);
    const log = [...h.db.state.syncLogs.values()][0];
    assert.equal(log.status, 'failed');
    assert.equal(log.error_message, 'CHECKPOINT_CORRUPTED_QUARANTINED');
    const files = await checkpointFiles(h.checkpointDirectory);
    assert.equal(files.includes(CHECKPOINT_FILE_NAME), false);
    assert.equal(files.some((name) => name.includes('.corrupt.')), true);
    assertNoForbiddenSql(h);
    assertNoLeakedSecrets(h, result);
  });

  await t.test('checkpoint for another Page', async (subtest) => {
    const h = await makeHarness(subtest, {
      seedCheckpoint: validCheckpoint({ pageId: '999999999999999' }),
      metaPages: [{ posts: [metaPost('never-fetched')] }],
    });
    const result = await h.service.run();
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'CHECKPOINT_CORRUPTED_QUARANTINED');
    assert.equal(h.fetchState.calls.length, 0);
    assert.equal(h.db.state.posts.size, 0);
    const files = await checkpointFiles(h.checkpointDirectory);
    assert.equal(files.includes(CHECKPOINT_FILE_NAME), false);
    assert.equal(files.some((name) => name.includes('.corrupt.')), true);
  });

  await t.test('checkpoint for another Graph API version', async (subtest) => {
    const h = await makeHarness(subtest, {
      seedCheckpoint: validCheckpoint({ graphApiVersion: 'v26.0' }),
      metaPages: [{ posts: [metaPost('never-fetched')] }],
    });
    const result = await h.service.run();
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'CHECKPOINT_CORRUPTED_QUARANTINED');
    assert.equal(h.fetchState.calls.length, 0);
  });
});

test('resumes a matching running Sync Log checkpoint and deletes only that checkpoint on success', async (t) => {
  const saved = validCheckpoint({
    syncRunId: LOG_ID,
    pageOrdinal: 3,
    continuationUrl: nextUrl({ after: 'resume-cursor', tokenValue: null }),
  });
  const h = await makeHarness(t, {
    seedCheckpoint: saved,
    seed: {
      syncLogs: [{
        id: LOG_ID,
        page_id: PAGE_UUID,
        status: 'running',
        fetched_count: 2,
        inserted_count: 2,
        updated_count: 0,
        failed_count: 0,
        error_message: null,
        started_at: '2026-12-21T00:00:00.000Z',
        completed_at: null,
      }],
    },
    metaPages: [{ posts: [metaPost('resumed-post')] }],
  });

  const result = await h.service.run();
  assert.equal(result.status, 'success');
  assert.equal(result.syncLogId, LOG_ID);
  assert.equal(result.pagesFetched, 1);
  assert.equal(result.fetchedCount, 3);
  assert.equal(result.insertedCount, 3);
  assert.equal(h.db.state.syncLogs.size, 1);
  const log = h.db.state.syncLogs.get(LOG_ID);
  assert.equal(log.status, 'success');
  assert.equal(log.fetched_count, 3);
  assert.equal(log.inserted_count, 3);
  assert.equal(h.fetchState.calls.length, 1);
  assert.equal(new URL(String(h.fetchState.calls[0].url)).searchParams.get('after'), 'resume-cursor');
  assert.equal(new URL(String(h.fetchState.calls[0].url)).searchParams.has('access_token'), false);
  const deletes = h.events.filter((event) => event.type === 'checkpoint-delete');
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].runId, LOG_ID);
  assert.deepEqual(await checkpointFiles(h.checkpointDirectory), []);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('a partial checkpoint is transferred to a new running log before its continuation is requested', async (t) => {
  const saved = validCheckpoint({
    syncRunId: FOREIGN_LOG_ID,
    pageOrdinal: 2,
    continuationUrl: nextUrl({ after: 'foreign-cursor', tokenValue: null }),
  });
  const h = await makeHarness(t, {
    seedCheckpoint: saved,
    seed: {
      syncLogs: [{
        id: FOREIGN_LOG_ID,
        page_id: PAGE_UUID,
        status: 'partial',
        fetched_count: 1,
        inserted_count: 1,
        updated_count: 0,
        failed_count: 0,
        error_message: null,
        started_at: '2026-12-21T00:00:00.000Z',
        completed_at: '2026-12-21T01:00:00.000Z',
      }],
    },
    metaPages: [{ posts: [metaPost('new-run-post')] }],
  });

  const result = await h.service.run();
  assert.equal(result.status, 'success');
  const newLog = [...h.db.state.syncLogs.values()].find((log) => log.id !== FOREIGN_LOG_ID);
  assert.ok(newLog, 'a new Sync Log should be created for the new run');
  assert.equal(result.syncLogId, newLog.id);
  assert.equal(new URL(String(h.fetchState.calls[0].url)).searchParams.get('after'), 'foreign-cursor');
  const transferIndex = h.events.findIndex((event) =>
    event.type === 'checkpoint-write' && event.checkpoint.syncRunId === newLog.id);
  const metaIndex = h.events.findIndex((event) => event.type === 'meta-fetch');
  assert.ok(transferIndex >= 0 && transferIndex < metaIndex, 'checkpoint ownership must transfer before Meta is called');
  const transferred = h.events[transferIndex].checkpoint;
  assert.equal(transferred.pageOrdinal, saved.pageOrdinal);
  assert.equal(transferred.continuationUrl, saved.continuationUrl);
  assert.equal(transferred.pageId, saved.pageId);
  assert.equal(transferred.graphApiVersion, saved.graphApiVersion);
  const lockAcquireIndex = h.events.findIndex((event) => event.type === 'lock-acquire');
  const lockUnlockIndex = h.events.findIndex((event) => event.type === 'lock-unlock');
  assert.ok(lockAcquireIndex < transferIndex && transferIndex < lockUnlockIndex, 'the advisory lock must cover checkpoint transfer');
  const deletes = h.events.filter((event) => event.type === 'checkpoint-delete');
  assert.equal(deletes.length, 1);
  assert.equal(deletes[0].runId, newLog.id, 'only the new owner may delete the transferred checkpoint');
  assert.deepEqual(await checkpointFiles(h.checkpointDirectory), []);
});

test('partial checkpoint ownership transfer failure stops before Meta and preserves the old checkpoint', async (t) => {
  const saved = validCheckpoint({
    syncRunId: FOREIGN_LOG_ID,
    pageOrdinal: 3,
    continuationUrl: nextUrl({ after: 'transfer-failure-cursor', tokenValue: null }),
  });
  const h = await makeHarness(t, {
    seedCheckpoint: saved,
    checkpointWriteFails: true,
    seed: { syncLogs: [{
      id: FOREIGN_LOG_ID,
      page_id: PAGE_UUID,
      status: 'partial',
      fetched_count: 1,
      inserted_count: 1,
      updated_count: 0,
      failed_count: 0,
      error_message: null,
      started_at: '2026-12-21T00:00:00.000Z',
      completed_at: '2026-12-21T01:00:00.000Z',
    }] },
  });

  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'CHECKPOINT_WRITE_FAILED');
  assert.equal(h.fetchState.calls.length, 0, 'Meta must not be called before checkpoint transfer succeeds');
  const writeAttempt = h.events.find((event) => event.type === 'checkpoint-write-attempt');
  assert.ok(writeAttempt);
  assert.notEqual(writeAttempt.checkpoint.syncRunId, FOREIGN_LOG_ID);
  assert.deepEqual(h.events.filter((event) => event.type === 'checkpoint-delete'), []);
  const preserved = JSON.parse(await fs.readFile(h.checkpointFile, 'utf8'));
  assert.equal(preserved.syncRunId, FOREIGN_LOG_ID);
  assert.equal(preserved.continuationUrl, saved.continuationUrl);
  assertNoLeakedSecrets(h, result);
});

test('an adopted owner can continue from its checkpoint and delete only its own checkpoint after completion', async (t) => {
  const saved = validCheckpoint({
    syncRunId: FOREIGN_LOG_ID,
    pageOrdinal: 4,
    continuationUrl: nextUrl({ after: 'adopt-start', tokenValue: null }),
  });
  const h = await makeHarness(t, {
    seedCheckpoint: saved,
    env: { META_SYNC_MAX_PAGES: '1' },
    seed: { syncLogs: [{
      id: FOREIGN_LOG_ID,
      page_id: PAGE_UUID,
      status: 'partial',
      fetched_count: 1,
      inserted_count: 1,
      updated_count: 0,
      failed_count: 0,
      error_message: null,
      started_at: '2026-12-21T00:00:00.000Z',
      completed_at: '2026-12-21T01:00:00.000Z',
    }] },
    metaPages: [
      { posts: [metaPost('adopted-page-one')], next: nextUrl({ after: 'adopt-next', tokenValue: null }) },
      { posts: [metaPost('adopted-page-two')] },
    ],
  });

  const first = await h.service.run();
  assert.equal(first.status, 'partial');
  const firstOwnerId = first.syncLogId;
  assert.notEqual(firstOwnerId, FOREIGN_LOG_ID);
  const afterFirst = JSON.parse(await fs.readFile(h.checkpointFile, 'utf8'));
  assert.equal(afterFirst.syncRunId, firstOwnerId);
  assert.equal(afterFirst.pageOrdinal, 5);
  assert.equal(new URL(afterFirst.continuationUrl).searchParams.get('after'), 'adopt-next');

  const second = await h.service.run();
  assert.equal(second.status, 'success');
  const secondOwnerId = second.syncLogId;
  assert.notEqual(secondOwnerId, firstOwnerId);
  assert.equal(new URL(String(h.fetchState.calls[1].url)).searchParams.get('after'), 'adopt-next');
  const deleteEvent = h.events.filter((event) => event.type === 'checkpoint-delete').at(-1);
  assert.equal(deleteEvent.runId, secondOwnerId);
  assert.deepEqual(await checkpointFiles(h.checkpointDirectory), []);
  assertNoLeakedSecrets(h, first);
  assertNoLeakedSecrets(h, second);
});

test('success or failed owner status cannot transfer a checkpoint or trigger Meta', async (t) => {
  for (const scenario of [
    { name: 'success owner', status: 'success', pageId: PAGE_UUID },
    { name: 'failed owner', status: 'failed', pageId: PAGE_UUID },
    { name: 'partial owner for another Page', status: 'partial', pageId: OTHER_PAGE_UUID },
  ]) {
    await t.test(scenario.name, async (subtest) => {
      const saved = validCheckpoint({ syncRunId: FOREIGN_LOG_ID });
      const h = await makeHarness(subtest, {
        seedCheckpoint: saved,
        seed: { syncLogs: [{
          id: FOREIGN_LOG_ID,
          page_id: scenario.pageId,
          status: scenario.status,
          fetched_count: 1,
          inserted_count: 1,
          updated_count: 0,
          failed_count: 0,
          error_message: null,
          started_at: '2026-12-21T00:00:00.000Z',
          completed_at: '2026-12-21T01:00:00.000Z',
        }] },
      });
      const result = await h.service.run();
      assert.equal(result.status, 'failed');
      assert.equal(h.fetchState.calls.length, 0);
      assert.equal(h.events.some((event) => event.type === 'checkpoint-write-attempt'), false);
      assert.equal(h.events.some((event) => event.type === 'checkpoint-delete'), false);
      assert.equal(JSON.parse(await fs.readFile(h.checkpointFile, 'utf8')).syncRunId, FOREIGN_LOG_ID);
    });
  }
});

test('maximum page limit leaves a sanitized checkpoint and stops before fetching the next page', async (t) => {
  const pageNext = nextUrl({ after: 'cursor-2' });
  const h = await makeHarness(t, {
    env: { META_SYNC_MAX_PAGES: '1' },
    metaPages: [{ posts: [metaPost('checkpoint-page-one', { message: 'private post body marker' })], next: pageNext }],
  });

  const result = await h.service.run();
  assert.equal(result.status, 'partial');
  assert.equal(result.pagesFetched, 1);
  assert.equal(result.fetchedCount, 1);
  assert.equal(result.insertedCount, 1);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 0);
  assert.equal(h.fetchState.calls.length, 1);
  const log = [...h.db.state.syncLogs.values()][0];
  assert.equal(log.status, 'partial');
  assert.equal(log.fetched_count, 1);
  assert.equal(log.inserted_count, 1);

  const raw = await fs.readFile(h.checkpointFile, 'utf8');
  assert.equal(raw.includes(TOKEN), false);
  assert.equal(raw.includes('access_token'), false);
  assert.equal(raw.includes('private post body marker'), false);
  const parsed = JSON.parse(raw);
  assert.deepEqual(Object.keys(parsed).sort(), [
    'continuationUrl',
    'formatVersion',
    'graphApiVersion',
    'pageId',
    'pageOrdinal',
    'syncRunId',
    'updatedAt',
  ]);
  assert.equal(parsed.formatVersion, CHECKPOINT_FORMAT_VERSION);
  assert.equal(parsed.pageId, EXTERNAL_PAGE_ID);
  assert.equal(parsed.graphApiVersion, GRAPH_VERSION);
  assert.equal(parsed.syncRunId, log.id);
  assert.equal(parsed.pageOrdinal, 2);
  assert.equal(Number.isFinite(Date.parse(parsed.updatedAt)), true);
  const continuation = new URL(parsed.continuationUrl);
  assert.equal(continuation.protocol, 'https:');
  assert.equal(continuation.hostname, 'graph.facebook.com');
  assert.equal(continuation.pathname, `/${GRAPH_VERSION}/${EXTERNAL_PAGE_ID}/published_posts`);
  assert.equal(continuation.searchParams.get('after'), 'cursor-2');
  assert.equal(continuation.searchParams.has('access_token'), false);

  const commitIndex = h.events.findIndex((event) => event.type === 'commit');
  const checkpointIndex = h.events.findIndex((event) => event.type === 'checkpoint-write');
  assert.ok(commitIndex >= 0 && commitIndex < checkpointIndex);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('checkpoint write failure after commit keeps committed work and finalizes partial', async (t) => {
  const h = await makeHarness(t, {
    checkpointWriteFails: true,
    metaPages: [{ posts: [metaPost('committed-before-checkpoint-failure')], next: nextUrl({ after: 'next-page' }) }],
  });

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'partial');
  assert.equal(result.errorCode, 'CHECKPOINT_WRITE_FAILED');
  assert.equal(result.insertedCount, 1);
  assert.equal(result.fetchedCount, 1);
  assert.equal(h.db.state.posts.has('committed-before-checkpoint-failure'), true);
  const log = [...h.db.state.syncLogs.values()][0];
  assert.equal(log.status, 'partial');
  assert.equal(log.fetched_count, 1);
  assert.equal(log.inserted_count, 1);
  assert.equal(log.error_message, 'CHECKPOINT_WRITE_FAILED');
  const commitIndex = h.events.findIndex((event) => event.type === 'commit');
  const writeAttemptIndex = h.events.findIndex((event) => event.type === 'checkpoint-write-attempt');
  assert.ok(commitIndex >= 0 && commitIndex < writeAttemptIndex);
  assert.equal(h.events.some((event) => event.type === 'checkpoint-write'), false);
  assert.deepEqual(await checkpointFiles(h.checkpointDirectory), []);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('checkpoint cleanup failure keeps the checkpoint and finalizes partial', async (t) => {
  const saved = validCheckpoint({
    syncRunId: LOG_ID,
    pageOrdinal: 2,
    continuationUrl: nextUrl({ after: 'cleanup-cursor', tokenValue: null }),
  });
  const h = await makeHarness(t, {
    seedCheckpoint: saved,
    checkpointDeleteFails: true,
    seed: {
      syncLogs: [{
        id: LOG_ID,
        page_id: PAGE_UUID,
        status: 'running',
        fetched_count: 0,
        inserted_count: 0,
        updated_count: 0,
        failed_count: 0,
        error_message: null,
        started_at: '2026-12-21T00:00:00.000Z',
        completed_at: null,
      }],
    },
    metaPages: [{ posts: [metaPost('cleanup-failure-post')] }],
  });

  const result = await h.service.run();
  assert.equal(result.status, 'partial');
  assert.equal(result.errorCode, 'CHECKPOINT_DELETE_FAILED');
  assert.equal(result.insertedCount, 1);
  const log = h.db.state.syncLogs.get(LOG_ID);
  assert.equal(log.status, 'partial');
  assert.equal(log.inserted_count, 1);
  assert.equal(log.error_message, 'CHECKPOINT_DELETE_FAILED');
  const savedAfter = JSON.parse(await fs.readFile(h.checkpointFile, 'utf8'));
  assert.equal(savedAfter.syncRunId, LOG_ID);
  assert.equal(h.events.some((event) => event.type === 'checkpoint-delete'), false);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('known limitation: replay after DB commit before checkpoint replacement is idempotent for Posts and does not repeat inserted/updated counters', async (t) => {
  const dto = metaPost('replayed-post', { message: 'committed before interruption' });
  const committedPost = seedPostFromDto(dto, { id: '66666666-6666-4666-8666-666666666666' });
  const saved = validCheckpoint({
    syncRunId: LOG_ID,
    pageOrdinal: 2,
    continuationUrl: nextUrl({ after: 'replay-cursor', tokenValue: null }),
  });
  const h = await makeHarness(t, {
    seedCheckpoint: saved,
    seed: {
      posts: [committedPost],
      syncLogs: [{
        id: LOG_ID,
        page_id: PAGE_UUID,
        status: 'running',
        fetched_count: 1,
        inserted_count: 1,
        updated_count: 0,
        failed_count: 0,
        error_message: null,
        started_at: '2026-12-21T00:00:00.000Z',
        completed_at: null,
      }],
    },
    metaPages: [{ posts: [dto] }],
  });

  const result = await h.service.run();
  assert.equal(result.status, 'success');
  assert.equal(result.syncLogId, LOG_ID);
  assert.equal(result.pagesFetched, 1);
  assert.equal(result.fetchedCount, 2);
  assert.equal(result.insertedCount, 1);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 0);

  const log = h.db.state.syncLogs.get(LOG_ID);
  assert.equal(log.status, 'success');
  assert.equal(log.fetched_count, 2, 'fetched_count may repeat for the replayed page');
  assert.equal(log.inserted_count, 1, 'replay must not increment inserted_count again');
  assert.equal(log.updated_count, 0, 'replay must not increment updated_count again');
  assert.equal(log.failed_count, 0);
  assert.equal(h.db.state.posts.size, 1);
  const post = h.db.state.posts.get('replayed-post');
  assert.equal(post.id, '66666666-6666-4666-8666-666666666666');
  assert.equal(post.synced_at, OLD_TIMESTAMP);
  assert.equal(post.updated_at, OLD_TIMESTAMP);
  assert.equal(post.message, 'committed before interruption');
  assert.equal(h.db.state.syncLogs.size, 1, 'resumed run must reuse the running log');
  assert.equal(h.events.some((event) => event.type === 'checkpoint-delete'), true);
  assert.equal(h.events.find((event) => event.type === 'checkpoint-delete').runId, LOG_ID);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('advisory lock blocks a concurrent run for the same Page and is released for later runs', async (t) => {
  let releaseFirstFetch;
  let signalFirstFetchStarted;
  const firstFetchStarted = new Promise((resolve) => {
    signalFirstFetchStarted = resolve;
  });
  const firstFetchGate = new Promise((resolve) => {
    releaseFirstFetch = resolve;
  });

  const h = await makeHarness(t, {
    fetchImpl: async (url, init, fetchState) => {
      const callNumber = fetchState.calls.length;
      if (callNumber === 1) {
        signalFirstFetchStarted();
        await firstFetchGate;
        return metaResponse({ posts: [metaPost('concurrent-first')] });
      }
      return metaResponse({ posts: [metaPost(`concurrent-${callNumber}`)] });
    },
  });

  const firstRun = h.service.run();
  await firstFetchStarted;
  let secondResult;
  try {
    secondResult = await h.service.run();
    assert.equal(secondResult.status, 'already_running');
    assert.equal(secondResult.pagesFetched, 0);
    assert.equal(secondResult.syncLogId, undefined);
    assert.equal(h.fetchState.calls.length, 1);
    assert.equal(h.db.state.syncLogs.size, 1);
  } finally {
    releaseFirstFetch();
  }

  const firstResult = await firstRun;
  assert.equal(firstResult.status, 'success');
  assert.equal(firstResult.insertedCount, 1);
  assert.equal(h.db.lockOwners.size, 0);
  assert.equal(h.db.state.posts.has('concurrent-first'), true);

  const thirdResult = await h.service.run();
  assert.equal(thirdResult.status, 'success');
  assert.equal(thirdResult.insertedCount, 1);
  assert.equal(h.db.state.posts.has('concurrent-2'), true);
  assert.equal(h.fetchState.calls.length, 2);
  assert.equal(h.db.state.syncLogs.size, 2);

  const acquireEvents = h.events.filter((event) => event.type === 'lock-acquire');
  const unlockEvents = h.events.filter((event) => event.type === 'lock-unlock');
  assert.equal(acquireEvents.length, 3);
  assert.equal(unlockEvents.length, 2);
  assert.equal(unlockEvents.some((event) => event.sessionId === acquireEvents[1].sessionId), false);
  for (const unlock of unlockEvents) {
    assert.equal(acquireEvents.some((event) => event.type === 'lock-acquire' && event.sessionId === unlock.sessionId), true);
  }
  assert.equal(h.db.lockOwners.size, 0);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, firstResult);
});

test('uncertain advisory lock acquisition or release destroys the reserved session', async (t) => {
  await t.test('unlock throws', async (subtest) => {
    const h = await makeHarness(subtest, {
      seed: { dbOptions: { unlockMode: 'throw' } },
      metaPages: [{ posts: [metaPost('unlock-throw')] }],
    });
    const result = await h.service.run();
    assert.equal(result.status, 'success');
    const lockSessionId = h.events.find((event) => event.type === 'lock-acquire').sessionId;
    const lockRelease = releaseEvents(h).find((event) => event.sessionId === lockSessionId);
    assert.equal(lockRelease.discarded, true);
    assert.ok(lockRelease.error instanceof Error);
    assert.equal(h.db.sessions.get(lockSessionId).destroyed, true);
    assert.equal(h.db.idleSessions.includes(h.db.sessions.get(lockSessionId)), false);
    assert.equal(h.db.lockOwners.size, 0);
    assertNoLeakedSecrets(h, result);
  });

  await t.test('unlock returns false', async (subtest) => {
    const h = await makeHarness(subtest, {
      seed: { dbOptions: { unlockMode: 'false' } },
      metaPages: [{ posts: [metaPost('unlock-false')] }],
    });
    const result = await h.service.run();
    assert.equal(result.status, 'success');
    const lockSessionId = h.events.find((event) => event.type === 'lock-acquire').sessionId;
    const lockRelease = releaseEvents(h).find((event) => event.sessionId === lockSessionId);
    assert.equal(lockRelease.discarded, true);
    assert.equal(h.db.sessions.get(lockSessionId).destroyed, true);
    assert.equal(h.db.lockOwners.size, 0);
  });

  await t.test('lock acquisition result is uncertain', async (subtest) => {
    const h = await makeHarness(subtest, {
      seed: { dbOptions: { failLockAcquire: true } },
      metaPages: [{ posts: [metaPost('never-fetched-after-lock-error')] }],
    });
    const result = await h.service.run();
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'SYNC_OPERATION_FAILED');
    assert.equal(h.fetchState.calls.length, 0);
    assert.equal(h.db.state.syncLogs.size, 0);
    assert.equal(h.events.some((event) => event.type === 'lock-unlock'), false);
    const lockSessionId = h.events.find((event) => event.type === 'lock-acquire').sessionId;
    const lockRelease = releaseEvents(h).find((event) => event.sessionId === lockSessionId);
    assert.equal(lockRelease.discarded, true);
    assert.equal(h.db.sessions.get(lockSessionId).destroyed, true);
    assert.equal(h.db.lockOwners.size, 0);
  });
});

test('configuration and Page failures stop before advisory lock, Sync Log, or Meta access', async (t) => {
  await t.test('config failure', async (subtest) => {
    const h = await makeHarness(subtest, {
      env: { META_PAGE_ACCESS_TOKEN: '' },
      metaPages: [{ posts: [metaPost('never')] }],
    });
    const { value: result, messages } = await withConsoleCapture(() => h.service.run());
    assert.deepEqual(messages, []);
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'SYNC_OPERATION_FAILED');
    assert.equal(h.events.some((event) => event.type === 'lock-acquire'), false);
    assert.equal(h.db.state.syncLogs.size, 0);
    assert.equal(h.fetchState.calls.length, 0);
  });

  await t.test('inactive Page', async (subtest) => {
    const h = await makeHarness(subtest, {
      pageError: 'PAGE_INACTIVE',
      metaPages: [{ posts: [metaPost('never')] }],
    });
    const result = await h.service.run();
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'PAGE_INACTIVE');
    assert.equal(h.events.some((event) => event.type === 'lock-acquire'), false);
    assert.equal(h.db.state.syncLogs.size, 0);
    assert.equal(h.fetchState.calls.length, 0);
  });

  await t.test('resolved external Page ID mismatch', async (subtest) => {
    const h = await makeHarness(subtest, {
      pageMismatch: true,
      metaPages: [{ posts: [metaPost('never')] }],
    });
    const result = await h.service.run();
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'PAGE_RESOLUTION_MISMATCH');
    assert.equal(h.events.some((event) => event.type === 'lock-acquire'), false);
    assert.equal(h.db.state.syncLogs.size, 0);
    assert.equal(h.fetchState.calls.length, 0);
  });
});

test('initial Meta failure finalizes failed with sanitized error and no token or response body leakage', async (t) => {
  const rawMarker = 'raw-meta-response-body-marker';
  const h = await makeHarness(t, {
    fetchImpl: async () => metaResponse({
      status: 400,
      payload: {
        error: {
          code: 190,
          type: 'OAuthException',
          message: `Invalid token ${TOKEN}; ${rawMarker}`,
        },
      },
      headers: { 'x-fb-trace-id': `trace-${TOKEN}` },
    }),
    metaPages: [],
  });

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'META_API_ERROR_190');
  assert.equal(result.pagesFetched, 0);
  assert.equal(result.insertedCount, 0);
  assert.equal(result.failedCount, 0);
  assert.equal(h.db.state.posts.size, 0);
  assert.equal(h.fetchState.calls.length, 1);
  const log = [...h.db.state.syncLogs.values()][0];
  assert.equal(log.status, 'failed');
  assert.equal(log.error_message, 'META_API_ERROR_190');
  assert.equal(log.fetched_count, 0);
  assert.equal(log.inserted_count, 0);
  assert.equal(log.updated_count, 0);
  assert.equal(log.failed_count, 0);
  assert.equal(log.error_message.includes(rawMarker), false);
  assert.equal(log.error_message.includes(TOKEN), false);
  assert.equal(h.events.some((event) => event.type === 'checkpoint-write-attempt'), false);
  assert.deepEqual(await checkpointFiles(h.checkpointDirectory), []);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result, [rawMarker]);
});

test('Meta failure after a committed page finalizes partial and preserves checkpoint for recovery', async (t) => {
  let call = 0;
  const h = await makeHarness(t, {
    fetchImpl: async () => {
      call += 1;
      if (call === 1) {
        return metaResponse({ posts: [metaPost('first-page-committed')], next: nextUrl({ after: 'second-page' }) });
      }
      return metaResponse({
        status: 400,
        payload: { error: { code: 190, type: 'OAuthException', message: `token rejected ${TOKEN}` } },
      });
    },
  });

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'partial');
  assert.equal(result.errorCode, 'META_API_ERROR_190');
  assert.equal(result.pagesFetched, 1);
  assert.equal(result.fetchedCount, 1);
  assert.equal(result.insertedCount, 1);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 0);
  assert.equal(h.db.state.posts.has('first-page-committed'), true);
  assert.equal(h.fetchState.calls.length, 2);
  const log = [...h.db.state.syncLogs.values()][0];
  assert.equal(log.status, 'partial');
  assert.equal(log.fetched_count, 1);
  assert.equal(log.inserted_count, 1);
  assert.equal(log.updated_count, 0);
  assert.equal(log.failed_count, 0);
  assert.equal(log.error_message, 'META_API_ERROR_190');

  const raw = await fs.readFile(h.checkpointFile, 'utf8');
  assert.equal(raw.includes(TOKEN), false);
  assert.equal(raw.includes('access_token'), false);
  const parsed = JSON.parse(raw);
  assert.equal(parsed.syncRunId, log.id);
  assert.equal(parsed.pageOrdinal, 2);
  assert.equal(new URL(parsed.continuationUrl).searchParams.get('after'), 'second-page');
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('invalid continuation URL from Meta is rejected before any request to that URL', async (t) => {
  const h = await makeHarness(t, {
    fetchImpl: async () => metaResponse({
      posts: [],
      next: nextUrl({ after: 'evil-cursor', host: 'evil.example' }),
    }),
    metaPages: [],
  });

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'SYNC_OPERATION_FAILED');
  assert.equal(h.fetchState.calls.length, 1);
  const requestedHosts = h.fetchState.calls.map((item) => new URL(String(item.url)).hostname);
  assert.deepEqual(requestedHosts, ['graph.facebook.com']);
  assert.equal(h.db.state.posts.size, 0);
  const log = [...h.db.state.syncLogs.values()][0];
  assert.equal(log.status, 'failed');
  assert.equal(log.error_message, 'SYNC_OPERATION_FAILED');
  assert.equal(log.fetched_count, 0);
  assert.equal(h.events.some((event) => event.type === 'checkpoint-write-attempt'), false);
  assertNoForbiddenSql(h);
  assertNoLeakedSecrets(h, result);
});

test('CRITICAL: Graph client disables automatic HTTP redirect following', async (t) => {
  const seen = [];
  const h = await makeHarness(t, {
    env: { META_SYNC_RETRY_COUNT: '0' },
    fetchImpl: async (url, init) => {
      seen.push({ url: String(url), redirect: init.redirect });
      return new Response(null, {
        status: 302,
        headers: { location: 'https://evil.example/redirect-target' },
      });
    },
  });

  const result = await h.service.run();
  assert.equal(seen.length, 1, 'redirect target must not be requested');
  assert.equal(seen[0].redirect, 'manual');
  assert.equal(seen.some((item) => item.url.includes('evil.example')), false);
  assert.equal(result.status, 'failed');
  assert.equal(h.db.state.posts.size, 0);
});

test('operational output and public result objects contain no token, raw Meta body, or Post message', async (t) => {
  const rawMarker = 'operational-raw-meta-marker';
  const h = await makeHarness(t, {
    metaPages: [{
      posts: [metaPost('security-post', { message: 'confidential post message marker' })],
    }],
  });

  const { value: result, messages } = await withConsoleCapture(() => h.service.run());
  assert.deepEqual(messages, []);
  assert.equal(result.status, 'success');
  assert.equal(JSON.stringify(result).includes(TOKEN), false);
  assert.equal(JSON.stringify(result).includes('confidential post message marker'), false);
  assert.equal(JSON.stringify(result).includes(rawMarker), false);
  assertNoLeakedSecrets(h, result, ['confidential post message marker', rawMarker]);
  const sql = JSON.stringify(sqlEvents(h));
  assert.equal(sql.includes(TOKEN), false);
});

