import test from 'node:test';
import assert from 'node:assert/strict';
import { SyncService } from '../server/src/sync/syncService.ts';
import { CorruptedCheckpointError } from '../server/src/sync/checkpointStore.ts';

const pageId = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';
const externalPageId = '472557406152242';
const logId = '9672fec7-83f3-41e4-ba6a-a59e02abe697';
const token = 'test-secret-token';

function config(overrides = {}) {
  return {
    pageId: externalPageId,
    graphApiVersion: 'v27.0',
    pageAccessToken: token,
    pageSize: 50,
    maxPages: 5,
    retryCount: 2,
    checkpointPath: 'C:\\temp\\checkpoint-dir',
    ...overrides,
  };
}

function dto(id, message = 'fixture') {
  return { id, message, created_time: '2026-12-18T03:00:00Z' };
}

function mappedPost(postDto, id = pageId) {
  return {
    facebook_post_id: postDto.id,
    page_id: id,
    message: postDto.message ?? null,
    created_time: postDto.created_time,
    post_type: 'text',
    permalink_url: null,
    media_url: null,
    like_count: null,
    share_count: null,
    comment_count: null,
  };
}

function makeHarness(options = {}) {
  const events = [];
  const pages = [...(options.pages ?? [{ posts: [dto('post-1')], nextContinuationUrl: null }])];
  const posts = new Map(options.initialPosts ?? []);
  const rows = new Map(options.initialLogs ?? []);
  const lockState = { acquired: options.lockAcquired !== false };
  let createdLogCount = 0;
  const clients = [];
  let checkpointValue = options.checkpoint ?? null;
  let checkpointOwner = checkpointValue?.syncRunId;
  const checkpointOptions = options.checkpointOptions ?? {};
  const checkpointStore = {
    async read() {
      events.push(['checkpoint-read']);
      if (checkpointOptions.readCorrupt) throw new CorruptedCheckpointError();
      return checkpointValue;
    },
    async write(value) {
      events.push(['checkpoint-write', value.pageOrdinal]);
      if (checkpointOptions.writeFails) throw Object.assign(new Error('local file issue'), { code: 'CHECKPOINT_WRITE_FAILED' });
      checkpointValue = structuredClone(value);
      checkpointOwner = value.syncRunId;
    },
    async delete(id) {
      events.push(['checkpoint-delete', id]);
      if (checkpointOptions.deleteFails) throw Object.assign(new Error('local file issue'), { code: 'CHECKPOINT_DELETE_FAILED' });
      assert.equal(id, checkpointOwner);
      checkpointValue = null;
      return true;
    },
  };

  const makeClient = (kind) => {
    const client = {
      kind,
      snapshot: undefined,
      async query(sql, values = []) {
        const statement = sql.trim();
        events.push([kind, statement.split(/\s+/).slice(0, 3).join(' ')]);
        if (statement.startsWith('SELECT pg_try_advisory_lock')) {
          if (options.lockAcquireFails) throw new Error('lock result lost');
          return { rows: [{ acquired: lockState.acquired }], rowCount: 1 };
        }
        if (statement.startsWith('SELECT pg_advisory_unlock')) {
          if (options.unlockFails) throw new Error('unlock unavailable');
          return { rows: [{ released: true }], rowCount: 1 };
        }
        if (statement === 'BEGIN') {
          this.snapshot = new Map([...posts.entries()].map(([key, value]) => [key, structuredClone(value)]));
          events.push(['transaction-begin']);
          return { rows: [], rowCount: null };
        }
        if (statement === 'COMMIT') {
          this.snapshot = undefined;
          events.push(['transaction-commit']);
          return { rows: [], rowCount: null };
        }
        if (statement === 'ROLLBACK') {
          if (options.rollbackFails) {
            events.push(['transaction-rollback-failed']);
            throw new Error('simulated rollback transport failure');
          }
          posts.clear();
          for (const [key, value] of this.snapshot ?? []) posts.set(key, value);
          this.snapshot = undefined;
          events.push(['transaction-rollback']);
          return { rows: [], rowCount: null };
        }
        return { rows: [], rowCount: 0 };
      },
      release(error) { events.push([kind, 'release', Boolean(error)]); },
    };
    clients.push(client);
    return client;
  };

  const pool = { async connect() { return makeClient(clients.length === 0 ? 'lock-client' : 'batch-client'); } };
  const syncLogRepository = {
    async createRunningLog(targetPageId, client) {
      events.push(['log-create', client.kind]);
      createdLogCount += 1;
      const row = {
        id: options.createdLogId ?? logId,
        page_id: targetPageId,
        status: 'running',
        fetched_count: 0,
        inserted_count: 0,
        updated_count: 0,
        failed_count: 0,
        error_message: null,
        started_at: '2026-12-20T00:00:00Z',
        completed_at: null,
      };
      rows.set(row.id, row);
      return row;
    },
    async getById(id, client) {
      events.push(['log-get', client.kind]);
      return rows.get(id) ?? null;
    },
    async incrementCounters(id, delta, client) {
      events.push(['log-counters', client.kind, { ...delta }]);
      const row = rows.get(id);
      assert.equal(row.status, 'running');
      for (const key of ['fetched', 'inserted', 'updated', 'failed']) row[`${key}_count`] += delta[key] ?? 0;
      return row;
    },
    async recordError(id, code, client) {
      events.push(['log-error', code, client.kind]);
      rows.get(id).error_message = code;
      return rows.get(id);
    },
    async complete(id, status, facts, errorMessage, client) {
      events.push(['log-complete', status, client.kind]);
      const row = rows.get(id);
      row.status = status;
      row.completed_at = '2026-12-20T01:00:00Z';
      if (errorMessage) row.error_message = errorMessage;
      return row;
    },
  };

  const postRepository = {
    async persistPosts(inputs, timestamp, client) {
      events.push(['post-persist', client.kind, timestamp]);
      assert.equal(client.kind, 'batch-client');
      const inserted = [];
      let updated = 0;
      let unchanged = 0;
      for (const input of inputs) {
        const existing = posts.get(input.facebook_post_id);
        if (!existing) {
          posts.set(input.facebook_post_id, { ...input, synced_at: timestamp, updated_at: timestamp });
          inserted.push(input.facebook_post_id);
        } else if (existing.page_id !== input.page_id) {
          return { insertedCount: 0, updatedCount: 0, unchangedCount: 0, failedCount: inputs.length, duplicateInputCount: 0, notAttemptedCount: 0, errors: [{ code: 'PAGE_INTEGRITY_ERROR', count: inputs.length }] };
        } else if (existing.message !== input.message && input.message !== null) {
          posts.set(input.facebook_post_id, { ...existing, message: input.message, synced_at: timestamp, updated_at: timestamp });
          updated += 1;
        } else {
          unchanged += 1;
        }
      }
      if (options.databaseFailure) {
        return { insertedCount: 0, updatedCount: 0, unchangedCount: 0, failedCount: inputs.length, duplicateInputCount: 0, notAttemptedCount: 0, errors: [{ code: 'BATCH_ROLLED_BACK', count: inputs.length }] };
      }
      return { insertedCount: inserted.length, updatedCount: updated, unchangedCount: unchanged, failedCount: 0, duplicateInputCount: 0, notAttemptedCount: 0, errors: [] };
    },
  };

  const graphClient = {
    async fetchPage(continuationUrl) {
      events.push(['meta-fetch', continuationUrl ?? null]);
      const next = pages.shift();
      if (next instanceof Error) throw next;
      if (next?.throw) throw next.throw;
      if (!next) throw Object.assign(new Error('no test page'), { code: 'TEST_PAGE_EXHAUSTED' });
      return next;
    },
  };

  const dependencies = {
    loadConfig: () => config(options.configOverrides),
    async resolvePage(id) {
      events.push(['page-resolve', id]);
      if (options.pageError) throw Object.assign(new Error('page error'), { code: options.pageError });
      return { id: pageId, externalPageId: id };
    },
    pool,
    createGraphClient() { return graphClient; },
    mapPosts(metaPosts, resolvedPageId) {
      const valid = metaPosts.filter((item) => !item.invalid).map((item) => mappedPost(item, resolvedPageId));
      return { posts: valid, duplicateCount: 0, failedCount: metaPosts.length - valid.length, failures: [] };
    },
    postRepository,
    syncLogRepository,
    createCheckpointStore() { return checkpointStore; },
    now: () => '2026-12-20T00:30:00.000Z',
  };
  return { service: new SyncService(dependencies), events, posts, rows, clients, pool, checkpointStore, get createdLogCount() { return createdLogCount; } };
}

test('completes a successful single-page run and releases the advisory lock', async () => {
  const h = makeHarness();
  const result = await h.service.run();
  assert.equal(result.status, 'success');
  assert.equal(result.insertedCount, 1);
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && event[1] === 'release'), true);
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && String(event[1]).includes('pg_advisory_unlock')), true);
});

test('processes multiple pages and stores only the next continuation after each commit', async () => {
  const next = `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=page-2`;
  const h = makeHarness({ pages: [
    { posts: [dto('post-1')], nextContinuationUrl: next },
    { posts: [dto('post-2')], nextContinuationUrl: null },
  ] });
  const result = await h.service.run();
  assert.equal(result.status, 'success');
  assert.equal(result.pagesFetched, 2);
  assert.deepEqual([...h.posts.keys()].sort(), ['post-1', 'post-2']);
  const commitIndex = h.events.findIndex((event) => event[0] === 'transaction-commit');
  const checkpointIndex = h.events.findIndex((event) => event[0] === 'checkpoint-write');
  assert.ok(commitIndex < checkpointIndex);
});

test('resumes from a valid checkpoint and removes only its checkpoint owner ID after success', async () => {
  const saved = {
    formatVersion: 1,
    pageId: externalPageId,
    graphApiVersion: 'v27.0',
    syncRunId: logId,
    pageOrdinal: 4,
    continuationUrl: `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=resume-cursor`,
    updatedAt: '2026-12-19T00:00:00.000Z',
  };
  const initialLog = { id: logId, page_id: pageId, status: 'running', fetched_count: 2, inserted_count: 2, updated_count: 0, failed_count: 0, error_message: null };
  const h = makeHarness({ checkpoint: saved, initialLogs: [[logId, initialLog]] });
  const result = await h.service.run();
  assert.equal(result.status, 'success');
  assert.equal(h.events.some((event) => event[0] === 'meta-fetch' && event[1] === saved.continuationUrl), true);
  assert.deepEqual(h.events.find((event) => event[0] === 'checkpoint-delete'), ['checkpoint-delete', logId]);
  assert.equal(h.createdLogCount, 0);
});

test('corrupt checkpoint stops before Meta and finishes the log as failed', async () => {
  const h = makeHarness({ checkpointOptions: { readCorrupt: true } });
  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(h.events.some((event) => event[0] === 'meta-fetch'), false);
  assert.equal(h.events.some((event) => event[0] === 'log-complete' && event[1] === 'failed'), true);
});

test('advisory lock prevents a concurrent run and does not attempt unlock when not acquired', async () => {
  const h = makeHarness({ lockAcquired: false });
  const result = await h.service.run();
  assert.equal(result.status, 'already_running');
  assert.equal(h.createdLogCount, 0);
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && String(event[1]).includes('pg_advisory_unlock')), false);
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && event[1] === 'release'), true);
});

test('destroys lock client when advisory unlock cannot be confirmed', async () => {
  const h = makeHarness({ unlockFails: true });
  await h.service.run();
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && event[1] === 'release' && event[2] === true), true);
});

test('destroys lock client when advisory-lock acquisition result is uncertain', async () => {
  const h = makeHarness({ lockAcquireFails: true });
  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && event[1] === 'release' && event[2] === true), true);
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && String(event[1]).includes('pg_advisory_unlock')), false);
});

test('releases advisory lock after a Meta operation failure', async () => {
  const h = makeHarness({ pages: [Object.assign(new Error('Meta failure'), { code: 'META_API_ERROR_190' })] });
  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && String(event[1]).includes('pg_advisory_unlock')), true);
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && event[1] === 'release'), true);
});

test('handles missing or inactive Page before acquiring a Sync lock', async () => {
  const h = makeHarness({ pageError: 'PAGE_INACTIVE' });
  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(result.errorCode, 'PAGE_INACTIVE');
  assert.equal(h.events.some((event) => event[0] === 'lock-client'), false);
});

test('initial Meta failure finalizes failed; Meta failure after a committed page finalizes partial', async (t) => {
  await t.test('initial', async () => {
    const h = makeHarness({ pages: [Object.assign(new Error('Meta issue'), { code: 'META_API_ERROR_190' })] });
    const result = await h.service.run();
    assert.equal(result.status, 'failed');
    assert.equal(result.errorCode, 'META_API_ERROR_190');
  });
  await t.test('after first commit', async () => {
    const h = makeHarness({ pages: [
      { posts: [dto('persisted')], nextContinuationUrl: `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=next` },
      Object.assign(new Error('Meta issue'), { code: 'META_API_ERROR_4' }),
    ] });
    const result = await h.service.run();
    assert.equal(result.status, 'partial');
    assert.equal(result.insertedCount, 1);
  });
});

test('records invalid Post failures while committing valid Posts', async () => {
  const h = makeHarness({ pages: [{ posts: [dto('valid'), { ...dto('invalid'), invalid: true }], nextContinuationUrl: null }] });
  const result = await h.service.run();
  assert.equal(result.status, 'partial');
  assert.equal(result.insertedCount, 1);
  assert.equal(result.failedCount, 1);
  assert.equal(h.rows.get(logId).fetched_count, 1);
  assert.equal(h.rows.get(logId).failed_count, 1);
});

test('rolls back a failed Post batch and does not report attempted inserts as successful', async () => {
  const h = makeHarness({ databaseFailure: true });
  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(result.insertedCount, 0);
  assert.equal(h.posts.size, 0);
  assert.equal(h.rows.get(logId).failed_count, 1);
  assert.equal(h.events.some((event) => event[0] === 'transaction-rollback'), true);
  assert.equal(h.events.some((event) => event[0] === 'batch-client' && event[1] === 'release' && event[2] === false), true);
});

test('destroys a batch client when rollback fails, without affecting advisory-lock cleanup', async () => {
  const h = makeHarness({ databaseFailure: true, rollbackFails: true });
  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(h.events.some((event) => event[0] === 'batch-client' && event[1] === 'release' && event[2] === true), true);
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && String(event[1]).includes('pg_advisory_unlock')), true);
  assert.equal(h.events.some((event) => event[0] === 'lock-client' && event[1] === 'release' && event[2] === false), true);
  const failedRollbackIndex = h.events.findIndex((event) => event[0] === 'transaction-rollback-failed');
  assert.equal(h.events.slice(failedRollbackIndex + 1).some((event) => event[0] === 'batch-client' && event[1] !== 'release'), false);
  const destroyedClient = h.clients.find((client) => client.kind === 'batch-client');
  const nextClient = await h.pool.connect();
  assert.notEqual(nextClient, destroyedClient);
});

test('Post writes and Sync Log counter updates receive the same transaction client', async () => {
  const h = makeHarness();
  await h.service.run();
  const postClient = h.events.find((event) => event[0] === 'post-persist')[1];
  const counterClient = h.events.find((event) => event[0] === 'log-counters')[1];
  assert.equal(postClient, 'batch-client');
  assert.equal(counterClient, postClient);
});

test('saves checkpoint only after corresponding database commit', async () => {
  const h = makeHarness({ pages: [{ posts: [dto('checkpoint-order')], nextContinuationUrl: `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=x` }] });
  await h.service.run();
  assert.ok(h.events.findIndex((event) => event[0] === 'transaction-commit') < h.events.findIndex((event) => event[0] === 'checkpoint-write'));
});

test('checkpoint failure after commit produces partial status and keeps committed counts', async () => {
  const h = makeHarness({
    pages: [{ posts: [dto('saved-before-checkpoint-error')], nextContinuationUrl: `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=x` }],
    checkpointOptions: { writeFails: true },
  });
  const result = await h.service.run();
  assert.equal(result.status, 'partial');
  assert.equal(result.insertedCount, 1);
  assert.equal(h.posts.has('saved-before-checkpoint-error'), true);
});

test('checkpoint cleanup failure after Post commit produces partial status', async () => {
  const saved = {
    formatVersion: 1,
    pageId: externalPageId,
    graphApiVersion: 'v27.0',
    syncRunId: logId,
    pageOrdinal: 2,
    continuationUrl: `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=resume`,
    updatedAt: '2026-12-19T00:00:00.000Z',
  };
  const initialLog = { id: logId, page_id: pageId, status: 'running', fetched_count: 0, inserted_count: 0, updated_count: 0, failed_count: 0, error_message: null };
  const h = makeHarness({
    checkpoint: saved,
    initialLogs: [[logId, initialLog]],
    pages: [{ posts: [dto('cleanup-failure')], nextContinuationUrl: null }],
    checkpointOptions: { deleteFails: true },
  });
  const result = await h.service.run();
  assert.equal(result.status, 'partial');
  assert.equal(result.insertedCount, 1);
  assert.equal(h.posts.has('cleanup-failure'), true);
});

test('maximum page limit leaves a checkpoint and returns partial', async () => {
  const next = `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=more`;
  const h = makeHarness({ configOverrides: { maxPages: 1 }, pages: [{ posts: [], nextContinuationUrl: next }] });
  const result = await h.service.run();
  assert.equal(result.status, 'partial');
  assert.equal(result.pagesFetched, 1);
  assert.equal(h.events.some((event) => event[0] === 'checkpoint-write'), true);
  assert.equal(h.events.some((event) => event[0] === 'meta-fetch' && event[1] === next), false);
});

test('foreign checkpoint cannot be resumed, inherited, or deleted by a new Sync Log', async () => {
  const saved = {
    formatVersion: 1,
    pageId: externalPageId,
    graphApiVersion: 'v27.0',
    syncRunId: '0672fec7-83f3-41e4-ba6a-a59e02abe697',
    pageOrdinal: 2,
    continuationUrl: `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=resume`,
    updatedAt: '2026-12-19T00:00:00.000Z',
  };
  const h = makeHarness({ checkpoint: saved, pages: [{ posts: [dto('final')], nextContinuationUrl: null }] });
  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(h.createdLogCount, 1);
  assert.equal(h.events.some((event) => event[0] === 'meta-fetch'), false);
  assert.equal(h.events.some((event) => event[0] === 'checkpoint-delete'), false);
});

test('does not delete checkpoint after row-level failures even if the final page was fetched', async () => {
  const saved = {
    formatVersion: 1,
    pageId: externalPageId,
    graphApiVersion: 'v27.0',
    syncRunId: logId,
    pageOrdinal: 2,
    continuationUrl: `https://graph.facebook.com/v27.0/${externalPageId}/published_posts?after=resume`,
    updatedAt: '2026-12-19T00:00:00.000Z',
  };
  const initialLog = { id: logId, page_id: pageId, status: 'running', fetched_count: 0, inserted_count: 0, updated_count: 0, failed_count: 0, error_message: null };
  const h = makeHarness({
    checkpoint: saved,
    initialLogs: [[logId, initialLog]],
    pages: [{ posts: [{ ...dto('bad-post'), invalid: true }], nextContinuationUrl: null }],
  });
  const result = await h.service.run();
  assert.equal(result.status, 'failed');
  assert.equal(h.events.some((event) => event[0] === 'checkpoint-delete'), false);
});

test('replaying a database-committed page is a no-op and does not change Post timestamps', async () => {
  const postId = 'replayed-id';
  const originalTimestamp = '2026-12-19T10:00:00.000Z';
  const h = makeHarness({
    initialPosts: [[postId, { ...mappedPost(dto(postId)), synced_at: originalTimestamp, updated_at: originalTimestamp }]],
    pages: [{ posts: [dto(postId)], nextContinuationUrl: null }],
  });
  const result = await h.service.run();
  assert.equal(result.status, 'success');
  assert.equal(result.insertedCount, 0);
  assert.equal(result.updatedCount, 0);
  assert.equal(h.posts.get(postId).synced_at, originalTimestamp);
  assert.equal(h.posts.get(postId).updated_at, originalTimestamp);
});
