import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  MANUAL_SYNC_DEFAULTS,
  MANUAL_SYNC_MAX_BATCHES_LIMIT,
  ManualSyncManager,
} from '../server/src/sync/manualSyncManager.ts';
import { SyncService } from '../server/src/sync/syncService.ts';
import { SYNC_DEFAULTS } from '../server/src/sync/syncConfig.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

const TARGET_PAGE = '472557406152242';
const INTERNAL_PAGE = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';
const LOG_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const LOG_2 = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const LOG_3 = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const FAKE_TOKEN = 'fake-phase-5-11-secret-token';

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
  manager = new ManualSyncManager(dependencies);
  return { manager, calls };
}

test('Phase 5.11 defaults are 100 batches with a 100-batch hard upper bound, preserving delay and per-batch pages', async () => {
  assert.equal(MANUAL_SYNC_DEFAULTS.maxBatches, 100);
  assert.equal(MANUAL_SYNC_DEFAULTS.batchDelayMs, 1_500);
  assert.equal(MANUAL_SYNC_MAX_BATCHES_LIMIT, 100);
  assert.equal(SYNC_DEFAULTS.pageSize, 50);
  assert.equal(SYNC_DEFAULTS.maxPages, 5);
  assert.equal(SYNC_DEFAULTS.retryCount, 2);

  const baseDeps = {
    loadConfig: () => makeConfig(),
    checkReadiness: async () => READY,
    createService: () => ({ run: async () => syncResult('success', { syncLogId: LOG_1 }) }),
  };

  const manager = new ManualSyncManager(baseDeps);
  const started = manager.start();
  assert.equal(started.accepted, true);
  assert.equal(started.job.maxBatches, 100);
  assert.equal(started.job.maxPagesPerBatch, 5);
  assert.equal(started.job.batchDelayMs, 1_500);
  await manager.waitForCompletion();
  assert.equal(manager.getSnapshot().status, 'completed');
  assert.equal(manager.getSnapshot().batchesCompleted, 1);
  assert.equal(manager.getSnapshot().maxBatches, 100);

  assert.throws(
    () => new ManualSyncManager({ ...baseDeps, maxBatches: 101 }),
    /INVALID_MANUAL_SYNC_MAX_BATCHES/
  );
  assert.throws(
    () => new ManualSyncManager({ ...baseDeps, maxBatches: 0 }),
    /INVALID_MANUAL_SYNC_MAX_BATCHES/
  );
  assert.doesNotThrow(() => new ManualSyncManager({ ...baseDeps, maxBatches: 100 }));
});

test('default job stops at exactly 100 partial batches as paused with aggregated counters', async () => {
  const partialResults = Array.from({ length: 100 }, () =>
    syncResult('partial', {
      syncLogId: LOG_1,
      pagesFetched: 1,
      fetchedCount: 4,
      insertedCount: 3,
      updatedCount: 1,
      failedCount: 0,
    })
  );
  // The 101st result must never be consumed once the 100-batch cap is reached.
  partialResults.push(syncResult('success', { syncLogId: LOG_2 }));

  const { manager, calls } = createSequenceManager({ results: partialResults });

  assert.equal(manager.start().accepted, true);
  await manager.waitForCompletion();

  const job = manager.getSnapshot();
  assert.equal(job.status, 'paused');
  assert.equal(job.stopReason, 'BATCH_LIMIT_REACHED');
  assert.equal(job.errorCode, null);
  assert.equal(job.batchesCompleted, 100);
  assert.equal(job.maxBatches, 100);
  assert.equal(job.maxPagesPerBatch, 5);
  assert.equal(job.batchDelayMs, 1_500);
  assert.equal(job.pagesFetched, 100);
  assert.equal(job.fetchedCount, 400);
  assert.equal(job.insertedCount, 300);
  assert.equal(job.updatedCount, 100);
  assert.equal(job.failedCount, 0);
  assert.equal(job.lastSyncLogId, LOG_1);
  assert.equal(job.lastBatchStatus, 'partial');

  assert.equal(calls.run.length, 100);
  assert.equal(calls.readiness, 100);
  assert.equal(calls.delay.length, 99);
  assert.deepEqual(new Set(calls.delay), new Set([1_500]));
});

function makeRealSyncHarness({ pageCount, maxPages = 1 } = {}) {
  const state = {
    checkpoint: null,
    logs: new Map(),
    logSequence: 0,
    posts: new Map(),
    events: [],
    delays: [],
    locksAcquired: 0,
    locksReleased: 0,
  };
  const continuation = (index) =>
    `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-${index}`;
  const pages = Array.from({ length: pageCount }, (_, index) => ({
    posts: [{ id: `post-${index + 1}`, message: `page ${index + 1}`, created_time: '2026-12-20T03:00:00Z' }],
    nextContinuationUrl: index + 1 < pageCount ? continuation(index + 1) : null,
  }));
  let clock = 0;
  const now = () => new Date(Date.UTC(2026, 11, 29, 0, 0, clock++)).toISOString();

  const makeClient = () => ({
    async query(sql) {
      const statement = String(sql).trim();
      if (statement.startsWith('SELECT pg_try_advisory_lock')) {
        state.locksAcquired += 1;
        return { rows: [{ acquired: true }], rowCount: 1 };
      }
      if (statement.startsWith('SELECT pg_advisory_unlock')) {
        state.locksReleased += 1;
        return { rows: [{ released: true }], rowCount: 1 };
      }
      if (statement === 'BEGIN' || statement === 'COMMIT' || statement === 'ROLLBACK') {
        return { rows: [], rowCount: null };
      }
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

  const config = makeConfig({ maxPages });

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
    maxBatches: extra.maxBatches,
    batchDelayMs: extra.batchDelayMs,
  });
  return { manager, readinessCalls };
}

test('integration: multiple pages per batch with a fake Graph client aggregate counters across batches', async () => {
  const harness = makeRealSyncHarness({ pageCount: 7, maxPages: 2 });
  const { manager, readinessCalls } = makeRealManager(harness);

  manager.start();
  await manager.waitForCompletion();
  const job = manager.getSnapshot();

  assert.equal(job.status, 'completed');
  assert.equal(job.stopReason, 'COMPLETED');
  assert.equal(job.errorCode, null);
  assert.equal(job.batchesCompleted, 4);
  assert.equal(job.maxBatches, 100);
  assert.equal(job.maxPagesPerBatch, 2);
  assert.equal(job.batchDelayMs, 1_500);
  assert.equal(job.pagesFetched, 7);
  assert.equal(job.fetchedCount, 7);
  assert.equal(job.insertedCount, 7);
  assert.equal(job.updatedCount, 0);
  assert.equal(job.failedCount, 0);
  assert.equal(readinessCalls.count, 4);
  assert.equal(harness.state.posts.size, 7);
  assert.equal(harness.state.checkpoint, null);
  assert.equal(harness.state.locksAcquired, 4);
  assert.equal(harness.state.locksReleased, 4);
  assert.deepEqual(harness.state.delays, [1_500, 1_500, 1_500]);

  const fetches = harness.state.events
    .filter((event) => event[0] === 'meta-fetch')
    .map((event) => event[1]);
  assert.equal(fetches.length, 7);
  assert.equal(fetches[0], null);
  assert.equal(
    fetches[6],
    `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-6`
  );
  const logStatuses = [...harness.state.logs.values()].map((row) => row.status);
  assert.deepEqual(logStatuses, ['partial', 'partial', 'partial', 'success']);
  assert.equal(JSON.stringify(job).includes(FAKE_TOKEN), false);
  assert.equal(JSON.stringify(job).includes('graph.facebook.com'), false);
});

test('integration: 100-batch cap pauses with continuation, then Sync Now resumes from checkpoint and completes', async () => {
  const harness = makeRealSyncHarness({ pageCount: 105, maxPages: 1 });
  const { manager } = makeRealManager(harness);

  manager.start();
  await manager.waitForCompletion();
  const pausedJob = manager.getSnapshot();

  assert.equal(pausedJob.status, 'paused');
  assert.equal(pausedJob.stopReason, 'BATCH_LIMIT_REACHED');
  assert.equal(pausedJob.errorCode, null);
  assert.equal(pausedJob.batchesCompleted, 100);
  assert.equal(pausedJob.maxBatches, 100);
  assert.equal(pausedJob.maxPagesPerBatch, 1);
  assert.equal(pausedJob.pagesFetched, 100);
  assert.equal(pausedJob.fetchedCount, 100);
  assert.equal(pausedJob.insertedCount, 100);
  assert.equal(pausedJob.updatedCount, 0);
  assert.equal(pausedJob.failedCount, 0);
  assert.equal(harness.state.posts.size, 100);
  assert.equal(harness.state.checkpoint?.pageOrdinal, 101);
  assert.equal(
    harness.state.checkpoint?.continuationUrl,
    `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-100`
  );
  assert.equal(harness.state.delays.length, 99);
  assert.equal(harness.state.locksAcquired, 100);
  assert.equal(harness.state.locksReleased, 100);
  assert.equal(
    harness.state.events.filter((event) => event[0] === 'meta-fetch').length,
    100
  );

  // Pressing Sync Now again starts a new job and resumes from the saved checkpoint.
  const resumed = manager.start();
  assert.equal(resumed.accepted, true);
  assert.equal(resumed.job.maxBatches, 100);
  await manager.waitForCompletion();
  const resumedJob = manager.getSnapshot();

  assert.equal(resumedJob.status, 'completed');
  assert.equal(resumedJob.stopReason, 'COMPLETED');
  assert.equal(resumedJob.batchesCompleted, 5);
  assert.equal(resumedJob.maxBatches, 100);
  assert.equal(resumedJob.pagesFetched, 5);
  assert.equal(resumedJob.fetchedCount, 5);
  assert.equal(resumedJob.insertedCount, 5);
  assert.equal(resumedJob.failedCount, 0);
  assert.equal(harness.state.posts.size, 105);
  assert.equal(harness.state.checkpoint, null);
  assert.equal(harness.state.locksAcquired, 105);
  assert.equal(harness.state.locksReleased, 105);

  const fetches = harness.state.events
    .filter((event) => event[0] === 'meta-fetch')
    .map((event) => event[1]);
  assert.equal(fetches.length, 105);
  assert.equal(fetches[0], null);
  assert.equal(
    fetches[100],
    `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-100`
  );
  assert.equal(
    fetches[104],
    `https://graph.facebook.com/v27.0/${TARGET_PAGE}/published_posts?after=cursor-104`
  );
  assert.equal(new Set(fetches).size, 105);
  const logStatuses = [...harness.state.logs.values()].map((row) => row.status);
  assert.equal(logStatuses.filter((status) => status === 'partial').length, 104);
  assert.equal(logStatuses.filter((status) => status === 'success').length, 1);
});

test('pause and cancel still work with the 100-batch default capacity', async (t) => {
  await t.test('pause waits for the current batch and resumes in a new job', async () => {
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
    assert.equal(job.maxBatches, 100);
    assert.equal(job.pauseRequested, true);
    assert.equal(calls.run.length, 1);
    assert.deepEqual(calls.delay, [1_500]);

    const resumed = manager.start();
    assert.equal(resumed.accepted, true);
    assert.equal(resumed.job.maxBatches, 100);
    await manager.waitForCompletion();
    job = manager.getSnapshot();
    assert.equal(job.status, 'completed');
    assert.equal(job.stopReason, 'COMPLETED');
    assert.equal(job.batchesCompleted, 2);
    assert.equal(job.insertedCount, 3);
    assert.equal(calls.run.length, 3);
    assert.deepEqual(calls.delay, [1_500, 1_500]);
  });

  await t.test('cancel aborts the active batch and stops as cancelled', async () => {
    const { manager, calls } = createSequenceManager({
      results: [
        (signal) => new Promise((resolve) => {
          signal.addEventListener('abort', () => {
            resolve(syncResult('failed', {
              pagesFetched: 0,
              fetchedCount: 0,
              insertedCount: 0,
              errorCode: 'SYNC_OPERATION_FAILED',
            }));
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
    assert.equal(job.maxBatches, 100);
    assert.equal(calls.run[0].aborted, true);
    assert.equal(calls.run.length, 1);
    assert.equal(calls.delay.length, 0);
  });
});

test('errors and readiness blockers stop the job immediately before reaching the 100-batch cap', async (t) => {
  await t.test('readiness blocker on the second batch stops before calling SyncService again', async () => {
    const { manager, calls } = createSequenceManager({
      results: [
        syncResult('partial', { syncLogId: LOG_1, insertedCount: 2 }),
        syncResult('success', { syncLogId: LOG_2 }),
      ],
      readiness: (call) => (call === 1
        ? READY
        : {
            ...READY,
            status: 'incomplete',
            state: 'review-required',
            blockers: ['RUNNING_SYNC_LOG'],
          }),
    });

    manager.start();
    await manager.waitForCompletion();
    const job = manager.getSnapshot();
    assert.equal(job.status, 'failed');
    assert.equal(job.stopReason, 'READINESS_BLOCKED');
    assert.equal(job.errorCode, 'READINESS_RUNNING_SYNC_LOG');
    assert.equal(job.batchesCompleted, 1);
    assert.equal(job.maxBatches, 100);
    assert.equal(calls.run.length, 1);
    assert.equal(calls.readiness, 2);
    assert.equal(calls.delay.length, 1);
  });

  await t.test('partial batch with an error code fails without further batches', async () => {
    const { manager, calls } = createSequenceManager({
      results: [
        syncResult('partial', { syncLogId: LOG_1 }),
        syncResult('partial', { syncLogId: LOG_2, errorCode: 'META_API_ERROR_190' }),
        syncResult('success', { syncLogId: LOG_3 }),
      ],
    });

    manager.start();
    await manager.waitForCompletion();
    const job = manager.getSnapshot();
    assert.equal(job.status, 'failed');
    assert.equal(job.stopReason, 'SYNC_PARTIAL_WITH_ERROR');
    assert.equal(job.errorCode, 'META_API_ERROR_190');
    assert.equal(job.batchesCompleted, 2);
    assert.equal(job.maxBatches, 100);
    assert.equal(calls.run.length, 2);
    assert.equal(calls.delay.length, 1);
  });
});

test('ManualSyncPanel shows live Batch x/maxBatches progress, fetched posts, and paused resume guidance without hardcoded limits', async () => {
  const panel = await readFile(path.join(root, 'src/components/ManualSyncPanel.tsx'), 'utf8');

  assert.match(panel, /job\.batchesCompleted/);
  assert.match(panel, /job\.maxBatches/);
  assert.match(panel, /job\.fetchedCount/);
  assert.match(panel, /Batch \{formatCount\(job\.batchesCompleted\)\}\/\{formatCount\(job\.maxBatches\)\}/);
  assert.match(panel, /Posts ที่ดึงได้/);
  assert.match(panel, /BATCH_LIMIT_REACHED/);
  assert.match(panel, /กด <span className="font-semibold">Sync Now<\/span> เพื่อ Resume/);
  assert.equal(/maxBatches\s*[:=]\s*(20|100)\b/.test(panel), false);
  assert.equal(/batchesCompleted\)\}\s*\/\s*(20|100)\b/.test(panel), false);
  assert.match(panel, /disabled=\{isRunning \|\| action !== null\}/);

  const managerSource = await readFile(
    path.join(root, 'server/src/sync/manualSyncManager.ts'),
    'utf8'
  );
  assert.match(managerSource, /MANUAL_SYNC_MAX_BATCHES_LIMIT = 100/);
  assert.match(managerSource, /maxBatches: MANUAL_SYNC_MAX_BATCHES_LIMIT/);
  assert.match(managerSource, /batchDelayMs: 1_500/);
  assert.equal(/maxBatches:\s*20\b/.test(managerSource), false);
});
