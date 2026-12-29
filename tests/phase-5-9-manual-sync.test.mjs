import test from 'node:test';
import assert from 'node:assert/strict';
import express from 'express';
import { ManualSyncManager } from '../server/src/sync/manualSyncManager.ts';
import { SyncService } from '../server/src/sync/syncService.ts';
import { createManualSyncRouter, isMutationOriginAllowed } from '../server/src/routes/sync.routes.ts';

const TARGET_PAGE = '472557406152242';
const INTERNAL_PAGE = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';
const LOG_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LOG_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const LOG_3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const FAKE_TOKEN = 'fake-manual-sync-secret-token';

const READY = Object.freeze({
  status: 'verified',
  state: 'resumable-local',
  runningLogs: 0,
  partialLogs: 1,
  failedLogs: 0,
  latestPartialLogId: LOG_1,
  checkpoint: {
    status: 'valid',
    schemaValid: true,
    formatVersionMatches: true,
    pageMatches: true,
    graphApiVersionMatches: true,
    syncRunIdValid: true,
    pageOrdinalValid: true,
    continuationValid: true,
    credentialsAbsent: true,
    matchesLatestPartial: true,
    reasonCode: null,
  },
  externalValidation: 'not-checked',
  blockers: [],
});

function makeConfig(overrides = {}) {
  return {
    pageId: TARGET_PAGE,
    graphApiVersion: 'v27.0',
    pageAccessToken: FAKE_TOKEN,
    pageSize: 50,
    maxPages: 5,
    retryCount: 2,
    checkpointPath: 'C:\\temp\\manual-sync-checkpoint',
    ...overrides,
  };
}

function syncResult(status, overrides = {}) {
  return {
    status,
    pagesFetched: 1,
    fetchedCount: 2,
    insertedCount: 2,
    updatedCount: 0,
    failedCount: 0,
    ...overrides,
  };
}

function createDeferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate, timeoutMs = 2_000) {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('Timed out waiting for condition.');
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

function createSequenceManager({ results, readiness = READY, ...managerOptions }) {
  const queue = [...results];
  const calls = { run: [], readiness: 0, delay: [], servicesCreated: 0 };
  let manager;
  const dependencies = {
    loadConfig: () => makeConfig(managerOptions.configOverrides),
    checkReadiness: async () => {
      calls.readiness += 1;
      if (typeof readiness === 'function') return readiness(calls.readiness);
      return readiness;
    },
    createService: async () => {
      calls.servicesCreated += 1;
      return {
        async run(signal) {
          calls.run.push(signal);
          const next = queue.shift();
          if (typeof next === 'function') return next(signal);
          if (next instanceof Error) throw next;
          if (!next) throw new Error('Test service result queue exhausted.');
          return next;
        },
      };
    },
    delay: async (milliseconds) => {
      calls.delay.push(milliseconds);
      if (managerOptions.onDelay) await managerOptions.onDelay(milliseconds, manager);
    },
    maxBatches: managerOptions.maxBatches,
    batchDelayMs: managerOptions.batchDelayMs,
  };
  if (managerOptions.loadConfig) dependencies.loadConfig = managerOptions.loadConfig;
  manager = new ManualSyncManager(dependencies);
  return { manager, calls };
}

test('manual sync runs bounded batches until success and aggregates counters', async () => {
  const { manager, calls } = createSequenceManager({
    results: [
      syncResult('partial', { syncLogId: LOG_1, insertedCount: 2, updatedCount: 0 }),
      syncResult('partial', { syncLogId: LOG_2, pagesFetched: 2, fetchedCount: 3, insertedCount: 2, updatedCount: 1 }),
      syncResult('success', { syncLogId: LOG_3, pagesFetched: 1, fetchedCount: 1, insertedCount: 1, updatedCount: 0 }),
    ],
    batchDelayMs: 250,
  });

  const started = manager.start();
  assert.equal(started.accepted, true);
  assert.equal(started.job.status, 'running');
  assert.equal(started.job.maxPagesPerBatch, 5);
  await manager.waitForCompletion();

  const job = manager.getSnapshot();
  assert.equal(job.status, 'completed');
  assert.equal(job.stopReason, 'COMPLETED');
  assert.equal(job.errorCode, null);
  assert.equal(job.batchesCompleted, 3);
  assert.equal(job.pagesFetched, 4);
  assert.equal(job.fetchedCount, 6);
  assert.equal(job.insertedCount, 5);
  assert.equal(job.updatedCount, 1);
  assert.equal(job.failedCount, 0);
  assert.equal(job.lastSyncLogId, LOG_3);
  assert.equal(job.lastBatchStatus, 'success');
  assert.ok(job.finishedAt);
  assert.equal(calls.run.length, 3);
  assert.equal(calls.readiness, 3);
  assert.deepEqual(calls.delay, [250, 250]);
  assert.equal(manager.isRunning(), false);
});

test('pause waits for the current batch and a later start resumes from the next batch', async () => {
  let pauseOnce = true;
  const { manager, calls } = createSequenceManager({
    results: [
      syncResult('partial', { syncLogId: LOG_1, insertedCount: 2 }),
      syncResult('partial', { syncLogId: LOG_2, insertedCount: 2 }),
      syncResult('success', { syncLogId: LOG_3, insertedCount: 1 }),
    ],
    onDelay: async (_milliseconds, activeManager) => {
      if (pauseOnce) {
        pauseOnce = false;
        activeManager.pause();
      }
    },
  });

  assert.equal(manager.start().accepted, true);
  await manager.waitForCompletion();
  let job = manager.getSnapshot();
  assert.equal(job.status, 'paused');
  assert.equal(job.stopReason, 'PAUSE_REQUESTED');
  assert.equal(job.batchesCompleted, 1);
  assert.equal(job.insertedCount, 2);
  assert.equal(job.pauseRequested, true);
  assert.equal(calls.run.length, 1);
  assert.equal(calls.delay.length, 1);

  const resumed = manager.start();
  assert.equal(resumed.accepted, true);
  assert.equal(resumed.job.jobId === job.jobId, false);
  await manager.waitForCompletion();

  job = manager.getSnapshot();
  assert.equal(job.status, 'completed');
  assert.equal(job.stopReason, 'COMPLETED');
  assert.equal(job.batchesCompleted, 2);
  assert.equal(job.insertedCount, 3);
  assert.equal(calls.run.length, 3);
  assert.equal(calls.readiness, 3);
});

test('cancel aborts the active batch signal and stops the job as cancelled', async () => {
  const { manager, calls } = createSequenceManager({
    results: [
      (signal) => new Promise((resolve) => {
        signal.addEventListener('abort', () => {
          resolve(syncResult('failed', { pagesFetched: 0, fetchedCount: 0, insertedCount: 0, errorCode: 'SYNC_OPERATION_FAILED' }));
        }, { once: true });
      }),
    ],
  });

  assert.equal(manager.start().accepted, true);
  await waitFor(() => calls.run.length === 1);
  const cancelled = manager.cancel();
  assert.equal(cancelled.cancelRequested, true);
  await manager.waitForCompletion();

  const job = manager.getSnapshot();
  assert.equal(job.status, 'cancelled');
  assert.equal(job.stopReason, 'CANCEL_REQUESTED');
  assert.equal(job.errorCode, null);
  assert.equal(job.cancelRequested, true);
  assert.equal(calls.run[0].aborted, true);
  assert.equal(calls.run.length, 1);
  assert.equal(calls.delay.length, 0);
});

test('rejects overlapping start requests while a job is active', async () => {
  const deferred = createDeferred();
  const { manager } = createSequenceManager({
    results: [() => deferred.promise, syncResult('success', { syncLogId: LOG_2 })],
  });

  const first = manager.start();
  assert.equal(first.accepted, true);
  const second = manager.start();
  assert.equal(second.accepted, false);
  assert.equal(second.reason, 'ALREADY_RUNNING');
  assert.equal(manager.isRunning(), true);

  deferred.resolve(syncResult('success', { syncLogId: LOG_1 }));
  await manager.waitForCompletion();
  assert.equal(manager.getSnapshot().status, 'completed');

  const third = manager.start();
  assert.equal(third.accepted, true);
  await manager.waitForCompletion();
  assert.equal(manager.getSnapshot().status, 'completed');
  assert.equal(manager.getSnapshot().lastSyncLogId, LOG_2);
});

test('readiness blockers fail the job before calling the sync service', async () => {
  const { manager, calls } = createSequenceManager({
    results: [syncResult('success')],
    readiness: {
      ...READY,
      status: 'incomplete',
      state: 'review-required',
      blockers: ['RUNNING_SYNC_LOG', 'CHECKPOINT_LATEST_PARTIAL_MISMATCH'],
    },
  });

  assert.equal(manager.start().accepted, true);
  await manager.waitForCompletion();
  const job = manager.getSnapshot();
  assert.equal(job.status, 'failed');
  assert.equal(job.stopReason, 'READINESS_BLOCKED');
  assert.equal(job.errorCode, 'READINESS_RUNNING_SYNC_LOG');
  assert.deepEqual(job.blockers, ['RUNNING_SYNC_LOG', 'CHECKPOINT_LATEST_PARTIAL_MISMATCH']);
  assert.equal(calls.run.length, 0);
  assert.equal(calls.readiness, 1);
  assert.equal(calls.delay.length, 0);
});

test('partial results with an error code stop immediately as failed', async () => {
  const { manager, calls } = createSequenceManager({
    results: [syncResult('partial', { errorCode: 'META_API_ERROR_190' }), syncResult('success')],
  });

  manager.start();
  await manager.waitForCompletion();
  const job = manager.getSnapshot();
  assert.equal(job.status, 'failed');
  assert.equal(job.stopReason, 'SYNC_PARTIAL_WITH_ERROR');
  assert.equal(job.errorCode, 'META_API_ERROR_190');
  assert.equal(calls.run.length, 1);
  assert.equal(calls.delay.length, 0);
});

test('batch limit prevents endless partial loops', async () => {
  const { manager, calls } = createSequenceManager({
    results: [syncResult('partial'), syncResult('partial'), syncResult('partial')],
    maxBatches: 2,
  });

  manager.start();
  await manager.waitForCompletion();
  const job = manager.getSnapshot();
  assert.equal(job.status, 'paused');
  assert.equal(job.stopReason, 'BATCH_LIMIT_REACHED');
  assert.equal(job.batchesCompleted, 2);
  assert.equal(job.maxBatches, 2);
  assert.equal(calls.run.length, 2);
  assert.equal(calls.readiness, 2);
  assert.equal(calls.delay.length, 1);
});

test('failed, already_running, thrown, and invalid-config paths fail safely', async (t) => {
  await t.test('failed result', async () => {
    const { manager } = createSequenceManager({
      results: [syncResult('failed', { pagesFetched: 0, insertedCount: 0, fetchedCount: 0, errorCode: 'META_API_ERROR_100' })],
    });
    manager.start();
    await manager.waitForCompletion();
    const job = manager.getSnapshot();
    assert.equal(job.status, 'failed');
    assert.equal(job.stopReason, 'SYNC_FAILED');
    assert.equal(job.errorCode, 'META_API_ERROR_100');
  });

  await t.test('already_running result', async () => {
    const { manager } = createSequenceManager({
      results: [syncResult('already_running', { pagesFetched: 0, insertedCount: 0, fetchedCount: 0 })],
    });
    manager.start();
    await manager.waitForCompletion();
    const job = manager.getSnapshot();
    assert.equal(job.status, 'failed');
    assert.equal(job.errorCode, 'SYNC_ALREADY_RUNNING');
  });

  await t.test('thrown service error', async () => {
    const { manager } = createSequenceManager({ results: [new Error('boom with secret details')] });
    manager.start();
    await manager.waitForCompletion();
    const job = manager.getSnapshot();
    assert.equal(job.status, 'failed');
    assert.equal(job.errorCode, 'SYNC_OPERATION_FAILED');
    assert.equal(JSON.stringify(job).includes('boom with secret details'), false);
  });

  await t.test('configuration failure never creates a service', async () => {
    const calls = { createService: 0 };
    const manager = new ManualSyncManager({
      loadConfig: () => { throw new Error(`bad config containing ${FAKE_TOKEN}`); },
      checkReadiness: async () => READY,
      createService: async () => {
        calls.createService += 1;
        return { run: async () => syncResult('success') };
      },
    });
    assert.equal(manager.start().accepted, true);
    await manager.waitForCompletion();
    const job = manager.getSnapshot();
    assert.equal(job.status, 'failed');
    assert.equal(job.errorCode, 'SYNC_CONFIGURATION_INVALID');
    assert.equal(calls.createService, 0);
    assert.equal(JSON.stringify(job).includes(FAKE_TOKEN), false);
  });
});

function makeRealSyncHarness({ pageCount = 3 } = {}) {
  const state = {
    checkpoint: null,
    logs: new Map(),
    logSequence: 0,
    posts: new Map(),
    events: [],
    delays: [],
  };
  const continuation = (index) => `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-${index}`;
  const pages = Array.from({ length: pageCount }, (_, index) => ({
    posts: [{ id: `post-${index + 1}`, message: `page ${index + 1}`, created_time: '2026-12-20T03:00:00Z' }],
    nextContinuationUrl: index + 1 < pageCount ? continuation(index + 1) : null,
  }));
  let clock = 0;
  const now = () => new Date(Date.UTC(2026, 11, 29, 0, 0, clock++)).toISOString();

  const makeClient = () => ({
    async query(sql) {
      const statement = String(sql).trim();
      if (statement.startsWith('SELECT pg_try_advisory_lock')) return { rows: [{ acquired: true }], rowCount: 1 };
      if (statement.startsWith('SELECT pg_advisory_unlock')) return { rows: [{ released: true }], rowCount: 1 };
      if (statement === 'BEGIN' || statement === 'COMMIT' || statement === 'ROLLBACK') return { rows: [], rowCount: null };
      return { rows: [], rowCount: 0 };
    },
    release() {},
  });

  const pool = { async connect() { return makeClient(); } };

  const syncLogRepository = {
    async createRunningLog(pageId) {
      const id = `00000000-0000-4000-8000-${String(++state.logSequence).padStart(12, '0')}`;
      const row = {
        id,
        page_id: pageId,
        status: 'running',
        fetched_count: 0,
        inserted_count: 0,
        updated_count: 0,
        failed_count: 0,
        error_message: null,
        started_at: now(),
        completed_at: null,
      };
      state.logs.set(id, row);
      return row;
    },
    async getById(id) { return state.logs.get(id) ?? null; },
    async incrementCounters(id, delta) {
      const row = state.logs.get(id);
      row.fetched_count += delta.fetched ?? 0;
      row.inserted_count += delta.inserted ?? 0;
      row.updated_count += delta.updated ?? 0;
      row.failed_count += delta.failed ?? 0;
      return row;
    },
    async recordError(id, error) {
      const row = state.logs.get(id);
      row.error_message = typeof error === 'string' ? error : 'SYNC_ERROR';
      return row;
    },
    async complete(id, status) {
      const row = state.logs.get(id);
      row.status = status;
      row.completed_at = now();
      return row;
    },
  };

  const postRepository = {
    async persistPosts(inputs) {
      let inserted = 0;
      let updated = 0;
      for (const input of inputs) {
        if (!state.posts.has(input.facebook_post_id)) {
          state.posts.set(input.facebook_post_id, structuredClone(input));
          inserted += 1;
        } else {
          updated += 1;
        }
      }
      return {
        insertedCount: inserted,
        updatedCount: updated,
        unchangedCount: inputs.length - inserted - updated,
        failedCount: 0,
        duplicateInputCount: 0,
        notAttemptedCount: 0,
        errors: [],
      };
    },
  };

  const checkpointStore = {
    async read() {
      return state.checkpoint ? structuredClone(state.checkpoint) : null;
    },
    async write(checkpoint) {
      state.events.push(['checkpoint-write', checkpoint.pageOrdinal]);
      state.checkpoint = structuredClone(checkpoint);
    },
    async delete(syncRunId) {
      state.events.push(['checkpoint-delete', syncRunId]);
      if (!state.checkpoint || state.checkpoint.syncRunId !== syncRunId) {
        throw Object.assign(new Error('owner mismatch'), { code: 'CHECKPOINT_RUN_MISMATCH' });
      }
      state.checkpoint = null;
      return true;
    },
  };

  const graphClient = {
    async fetchPage(continuationUrl, signal) {
      state.events.push(['meta-fetch', continuationUrl ?? null]);
      if (signal?.aborted) {
        const error = new Error('aborted');
        error.name = 'AbortError';
        throw error;
      }
      const next = pages.shift();
      if (!next) throw Object.assign(new Error('exhausted'), { code: 'TEST_PAGE_EXHAUSTED' });
      return next;
    },
  };

  const config = makeConfig({ maxPages: 1 });

  const createService = () => new SyncService({
    loadConfig: () => ({ ...config }),
    resolvePage: async (externalPageId) => ({ id: INTERNAL_PAGE, externalPageId }),
    pool,
    createGraphClient: () => graphClient,
    mapPosts: (metaPosts, pageId) => ({
      posts: metaPosts.map((post) => ({
        facebook_post_id: post.id,
        page_id: pageId,
        message: post.message ?? null,
        created_time: post.created_time,
        post_type: 'text',
        permalink_url: null,
        media_url: null,
        like_count: null,
        share_count: null,
        comment_count: null,
      })),
      duplicateCount: 0,
      failedCount: 0,
      failures: [],
    }),
    postRepository,
    syncLogRepository,
    createCheckpointStore: () => checkpointStore,
    now,
  });

  return { state, config, createService };
}

function makeRealManager(harness, extra = {}) {
  let manager;
  const readinessCalls = { count: 0 };
  manager = new ManualSyncManager({
    loadConfig: () => ({ ...harness.config }),
    checkReadiness: async () => {
      readinessCalls.count += 1;
      return READY;
    },
    createService: () => harness.createService(),
    delay: async (milliseconds) => {
      harness.state.delays.push(milliseconds);
      if (extra.onDelay) await extra.onDelay(milliseconds, manager);
    },
    maxBatches: extra.maxBatches ?? 5,
    batchDelayMs: extra.batchDelayMs ?? 25,
  });
  return { manager, readinessCalls };
}

test('integration: real SyncService resumes from checkpoint across manual batches without Meta network', async () => {
  const harness = makeRealSyncHarness({ pageCount: 3 });
  const { manager, readinessCalls } = makeRealManager(harness);

  manager.start();
  await manager.waitForCompletion();
  const job = manager.getSnapshot();

  assert.equal(job.status, 'completed');
  assert.equal(job.stopReason, 'COMPLETED');
  assert.equal(job.batchesCompleted, 3);
  assert.equal(job.pagesFetched, 3);
  assert.equal(job.insertedCount, 3);
  assert.equal(job.updatedCount, 0);
  assert.equal(job.failedCount, 0);
  assert.equal(readinessCalls.count, 3);
  assert.equal(harness.state.posts.size, 3);
  assert.equal(harness.state.checkpoint, null);
  assert.deepEqual(harness.state.delays, [25, 25]);

  const fetches = harness.state.events.filter((event) => event[0] === 'meta-fetch').map((event) => event[1]);
  assert.deepEqual(fetches, [
    null,
    `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-1`,
    `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-2`,
  ]);
  const logStatuses = [...harness.state.logs.values()].map((row) => row.status);
  assert.deepEqual(logStatuses, ['partial', 'partial', 'success']);
  assert.equal(JSON.stringify(job).includes(FAKE_TOKEN), false);
  assert.equal(JSON.stringify(job).includes('graph.facebook.com'), false);
});

test('integration: pause preserves checkpoint and a new job resumes from it', async () => {
  const harness = makeRealSyncHarness({ pageCount: 3 });
  let pauseOnFirstDelay = true;
  const { manager } = makeRealManager(harness, {
    onDelay: async (_milliseconds, activeManager) => {
      if (pauseOnFirstDelay) {
        pauseOnFirstDelay = false;
        activeManager.pause();
      }
    },
  });

  manager.start();
  await manager.waitForCompletion();
  const pausedJob = manager.getSnapshot();
  assert.equal(pausedJob.status, 'paused');
  assert.equal(pausedJob.stopReason, 'PAUSE_REQUESTED');
  assert.equal(pausedJob.batchesCompleted, 1);
  assert.equal(harness.state.posts.size, 1);
  assert.ok(harness.state.checkpoint);
  assert.equal(harness.state.checkpoint.pageOrdinal, 2);
  assert.equal([...harness.state.logs.values()][0].status, 'partial');

  manager.start();
  await manager.waitForCompletion();
  const completedJob = manager.getSnapshot();
  assert.equal(completedJob.status, 'completed');
  assert.equal(completedJob.batchesCompleted, 2);
  assert.equal(completedJob.insertedCount, 2);
  assert.equal(harness.state.posts.size, 3);
  assert.equal(harness.state.checkpoint, null);

  const fetches = harness.state.events.filter((event) => event[0] === 'meta-fetch').map((event) => event[1]);
  assert.equal(fetches.length, 3);
  assert.equal(fetches[0], null);
  assert.equal(fetches[1], `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-1`);
  assert.equal(fetches[2], `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-2`);
});

test('mutation origin policy allows local loopback in development and configured origins in production', () => {
  assert.equal(isMutationOriginAllowed(undefined, [], 'production'), true);
  assert.equal(isMutationOriginAllowed('http://localhost:3000', [], 'development'), true);
  assert.equal(isMutationOriginAllowed('http://127.0.0.1:3000', [], 'development'), true);
  assert.equal(isMutationOriginAllowed('http://[::1]:3000', [], 'development'), true);
  assert.equal(isMutationOriginAllowed('https://evil.example', [], 'development'), false);
  assert.equal(isMutationOriginAllowed('http://localhost:3000', [], 'production'), false);
  assert.equal(isMutationOriginAllowed('https://app.example', ['https://app.example'], 'production'), true);
  assert.equal(isMutationOriginAllowed('http://user:pass@localhost:3000', [], 'development'), false);
  assert.equal(isMutationOriginAllowed('not a url', [], 'development'), false);
});

test('integration: manual sync HTTP routes report status, guard concurrency, validate body, and enforce origin', async (t) => {
  const deferred = createDeferred();
  const secret = 'http-route-secret-token-do-not-return';
  const calls = { run: 0, signals: [] };
  const service = {
    run(signal) {
      calls.run += 1;
      calls.signals.push(signal);
      if (calls.run === 1) {
        return new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            resolve(syncResult('failed', {
              pagesFetched: 0,
              fetchedCount: 0,
              insertedCount: 0,
              errorCode: 'SYNC_OPERATION_FAILED',
            }));
          }, { once: true });
        });
      }
      return deferred.promise;
    },
  };
  const manager = new ManualSyncManager({
    loadConfig: () => makeConfig({ pageAccessToken: secret }),
    checkReadiness: async () => READY,
    createService: () => service,
  });
  const app = express();
  app.use(express.json());
  app.use('/api/v1/sync/manual', createManualSyncRouter(manager, {
    isOriginAllowed: (origin) => isMutationOriginAllowed(origin, ['http://localhost:3000'], 'test'),
  }));
  const server = await new Promise((resolve) => {
    const instance = app.listen(0, '127.0.0.1', () => resolve(instance));
  });
  t.after(() => new Promise((resolve) => server.close(resolve)));
  const address = server.address();
  const base = `http://127.0.0.1:${address.port}/api/v1/sync/manual`;

  async function request(path, { method = 'GET', body, origin, rawBody } = {}) {
    const headers = {};
    if (origin) headers.Origin = origin;
    if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = 'application/json';
    const response = await fetch(`${base}${path}`, {
      method,
      headers,
      body: rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined,
    });
    const text = await response.text();
    let json = null;
    try { json = JSON.parse(text); } catch { /* keep null */ }
    return { status: response.status, json, text };
  }

  let response = await request('/status');
  assert.equal(response.status, 200);
  assert.equal(response.json.data.status, 'idle');
  assert.equal(response.json.data.job, null);

  response = await request('/start', { method: 'POST', body: { pageId: '999' } });
  assert.equal(response.status, 400);
  assert.equal(response.json.error.code, 'INVALID_REQUEST');

  response = await request('/start', { method: 'POST' });
  assert.equal(response.status, 202);
  assert.equal(response.json.data.status, 'running');
  assert.equal(response.text.includes(secret), false);
  await waitFor(() => calls.run === 1);

  response = await request('/status');
  assert.equal(response.status, 200);
  assert.equal(response.json.data.status, 'running');
  assert.equal(response.text.includes(secret), false);
  assert.equal(response.text.includes('graph.facebook.com'), false);

  response = await request('/start', { method: 'POST' });
  assert.equal(response.status, 409);
  assert.equal(response.json.error.code, 'SYNC_ALREADY_RUNNING');

  response = await request('/pause', { method: 'POST', origin: 'https://evil.example' });
  assert.equal(response.status, 403);
  assert.equal(response.json.error.code, 'ORIGIN_NOT_ALLOWED');

  response = await request('/pause', { method: 'POST', origin: 'http://localhost:3000' });
  assert.equal(response.status, 200);
  assert.equal(response.json.data.job.pauseRequested, true);

  response = await request('/cancel', { method: 'POST', origin: 'http://localhost:3000' });
  assert.equal(response.status, 200);
  assert.equal(response.json.data.job.cancelRequested, true);
  await manager.waitForCompletion();

  assert.equal(calls.signals[0].aborted, true);
  response = await request('/status');
  assert.equal(response.json.data.status, 'cancelled');
  assert.equal(response.json.data.job.stopReason, 'CANCEL_REQUESTED');
  assert.ok(response.json.data.job.finishedAt);

  response = await request('/pause', { method: 'POST' });
  assert.equal(response.status, 409);
  assert.equal(response.json.error.code, 'NO_ACTIVE_SYNC');

  response = await request('/start', { method: 'POST', rawBody: '[]' });
  assert.equal(response.status, 400);

  response = await request('/start', { method: 'POST' });
  assert.equal(response.status, 202);
  await waitFor(() => calls.run === 2);
  deferred.resolve(syncResult('success', { syncLogId: LOG_2, insertedCount: 1 }));
  await manager.waitForCompletion();
  response = await request('/status');
  assert.equal(response.json.data.status, 'completed');
  assert.equal(response.json.data.job.insertedCount, 1);
  assert.equal(response.text.includes(secret), false);
});
