import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import nodeCron from 'node-cron';
import {
  SCHEDULER_DEFAULTS,
  SCHEDULER_STALE_TICK_TOLERANCE_MS,
  SchedulerConfigError,
  loadSchedulerConfig,
} from '../server/src/sync/schedulerConfig.ts';
import { runSyncReadinessCheck } from '../server/src/sync/syncReadinessCheck.ts';
import {
  NodeCronTimer,
  SyncScheduler,
  isReadinessAllowed,
} from '../server/src/sync/syncScheduler.ts';
import { shutdownBackend } from '../server/src/backendLifecycle.ts';

const TARGET_PAGE = '123456789012345';
const INTERNAL_PAGE = '11111111-1111-4111-8111-111111111111';
const LATEST_RUN = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const OLDER_RUN = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const GRAPH_VERSION = 'v24.0';
const FAKE_TOKEN = 'fake-scheduler-secret-token';
const CURSOR_MARKER = 'cursor-secret-value';
const CHECKPOINT_FILE = '.facebook-sync-checkpoint.json';
const BASE_SCHEDULED_TIME = new Date('2026-12-28T19:00:00.000Z');
const READY_RESULT = Object.freeze({
  status: 'verified',
  state: 'resumable-local',
  runningLogs: 0,
  partialLogs: 2,
  failedLogs: 1,
  latestPartialLogId: LATEST_RUN,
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
    ...loadSchedulerConfig({ SYNC_SCHEDULER_ENABLED: 'true' }),
    ...overrides,
  };
}

function syncResult(overrides = {}) {
  return {
    status: 'success',
    pagesFetched: 1,
    fetchedCount: 2,
    insertedCount: 2,
    updatedCount: 0,
    failedCount: 0,
    ...overrides,
  };
}

function blockedResult(blockers = ['RUNNING_SYNC_LOG'], overrides = {}) {
  return {
    ...READY_RESULT,
    status: 'incomplete',
    state: 'review-required',
    blockers,
    ...overrides,
  };
}

function validTick(offsetMs = 1000) {
  return {
    scheduledAt: BASE_SCHEDULED_TIME,
    triggeredAt: new Date(BASE_SCHEDULED_TIME.getTime() + offsetMs),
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

function createFakeTimer(nextRun = new Date('2026-12-29T19:00:00.000Z')) {
  const calls = [];
  const handles = [];
  const timer = {
    schedule(input) {
      const handle = {
        stopCalls: 0,
        destroyCalls: 0,
        stop() {
          handle.stopCalls += 1;
        },
        destroy() {
          handle.destroyCalls += 1;
        },
        getNextRun() {
          return nextRun;
        },
      };
      calls.push(input);
      handles.push(handle);
      return handle;
    },
  };
  return {
    timer,
    calls,
    handles,
    get handle() {
      return handles[0];
    },
    async tick(tick = validTick(), index = 0) {
      const input = calls[index];
      assert.ok(input, 'scheduler timer was not armed');
      return input.onTick(tick);
    },
  };
}

function createFakeTimeout() {
  const scheduled = [];
  let cancelCalls = 0;
  return {
    scheduled,
    schedule(callback, milliseconds) {
      const entry = { callback, milliseconds, cancelled: false };
      scheduled.push(entry);
      return () => {
        if (entry.cancelled) return;
        entry.cancelled = true;
        cancelCalls += 1;
      };
    },
    fire(index = 0) {
      const entry = scheduled[index];
      assert.ok(entry, 'timeout was not scheduled');
      if (!entry.cancelled) entry.callback();
    },
    get cancelCalls() {
      return cancelCalls;
    },
  };
}

function createFakeService(handler = async () => syncResult()) {
  const runCalls = [];
  const service = {
    runCalls,
    async run(signal) {
      runCalls.push(signal);
      return handler(signal, runCalls.length);
    },
  };
  return service;
}

function buildScheduler(overrides = {}) {
  const timer = overrides.timer ?? createFakeTimer();
  const timeout = overrides.timeout ?? createFakeTimeout();
  const events = [];
  const defaultService = overrides.defaultService ?? createFakeService();
  let readinessCalls = 0;
  let serviceFactoryCalls = 0;
  const readinessHandler = overrides.checkReadiness ?? (async () => READY_RESULT);
  const serviceHandler = overrides.createService ?? (() => defaultService);

  const scheduler = new SyncScheduler({
    config: overrides.config ?? makeConfig(),
    checkReadiness: async () => {
      readinessCalls += 1;
      return readinessHandler(readinessCalls);
    },
    createService: async () => {
      serviceFactoryCalls += 1;
      return serviceHandler(serviceFactoryCalls);
    },
    timer: timer.timer,
    writeEvent: (event) => events.push(event),
    scheduleTimeout: timeout.schedule,
    ...(overrides.now ? { now: overrides.now } : {}),
  });

  return {
    scheduler,
    timer,
    timeout,
    events,
    defaultService,
    getReadinessCalls: () => readinessCalls,
    getServiceFactoryCalls: () => serviceFactoryCalls,
  };
}

function partialRow(runId = LATEST_RUN, overrides = {}) {
  return {
    id: runId,
    page_id: INTERNAL_PAGE,
    status: 'partial',
    fetched_count: '2',
    inserted_count: '2',
    updated_count: '0',
    failed_count: '0',
    started_at: '2026-12-28T09:50:00.000Z',
    completed_at: '2026-12-28T10:00:00.000Z',
    ...overrides,
  };
}

function validCheckpoint(overrides = {}) {
  return {
    formatVersion: 1,
    pageId: TARGET_PAGE,
    graphApiVersion: GRAPH_VERSION,
    syncRunId: LATEST_RUN,
    pageOrdinal: 2,
    continuationUrl: `https://graph.facebook.com/${GRAPH_VERSION}/${TARGET_PAGE}/published_posts?after=${CURSOR_MARKER}`,
    updatedAt: '2026-12-28T10:00:00.000Z',
    ...overrides,
  };
}

function readinessConfig(checkpointPath) {
  return {
    pageId: TARGET_PAGE,
    graphApiVersion: GRAPH_VERSION,
    pageAccessToken: FAKE_TOKEN,
    pageSize: 50,
    maxPages: 5,
    retryCount: 2,
    checkpointPath,
  };
}

function createReadinessHarness(options = {}) {
  const pageRows = options.pageRows ?? [
    { id: INTERNAL_PAGE, external_page_id: TARGET_PAGE, is_active: true },
  ];
  const partialRows = options.partialRows ?? [partialRow()];
  const countsRow = options.countsRow ?? { running_count: '0', failed_count: '1' };
  const queries = [];
  const releases = [];
  let connectCalls = 0;
  let endCalls = 0;

  const client = {
    async query(text, values) {
      const trimmed = text.trim();
      queries.push({ text, values });
      if (trimmed === 'BEGIN TRANSACTION READ ONLY') return { rows: [], rowCount: null };
      if (trimmed === 'ROLLBACK') {
        if (options.rollbackError) throw new Error('raw rollback secret');
        return { rows: [], rowCount: null };
      }
      if (trimmed.startsWith('SELECT id, external_page_id, is_active')) {
        return { rows: pageRows, rowCount: pageRows.length };
      }
      if (text.includes("count(*) FILTER (WHERE status = 'running')")) {
        if (options.failCounts) throw new Error('raw database secret https://private.invalid');
        return { rows: [countsRow], rowCount: 1 };
      }
      if (text.includes("WHERE status = 'partial'")) {
        return { rows: partialRows, rowCount: partialRows.length };
      }
      throw new Error('unexpected mock SQL');
    },
    release(error) {
      releases.push(error);
      if (options.releaseError) throw new Error('raw release secret');
    },
  };

  const pool = {
    async connect() {
      connectCalls += 1;
      if (options.connectError) throw new Error('raw connect secret');
      return client;
    },
    async end() {
      endCalls += 1;
      throw new Error('pool.end must never be called by runtime readiness');
    },
  };

  return {
    pool,
    client,
    queries,
    releases,
    get connectCalls() { return connectCalls; },
    get endCalls() { return endCalls; },
  };
}

async function makeTempDir(t) {
  const directory = await mkdtemp(path.join(tmpdir(), 'phase-5-8-2-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

async function writeCheckpoint(directory, checkpoint) {
  await writeFile(
    path.join(directory, CHECKPOINT_FILE),
    typeof checkpoint === 'string' ? checkpoint : JSON.stringify(checkpoint, null, 2),
    'utf8'
  );
}

async function checkpointFingerprint(directory) {
  const entries = (await readdir(directory)).sort();
  const filePath = path.join(directory, CHECKPOINT_FILE);
  const [content, info] = await Promise.all([
    readFile(filePath, 'utf8'),
    stat(filePath),
  ]);
  return { entries, content, size: info.size, mtimeMs: info.mtimeMs };
}

test('scheduler configuration defaults are disabled and use 02:00 Asia/Bangkok', () => {
  const config = loadSchedulerConfig({});
  assert.deepEqual(config, {
    enabled: false,
    cronExpression: '0 2 * * *',
    timeZone: 'Asia/Bangkok',
    runTimeoutMs: 300000,
    maxConsecutiveFailures: 3,
    shutdownGraceMs: 30000,
  });
  assert.equal(SCHEDULER_DEFAULTS.enabled, false);
  assert.equal(SCHEDULER_DEFAULTS.cronExpression, '0 2 * * *');
  assert.equal(SCHEDULER_DEFAULTS.timeZone, 'Asia/Bangkok');
  assert.equal(SCHEDULER_STALE_TICK_TOLERANCE_MS, 60000);
});

test('scheduler configuration validates custom values and normalizes cron spacing', () => {
  const config = loadSchedulerConfig({
    SYNC_SCHEDULER_ENABLED: ' TRUE ',
    SYNC_SCHEDULE_CRON: '  0   2   *   *   1  ',
    SYNC_SCHEDULE_TIMEZONE: 'UTC',
    SYNC_RUN_TIMEOUT_MS: '60000',
    SYNC_SCHEDULER_MAX_CONSECUTIVE_FAILURES: '10',
    SYNC_SCHEDULER_SHUTDOWN_GRACE_MS: '120000',
  });
  assert.deepEqual(config, {
    enabled: true,
    cronExpression: '0 2 * * 1',
    timeZone: 'UTC',
    runTimeoutMs: 60000,
    maxConsecutiveFailures: 10,
    shutdownGraceMs: 120000,
  });
});

test('invalid scheduler configuration fails closed with safe fixed codes only', () => {
  const cases = [
    [{ SYNC_SCHEDULER_ENABLED: 'yes' }, 'INVALID_SCHEDULER_ENABLED'],
    [{ SYNC_SCHEDULE_CRON: '0 0 2 * * *' }, 'INVALID_SCHEDULER_CRON'],
    [{ SYNC_SCHEDULE_CRON: '@daily' }, 'INVALID_SCHEDULER_CRON'],
    [{ SYNC_SCHEDULE_CRON: 'not a cron' }, 'INVALID_SCHEDULER_CRON'],
    [{ SYNC_SCHEDULE_TIMEZONE: 'Mars/Olympus' }, 'INVALID_SCHEDULER_TIMEZONE'],
    [{ SYNC_RUN_TIMEOUT_MS: '59999' }, 'INVALID_SCHEDULER_RUN_TIMEOUT'],
    [{ SYNC_RUN_TIMEOUT_MS: '60000.5' }, 'INVALID_SCHEDULER_RUN_TIMEOUT'],
    [{ SYNC_SCHEDULER_MAX_CONSECUTIVE_FAILURES: '0' }, 'INVALID_SCHEDULER_FAILURE_THRESHOLD'],
    [{ SYNC_SCHEDULER_MAX_CONSECUTIVE_FAILURES: '11' }, 'INVALID_SCHEDULER_FAILURE_THRESHOLD'],
    [{ SYNC_SCHEDULER_SHUTDOWN_GRACE_MS: '4999' }, 'INVALID_SCHEDULER_SHUTDOWN_GRACE'],
    [{ SYNC_SCHEDULER_SHUTDOWN_GRACE_MS: 'secret-value' }, 'INVALID_SCHEDULER_SHUTDOWN_GRACE'],
  ];
  for (const [environment, expectedCode] of cases) {
    assert.throws(() => loadSchedulerConfig(environment), (error) => {
      assert.ok(error instanceof SchedulerConfigError);
      assert.equal(error.code, expectedCode);
      assert.equal(error.message, expectedCode);
      const serialized = JSON.stringify({ code: error.code, message: error.message });
      assert.equal(serialized.includes('secret-value'), false);
      return true;
    });
  }
});

test('runtime readiness uses one read-only transaction and non-mutating checkpoint inspection', async (t) => {
  const directory = await makeTempDir(t);
  await writeCheckpoint(directory, validCheckpoint());
  const before = await checkpointFingerprint(directory);
  const harness = createReadinessHarness();
  const config = readinessConfig(directory);

  const result = await runSyncReadinessCheck(harness.pool, config);

  assert.equal(result.status, 'verified');
  assert.equal(result.state, 'resumable-local');
  assert.equal(result.runningLogs, 0);
  assert.equal(result.partialLogs, 1);
  assert.equal(result.failedLogs, 1);
  assert.equal(result.latestPartialLogId, LATEST_RUN);
  assert.equal(result.checkpoint.status, 'valid');
  assert.equal(result.checkpoint.matchesLatestPartial, true);
  assert.equal(result.checkpoint.schemaValid, true);
  assert.equal(result.checkpoint.continuationValid, true);
  assert.equal(result.checkpoint.credentialsAbsent, true);
  assert.equal(result.externalValidation, 'not-checked');
  assert.deepEqual(result.blockers, []);

  assert.equal(harness.connectCalls, 1);
  assert.equal(harness.endCalls, 0);
  assert.equal(harness.releases.length, 1);
  assert.equal(harness.releases[0], undefined);
  assert.equal(harness.queries.length, 5);
  assert.equal(harness.queries[0].text.trim(), 'BEGIN TRANSACTION READ ONLY');
  assert.equal(harness.queries[4].text.trim(), 'ROLLBACK');
  for (const entry of harness.queries.slice(1, 4)) {
    assert.match(entry.text.trim(), /^SELECT\b/);
  }
  const sql = harness.queries.map((entry) => entry.text).join('\n');
  assert.equal(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|TRUNCATE|COMMIT)\b/i.test(sql), false);
  assert.equal(sql.includes('error_message'), false);
  assert.equal(harness.queries[1].values[0], TARGET_PAGE);

  const after = await checkpointFingerprint(directory);
  assert.deepEqual(after, before);
  assert.deepEqual(after.entries, [CHECKPOINT_FILE]);
  const output = JSON.stringify(result);
  assert.equal(output.includes(FAKE_TOKEN), false);
  assert.equal(output.includes(CURSOR_MARKER), false);
  assert.equal(output.includes('graph.facebook.com'), false);
  assert.equal(output.includes(directory), false);
});

test('runtime readiness accepts clear state without checkpoint or sync logs', async (t) => {
  const directory = await makeTempDir(t);
  const harness = createReadinessHarness({
    partialRows: [],
    countsRow: { running_count: '0', failed_count: '0' },
  });
  const result = await runSyncReadinessCheck(harness.pool, readinessConfig(directory));
  assert.equal(result.status, 'verified');
  assert.equal(result.state, 'clear');
  assert.equal(result.checkpoint.status, 'absent');
  assert.deepEqual(result.blockers, []);
  assert.equal(harness.endCalls, 0);
  assert.equal(harness.releases.length, 1);
});

test('runtime readiness detects partial without checkpoint and running log blockers', async (t) => {
  const directory = await makeTempDir(t);
  const missingCheckpoint = await runSyncReadinessCheck(
    createReadinessHarness().pool,
    readinessConfig(directory)
  );
  assert.equal(missingCheckpoint.status, 'incomplete');
  assert.equal(missingCheckpoint.state, 'review-required');
  assert.ok(missingCheckpoint.blockers.includes('PARTIAL_WITHOUT_CHECKPOINT'));

  await writeCheckpoint(directory, validCheckpoint());
  const running = await runSyncReadinessCheck(
    createReadinessHarness({ countsRow: { running_count: '1', failed_count: '0' } }).pool,
    readinessConfig(directory)
  );
  assert.equal(running.status, 'incomplete');
  assert.equal(running.state, 'review-required');
  assert.ok(running.blockers.includes('RUNNING_SYNC_LOG'));
});

test('runtime readiness keeps corrupt checkpoint unchanged and never quarantines it', async (t) => {
  const directory = await makeTempDir(t);
  const corrupt = '{this is not valid json';
  await writeCheckpoint(directory, corrupt);
  const before = await checkpointFingerprint(directory);
  const harness = createReadinessHarness({ partialRows: [], countsRow: { running_count: '0', failed_count: '0' } });

  const result = await runSyncReadinessCheck(harness.pool, readinessConfig(directory));

  assert.equal(result.status, 'incomplete');
  assert.equal(result.state, 'review-required');
  assert.ok(result.blockers.includes('CHECKPOINT_INVALID'));
  assert.equal(result.checkpoint.status, 'invalid');
  assert.deepEqual(await checkpointFingerprint(directory), before);
  assert.deepEqual((await readdir(directory)), [CHECKPOINT_FILE]);
  assert.equal(harness.endCalls, 0);
  assert.equal(harness.releases.length, 1);
});

test('runtime readiness rejects checkpoint run mismatch and invalid Page/API metadata without leaking content', async (t) => {
  const directory = await makeTempDir(t);
  await writeCheckpoint(directory, validCheckpoint({ syncRunId: OLDER_RUN }));
  const harness = createReadinessHarness();
  const result = await runSyncReadinessCheck(harness.pool, readinessConfig(directory));
  assert.equal(result.status, 'incomplete');
  assert.ok(result.blockers.includes('CHECKPOINT_LATEST_PARTIAL_MISMATCH'));

  await writeCheckpoint(directory, validCheckpoint({ pageId: '999999999999999' }));
  const pageMismatch = await runSyncReadinessCheck(harness.pool, readinessConfig(directory));
  assert.ok(pageMismatch.blockers.includes('CHECKPOINT_PAGE_MISMATCH'));
  assert.equal(JSON.stringify(pageMismatch).includes(CURSOR_MARKER), false);
});

test('runtime readiness fails closed for unavailable target page, query failure, rollback failure, and release failure', async (t) => {
  const directory = await makeTempDir(t);
  const config = readinessConfig(directory);

  const inactiveHarness = createReadinessHarness({
    pageRows: [{ id: INTERNAL_PAGE, external_page_id: TARGET_PAGE, is_active: false }],
  });
  const inactive = await runSyncReadinessCheck(inactiveHarness.pool, config);
  assert.equal(inactive.status, 'incomplete');
  assert.equal(inactive.state, 'not-checked');
  assert.ok(inactive.blockers.includes('READINESS_CONFIGURATION_UNAVAILABLE'));
  assert.equal(inactiveHarness.queries.length, 3);
  assert.equal(inactiveHarness.queries[0].text.trim(), 'BEGIN TRANSACTION READ ONLY');
  assert.equal(inactiveHarness.queries[2].text.trim(), 'ROLLBACK');
  assert.equal(inactiveHarness.releases.length, 1);

  const connectFailure = createReadinessHarness({ connectError: true });
  const connected = await runSyncReadinessCheck(connectFailure.pool, config);
  assert.equal(connected.status, 'incomplete');
  assert.equal(connected.state, 'not-checked');
  assert.equal(connectFailure.releases.length, 0);

  const queryFailure = createReadinessHarness({ failCounts: true });
  await writeCheckpoint(directory, validCheckpoint());
  const queryResult = await runSyncReadinessCheck(queryFailure.pool, config);
  assert.equal(queryResult.status, 'incomplete');
  assert.equal(queryResult.state, 'not-checked');
  assert.ok(queryResult.blockers.includes('SYNC_LOGS_UNAVAILABLE'));
  assert.equal(JSON.stringify(queryResult).includes('raw database secret'), false);
  assert.equal(JSON.stringify(queryResult).includes('private.invalid'), false);
  assert.equal(queryFailure.releases.length, 1);
  assert.equal(queryFailure.releases[0], undefined);

  const rollbackFailure = createReadinessHarness({ rollbackError: true });
  const rollbackResult = await runSyncReadinessCheck(rollbackFailure.pool, config);
  assert.equal(rollbackResult.status, 'incomplete');
  assert.equal(rollbackResult.state, 'not-checked');
  assert.equal(rollbackFailure.releases.length, 1);
  assert.ok(rollbackFailure.releases[0] instanceof Error);

  const releaseFailure = createReadinessHarness({ releaseError: true });
  const releaseResult = await runSyncReadinessCheck(releaseFailure.pool, config);
  assert.equal(releaseResult.status, 'incomplete');
  assert.equal(releaseResult.state, 'not-checked');
  assert.equal(releaseFailure.endCalls, 0);
});

test('runtime readiness fails closed on malformed sync snapshot data', async (t) => {
  const directory = await makeTempDir(t);
  await writeCheckpoint(directory, validCheckpoint());
  const malformed = await runSyncReadinessCheck(
    createReadinessHarness({ countsRow: { running_count: 'not-a-count', failed_count: '0' } }).pool,
    readinessConfig(directory)
  );
  assert.equal(malformed.status, 'incomplete');
  assert.equal(malformed.state, 'not-checked');
  assert.ok(malformed.blockers.includes('SYNC_LOGS_MALFORMED'));
});

test('scheduler is disabled by default and starts no service, timer, or readiness check', async () => {
  const config = loadSchedulerConfig({});
  const timer = createFakeTimer();
  const timeout = createFakeTimeout();
  const events = [];
  let readinessCalls = 0;
  let serviceCalls = 0;
  const scheduler = new SyncScheduler({
    config,
    checkReadiness: async () => {
      readinessCalls += 1;
      return READY_RESULT;
    },
    createService: () => {
      serviceCalls += 1;
      return createFakeService();
    },
    timer: timer.timer,
    writeEvent: (event) => events.push(event),
    scheduleTimeout: timeout.schedule,
  });

  assert.equal(scheduler.getState(), 'disabled');
  assert.equal(await scheduler.start(), false);
  assert.equal(scheduler.getState(), 'disabled');
  assert.equal(readinessCalls, 0);
  assert.equal(serviceCalls, 0);
  assert.equal(timer.calls.length, 0);
  assert.equal(events.length, 0);
  await scheduler.stop({ abort: true });
  assert.equal(scheduler.getState(), 'stopped');
  assert.equal(timer.calls.length, 0);
});

test('scheduler startup is blocked unless readiness is verified clear or resumable-local', async () => {
  for (const [state, status, blockers] of [
    ['review-required', 'incomplete', ['RUNNING_SYNC_LOG']],
    ['review-required', 'incomplete', ['CHECKPOINT_INVALID', 'CHECKPOINT_PAGE_MISMATCH']],
    ['not-checked', 'incomplete', ['SYNC_LOGS_UNAVAILABLE', 'CHECKPOINT_NOT_CHECKED']],
    ['clear', 'incomplete', ['SYNC_LOGS_MALFORMED']],
    ['resumable-local', 'incomplete', ['MALFORMED_PARTIAL_LOG']],
  ]) {
    const readiness = { ...READY_RESULT, state, status, blockers };
    assert.equal(isReadinessAllowed(readiness), false);
    const { scheduler, timer, events, getServiceFactoryCalls } = buildScheduler({
      checkReadiness: async () => readiness,
    });
    const started = await scheduler.start();
    assert.equal(started, false);
    assert.equal(scheduler.getState(), 'stopped');
    assert.equal(timer.calls.length, 0);
    assert.equal(getServiceFactoryCalls(), 0);
    assert.equal(events.some((event) => event.event === 'SCHEDULER_STARTUP_BLOCKED'), true);
    const blockedEvent = events.find((event) => event.event === 'SCHEDULER_STARTUP_BLOCKED');
    assert.equal(blockedEvent.state, state);
    assert.equal(blockedEvent.status, status);
    assert.deepEqual(blockedEvent.blockers, blockers);
    assert.equal(blockedEvent.externalValidation, 'not-checked');
  }
  assert.equal(isReadinessAllowed(READY_RESULT), true);
  assert.equal(isReadinessAllowed({ ...READY_RESULT, state: 'clear', partialLogs: 0, failedLogs: 0 }), true);
});

test('scheduler startup readiness failure is sanitized and never arms a timer', async () => {
  const secret = 'STARTUP_SECRET_TOKEN_https://private.invalid';
  const { scheduler, timer, events, getServiceFactoryCalls } = buildScheduler({
    checkReadiness: async () => {
      throw new Error(`database exploded ${secret}`);
    },
  });
  assert.equal(await scheduler.start(), false);
  assert.equal(scheduler.getState(), 'stopped');
  assert.equal(timer.calls.length, 0);
  assert.equal(getServiceFactoryCalls(), 0);
  const serialized = JSON.stringify(events);
  assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes('database exploded'), false);
  assert.equal(events[0].event, 'SCHEDULER_STARTUP_FAILED');
  assert.equal(events[0].errorCode, 'SCHEDULER_READINESS_CHECK_FAILED');
});

test('scheduler arms after verified startup readiness without an immediate run or service construction', async () => {
  const { scheduler, timer, events, getReadinessCalls, getServiceFactoryCalls } = buildScheduler();
  assert.equal(await scheduler.start(), true);
  assert.equal(scheduler.getState(), 'running');
  assert.equal(scheduler.isArmed(), true);
  assert.equal(getReadinessCalls(), 1);
  assert.equal(getServiceFactoryCalls(), 0);
  assert.equal(timer.calls.length, 1);
  assert.equal(timer.calls[0].expression, '0 2 * * *');
  assert.equal(timer.calls[0].timeZone, 'Asia/Bangkok');
  assert.equal(timer.handle.stopCalls, 0);
  assert.equal(events.length, 1);
  assert.equal(events[0].event, 'SCHEDULER_ARMED');
  assert.equal(events[0].nextRunAt, '2026-12-29T19:00:00.000Z');
  assert.equal(await scheduler.start(), false);
});

test('scheduler timer start failure is sanitized and leaves scheduler stopped', async () => {
  const secret = 'timer-start-secret';
  const timer = {
    schedule() {
      throw new Error(`timer failed ${secret}`);
    },
  };
  const { scheduler, events } = buildScheduler({ timer: { timer, calls: [], handles: [] } });
  assert.equal(await scheduler.start(), false);
  assert.equal(scheduler.getState(), 'stopped');
  assert.equal(JSON.stringify(events).includes(secret), false);
  assert.equal(events[0].event, 'SCHEDULER_TIMER_START_FAILED');
});

test('each tick rechecks readiness and blocks the run without Meta or service execution', async () => {
  let call = 0;
  const fake = createFakeService();
  const { scheduler, timer, events, getReadinessCalls } = buildScheduler({
    checkReadiness: async () => {
      call += 1;
      return call === 1 ? READY_RESULT : blockedResult(['RUNNING_SYNC_LOG', 'MALFORMED_PARTIAL_LOG']);
    },
    createService: () => fake,
  });
  assert.equal(await scheduler.start(), true);
  await timer.tick();
  assert.equal(getReadinessCalls(), 2);
  assert.equal(fake.runCalls.length, 0);
  assert.equal(scheduler.getState(), 'running');
  assert.equal(fake.runCalls.length, 0);
  const blocked = events.find((event) => event.event === 'SCHEDULER_RUN_BLOCKED');
  assert.ok(blocked);
  assert.equal(blocked.state, 'review-required');
  assert.deepEqual(blocked.blockers, ['RUNNING_SYNC_LOG', 'MALFORMED_PARTIAL_LOG']);
  assert.equal(blocked.runningLogs, 0);
});

test('accepted tick reuses one SyncService instance, passes AbortSignal, and logs only safe fields', async () => {
  const secret = 'RESULT_SECRET_https://private.invalid?token=hidden';
  const service = createFakeService(async () => ({
    ...syncResult({ status: 'success' }),
    errorCode: 'SHOULD_NOT_APPEAR_ON_SUCCESS',
    message: secret,
    url: secret,
    accessToken: secret,
    syncLogId: secret,
  }));
  const fake = buildScheduler({ createService: () => service });
  assert.equal(await fake.scheduler.start(), true);
  await fake.timer.tick();
  await fake.timer.tick();

  assert.equal(fake.getServiceFactoryCalls(), 1);
  assert.equal(service.runCalls.length, 2);
  assert.equal(service.runCalls.every((signal) => signal instanceof AbortSignal), true);
  assert.equal(fake.timeout.scheduled.length, 2);
  assert.equal(fake.timeout.scheduled.every((entry) => entry.milliseconds === 300000), true);
  assert.equal(fake.timeout.cancelCalls, 2);

  const completed = fake.events.filter((event) => event.event === 'SCHEDULER_RUN_COMPLETED');
  assert.equal(completed.length, 2);
  assert.deepEqual(completed[0], {
    event: 'SCHEDULER_RUN_COMPLETED',
    status: 'success',
    pagesFetched: 1,
    fetchedCount: 2,
    insertedCount: 2,
    updatedCount: 0,
    failedCount: 0,
    errorCode: 'SHOULD_NOT_APPEAR_ON_SUCCESS',
  });
  const serialized = JSON.stringify(fake.events);
  assert.equal(serialized.includes(secret), false);
  assert.equal(serialized.includes('message'), false);
  assert.equal(serialized.includes('syncLogId'), false);
  assert.equal(fake.scheduler.getConsecutiveFailures(), 0);
});

test('in-process overlap prevention skips a tick while a run is still pending', async () => {
  const deferred = createDeferred();
  const service = createFakeService(async () => deferred.promise);
  const fake = buildScheduler({ createService: () => service });
  assert.equal(await fake.scheduler.start(), true);

  const firstTick = fake.timer.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(service.runCalls.length, 1);

  await fake.timer.tick();
  assert.equal(service.runCalls.length, 1);
  assert.equal(fake.events.some((event) => event.event === 'SCHEDULER_TICK_SKIPPED_IN_FLIGHT'), true);

  deferred.resolve(syncResult());
  await firstTick;
  await fake.timer.tick();
  assert.equal(service.runCalls.length, 2);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(fake.events.filter((event) => event.event === 'SCHEDULER_RUN_COMPLETED').length, 2);
});

test('stale ticks are skipped and not backfilled, while a normal next tick can run', async () => {
  const service = createFakeService();
  const fake = buildScheduler({ createService: () => service });
  assert.equal(await fake.scheduler.start(), true);

  const stale = {
    scheduledAt: BASE_SCHEDULED_TIME,
    triggeredAt: new Date(BASE_SCHEDULED_TIME.getTime() + SCHEDULER_STALE_TICK_TOLERANCE_MS + 1),
  };
  await fake.timer.tick(stale);
  assert.equal(service.runCalls.length, 0);
  assert.equal(fake.getReadinessCalls(), 1);
  assert.equal(fake.events.filter((event) => event.event === 'SCHEDULER_STALE_TICK_SKIPPED').length, 1);

  await fake.timer.tick(validTick());
  assert.equal(service.runCalls.length, 1);
});

test('already_running is an informational skip that preserves the failure count and never retries', async () => {
  const service = createFakeService(async (_signal, call) => {
    if (call === 1) return syncResult({ status: 'failed', errorCode: 'META_API_ERROR_190' });
    if (call === 2) return syncResult({ status: 'already_running' });
    return syncResult();
  });
  const fake = buildScheduler({
    config: makeConfig({ maxConsecutiveFailures: 3 }),
    createService: () => service,
  });
  assert.equal(await fake.scheduler.start(), true);
  await fake.timer.tick();
  assert.equal(fake.scheduler.getConsecutiveFailures(), 1);
  await fake.timer.tick();
  assert.equal(fake.scheduler.getConsecutiveFailures(), 1);
  assert.equal(service.runCalls.length, 2);
  const already = fake.events.filter((event) => event.event === 'SCHEDULER_RUN_COMPLETED').at(-1);
  assert.equal(already.status, 'already_running');
  assert.equal(fake.scheduler.getState(), 'running');
});

test('clean partial progress resets consecutive failures while partial errors count as failures', async () => {
  const service = createFakeService(async (_signal, call) => {
    if (call === 1) return syncResult({ status: 'failed', errorCode: 'META_API_ERROR_190' });
    if (call === 2) return syncResult({ status: 'partial', errorCode: 'META_API_ERROR_1' });
    if (call === 3) return syncResult({ status: 'partial' });
    return syncResult();
  });
  const fake = buildScheduler({
    config: makeConfig({ maxConsecutiveFailures: 4 }),
    createService: () => service,
  });
  assert.equal(await fake.scheduler.start(), true);
  await fake.timer.tick();
  assert.equal(fake.scheduler.getConsecutiveFailures(), 1);
  await fake.timer.tick();
  assert.equal(fake.scheduler.getConsecutiveFailures(), 2);
  await fake.timer.tick();
  assert.equal(fake.scheduler.getConsecutiveFailures(), 0);
  await fake.timer.tick();
  assert.equal(fake.scheduler.getConsecutiveFailures(), 0);
  const completed = fake.events.filter((event) => event.event === 'SCHEDULER_RUN_COMPLETED');
  assert.equal(completed[1].errorCode, 'META_API_ERROR_1');
  assert.equal(completed[2].errorCode, undefined);
});

test('consecutive failures pause the scheduler and stop its timer without immediate retry', async () => {
  let serviceCalls = 0;
  const service = createFakeService(async () => {
    serviceCalls += 1;
    return syncResult({ status: 'failed', errorCode: 'META_API_ERROR_190' });
  });
  const fake = buildScheduler({
    config: makeConfig({ maxConsecutiveFailures: 2 }),
    createService: () => service,
  });
  assert.equal(await fake.scheduler.start(), true);
  await fake.timer.tick();
  assert.equal(fake.scheduler.getState(), 'running');
  assert.equal(fake.scheduler.getConsecutiveFailures(), 1);
  await fake.timer.tick();
  assert.equal(fake.scheduler.getState(), 'paused');
  assert.equal(fake.scheduler.getConsecutiveFailures(), 2);
  assert.equal(serviceCalls, 2);
  assert.equal(fake.timer.handle.stopCalls, 1);
  assert.equal(fake.timer.handle.destroyCalls, 1);
  assert.equal(fake.events.filter((event) => event.event === 'SCHEDULER_PAUSED_CONSECUTIVE_FAILURES').length, 1);

  await fake.timer.tick();
  assert.equal(serviceCalls, 2);
  await fake.scheduler.stop({ abort: true });
  assert.equal(fake.scheduler.getState(), 'stopped');
});

test('failed results with unsafe error codes and thrown service errors are sanitized', async () => {
  const secret = 'SERVICE_SECRET_https://private.invalid?access_token=hidden';
  const unsafe = createFakeService(async () => ({
    ...syncResult({ status: 'failed', failedCount: 1 }),
    errorCode: `unsafe ${secret}`,
    rawMessage: secret,
  }));
  const first = buildScheduler({
    config: makeConfig({ maxConsecutiveFailures: 1 }),
    createService: () => unsafe,
  });
  assert.equal(await first.scheduler.start(), true);
  await first.timer.tick();
  const completed = first.events.find((event) => event.event === 'SCHEDULER_RUN_COMPLETED');
  assert.equal(completed.errorCode, 'SYNC_OPERATION_FAILED');
  assert.equal(JSON.stringify(first.events).includes(secret), false);
  assert.equal(first.scheduler.getState(), 'paused');
  assert.equal(first.scheduler.getConsecutiveFailures(), 1);

  const thrown = createFakeService(async () => {
    throw new Error(`service exploded ${secret}`);
  });
  const second = buildScheduler({
    config: makeConfig({ maxConsecutiveFailures: 2 }),
    createService: () => thrown,
  });
  assert.equal(await second.scheduler.start(), true);
  await second.timer.tick();
  const failed = second.events.find((event) => event.event === 'SCHEDULER_RUN_FAILED');
  assert.equal(failed.errorCode, 'SYNC_OPERATION_FAILED');
  assert.equal(JSON.stringify(second.events).includes(secret), false);
  assert.equal(second.scheduler.getConsecutiveFailures(), 1);
});

test('service creation failure is sanitized, counted, and retried only on the next tick', async () => {
  const secret = 'FACTORY_SECRET';
  let attempts = 0;
  const service = createFakeService();
  const fake = buildScheduler({
    config: makeConfig({ maxConsecutiveFailures: 3 }),
    createService: () => {
      attempts += 1;
      if (attempts === 1) throw new Error(`factory secret ${secret}`);
      return service;
    },
  });
  assert.equal(await fake.scheduler.start(), true);
  await fake.timer.tick();
  assert.equal(service.runCalls.length, 0);
  assert.equal(fake.scheduler.getConsecutiveFailures(), 1);
  assert.equal(JSON.stringify(fake.events).includes(secret), false);
  await fake.timer.tick();
  assert.equal(service.runCalls.length, 1);
  assert.equal(fake.scheduler.getConsecutiveFailures(), 0);
});

test('per-run timeout aborts the AbortSignal, counts a failure, and cleans up its timer', async () => {
  const deferred = createDeferred();
  let capturedSignal;
  const service = createFakeService(async (signal) => {
    capturedSignal = signal;
    signal.addEventListener('abort', () => {
      deferred.resolve(syncResult());
    });
    return deferred.promise;
  });
  const fake = buildScheduler({
    config: makeConfig({ runTimeoutMs: 70000, maxConsecutiveFailures: 2 }),
    createService: () => service,
  });
  assert.equal(await fake.scheduler.start(), true);
  const tickPromise = fake.timer.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(capturedSignal instanceof AbortSignal, true);
  assert.equal(capturedSignal.aborted, false);
  assert.equal(fake.timeout.scheduled.length, 1);
  assert.equal(fake.timeout.scheduled[0].milliseconds, 70000);

  fake.timeout.fire(0);
  assert.equal(capturedSignal.aborted, true);
  await tickPromise;
  assert.equal(fake.events.some((event) => event.event === 'SCHEDULER_RUN_TIMEOUT'), true);
  assert.equal(fake.timeout.cancelCalls, 1);
  assert.equal(fake.scheduler.getConsecutiveFailures(), 1);
  assert.equal(fake.scheduler.getState(), 'running');
});

test('tick readiness failure is fail-closed, does not count as a sync failure, and stays armed', async () => {
  let call = 0;
  const service = createFakeService();
  const fake = buildScheduler({
    checkReadiness: async () => {
      call += 1;
      if (call === 1) return READY_RESULT;
      throw new Error('readiness raw secret https://private.invalid');
    },
    createService: () => service,
  });
  assert.equal(await fake.scheduler.start(), true);
  await fake.timer.tick();
  assert.equal(service.runCalls.length, 0);
  assert.equal(fake.scheduler.getConsecutiveFailures(), 0);
  assert.equal(fake.scheduler.getState(), 'running');
  assert.equal(JSON.stringify(fake.events).includes('private.invalid'), false);
  assert.equal(fake.events.some((event) => event.event === 'SCHEDULER_READINESS_FAILED'), true);
});

test('stop aborts an active run, waits for it to settle, and prevents later ticks', async () => {
  const deferred = createDeferred();
  let signal;
  let serviceCalls = 0;
  const service = createFakeService(async (runSignal) => {
    serviceCalls += 1;
    signal = runSignal;
    return deferred.promise;
  });
  const fake = buildScheduler({
    config: makeConfig({ maxConsecutiveFailures: 1 }),
    createService: () => service,
  });
  assert.equal(await fake.scheduler.start(), true);
  const tickPromise = fake.timer.tick();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(serviceCalls, 1);
  assert.equal(signal.aborted, false);

  let stopSettled = false;
  const stopPromise = fake.scheduler.stop({ abort: true }).then(() => {
    stopSettled = true;
  });
  assert.equal(signal.aborted, true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(stopSettled, false);

  deferred.resolve(syncResult({ status: 'failed', errorCode: 'SYNC_OPERATION_FAILED' }));
  await Promise.all([tickPromise, stopPromise]);
  assert.equal(stopSettled, true);
  assert.equal(fake.scheduler.getState(), 'stopped');
  assert.equal(fake.scheduler.getConsecutiveFailures(), 0);
  assert.equal(fake.timer.handle.stopCalls, 1);
  assert.equal(fake.timer.handle.destroyCalls, 1);

  await fake.timer.tick();
  assert.equal(serviceCalls, 1);
  await fake.scheduler.stop({ abort: true });
  assert.equal(fake.timer.handle.stopCalls, 1);
  assert.equal(fake.timer.handle.destroyCalls, 1);
});

test('stop during startup readiness prevents timer arming', async () => {
  const readiness = createDeferred();
  const timer = createFakeTimer();
  const timeout = createFakeTimeout();
  const events = [];
  const scheduler = new SyncScheduler({
    config: makeConfig(),
    checkReadiness: () => readiness.promise,
    createService: () => createFakeService(),
    timer: timer.timer,
    writeEvent: (event) => events.push(event),
    scheduleTimeout: timeout.schedule,
  });
  const startPromise = scheduler.start();
  await new Promise((resolve) => setImmediate(resolve));
  const stopPromise = scheduler.stop({ abort: true });
  readiness.resolve(READY_RESULT);
  assert.equal(await startPromise, false);
  await stopPromise;
  assert.equal(scheduler.getState(), 'stopped');
  assert.equal(timer.calls.length, 0);
  assert.equal(events.length, 0);
});

test('shutdown coordinator starts both drains in parallel, waits for both, then closes pool once', async () => {
  const schedulerDeferred = createDeferred();
  const httpDeferred = createDeferred();
  const timeout = createFakeTimeout();
  const events = [];
  let poolCloseCalls = 0;

  const shutdownPromise = shutdownBackend({
    stopScheduler: async ({ abort }) => {
      events.push(`scheduler:${abort}`);
      await schedulerDeferred.promise;
    },
    closeHttpServer: async () => {
      events.push('http');
      await httpDeferred.promise;
    },
    closePool: async () => {
      poolCloseCalls += 1;
      events.push('pool');
    },
    graceMs: 30000,
    writeEvent: (event) => events.push(event.event),
    scheduleTimeout: timeout.schedule,
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(poolCloseCalls, 0);
  assert.equal(events.includes('scheduler:true'), true);
  assert.equal(events.includes('http'), true);
  assert.equal(events.includes('pool'), false);

  schedulerDeferred.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(poolCloseCalls, 0);
  httpDeferred.resolve();
  const result = await shutdownPromise;
  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, 0);
  assert.equal(result.schedulerSettled, true);
  assert.equal(result.httpSettled, true);
  assert.equal(result.poolClosed, true);
  assert.equal(poolCloseCalls, 1);
  assert.equal(events.at(-1), 'BACKEND_SHUTDOWN_COMPLETED');
  assert.equal(timeout.cancelCalls, 1);
});

test('shutdown timeout fails closed without closing the pool while sync is still active', async () => {
  const schedulerDeferred = createDeferred();
  const httpDeferred = createDeferred();
  const timeout = createFakeTimeout();
  const events = [];
  let poolCloseCalls = 0;

  const shutdownPromise = shutdownBackend({
    stopScheduler: () => schedulerDeferred.promise,
    closeHttpServer: () => httpDeferred.promise,
    closePool: async () => {
      poolCloseCalls += 1;
    },
    graceMs: 5000,
    writeEvent: (event) => events.push(event.event),
    scheduleTimeout: timeout.schedule,
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(timeout.scheduled.length, 1);
  timeout.fire(0);
  const result = await shutdownPromise;
  assert.equal(result.timedOut, true);
  assert.equal(result.exitCode, 1);
  assert.equal(result.poolClosed, false);
  assert.equal(result.schedulerSettled, false);
  assert.equal(result.httpSettled, false);
  assert.equal(poolCloseCalls, 0);
  assert.ok(events.includes('BACKEND_SHUTDOWN_TIMEOUT'));

  schedulerDeferred.resolve();
  httpDeferred.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(poolCloseCalls, 0);
});

test('shutdown still closes pool once and exits non-zero when stages fail', async () => {
  const timeout = createFakeTimeout();
  const events = [];
  let poolCloseCalls = 0;
  const result = await shutdownBackend({
    stopScheduler: async () => {
      throw new Error('raw scheduler stop secret');
    },
    closeHttpServer: async () => {
      throw new Error('raw http close secret');
    },
    closePool: async () => {
      poolCloseCalls += 1;
      throw new Error('raw pool close secret');
    },
    graceMs: 5000,
    writeEvent: (event) => events.push(event),
    scheduleTimeout: timeout.schedule,
  });
  assert.equal(result.timedOut, false);
  assert.equal(result.exitCode, 1);
  assert.equal(result.poolClosed, false);
  assert.equal(poolCloseCalls, 1);
  const failedStages = events
    .filter((event) => event.event === 'BACKEND_SHUTDOWN_FAILED')
    .map((event) => event.stage);
  assert.deepEqual(failedStages.sort(), ['http', 'pool', 'scheduler']);
  assert.equal(JSON.stringify(events).includes('raw '), false);
});

test('scheduler source reuses SyncService and contains no duplicate ingestion, Meta, or advisory-lock implementation', async () => {
  const [schedulerSource, readinessSource, cssSource] = await Promise.all([
    readFile(new URL('../server/src/sync/syncScheduler.ts', import.meta.url), 'utf8'),
    readFile(new URL('../server/src/sync/syncReadinessCheck.ts', import.meta.url), 'utf8'),
    readFile(new URL('../server/src/sync/syncService.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(schedulerSource, /service\.run\(controller\.signal\)/);
  assert.match(schedulerSource, /SyncServiceResult/);
  assert.equal(schedulerSource.includes('pg_try_advisory_lock'), false);
  assert.equal(schedulerSource.includes('pg_advisory_unlock'), false);
  assert.equal(schedulerSource.includes('graphClient'), false);
  assert.equal(schedulerSource.includes('CheckpointStore'), false);
  assert.equal(schedulerSource.includes('createHash'), false);
  assert.equal(schedulerSource.includes('INSERT INTO'), false);
  assert.equal(schedulerSource.includes('runReadOnlyVerification'), false);
  assert.match(cssSource, /pg_try_advisory_lock/);
  assert.match(cssSource, /pg_advisory_unlock/);

  assert.match(readinessSource, /BEGIN TRANSACTION READ ONLY/);
  assert.match(readinessSource, /ROLLBACK/);
  assert.match(readinessSource, /client\.release\(/);
  assert.match(readinessSource, /inspectCheckpointSnapshot/);
  assert.match(readinessSource, /readSyncLogSnapshot/);
  assert.match(readinessSource, /evaluateSyncReadiness/);
  assert.equal(readinessSource.includes('runReadOnlyVerification'), false);
  assert.equal(/\.end\(/.test(readinessSource), false);
  assert.equal(readinessSource.includes('error_message'), false);
  assert.equal(readinessSource.includes('CheckpointStore'), false);
  assert.equal(/\.(quarantine|rename|unlink|writeFile|chmod)\(/.test(readinessSource), false);
  assert.equal(readinessSource.includes('graphClient'), false);
  assert.equal(readinessSource.includes('fetch('), false);
});

test('backend index wires scheduler opt-in, readiness, shared service, and graceful shutdown without public endpoints', async () => {
  const [indexSource, appSource, envExample, packageJson, syncLogSnapshotSource] = await Promise.all([
    readFile(new URL('../server/src/index.ts', import.meta.url), 'utf8'),
    readFile(new URL('../server/src/app.ts', import.meta.url), 'utf8'),
    readFile(new URL('../server/.env.example', import.meta.url), 'utf8'),
    readFile(new URL('../package.json', import.meta.url), 'utf8').then(JSON.parse),
    readFile(new URL('../server/src/sync/syncLogSnapshot.ts', import.meta.url), 'utf8'),
  ]);

  assert.match(indexSource, /loadSchedulerConfig\(process\.env\)/);
  assert.match(indexSource, /if \(!config\.enabled\) return;/);
  assert.match(indexSource, /runSyncReadinessCheck\(pool, syncConfig\)/);
  assert.match(indexSource, /createDefaultSyncService\(\)/);
  assert.match(indexSource, /createNodeCronTimer\(\)/);
  assert.match(indexSource, /activeScheduler = new SyncScheduler/);
  assert.match(indexSource, /shutdownBackend\(/);
  assert.match(indexSource, /closePool: \(\) => pool\.end\(\)/);
  assert.match(indexSource, /if \(result\.timedOut\)[\s\S]*process\.exit\(1\)/);
  assert.equal(indexSource.includes('runReadOnlyVerification'), false);
  assert.equal(indexSource.includes('enabled: true'), false);
  assert.equal(indexSource.includes('app.post'), false);

  assert.equal(/scheduler|syncScheduler|SyncService|runSync|sync-postgres/i.test(appSource), false);
  assert.match(envExample, /^SYNC_SCHEDULER_ENABLED=false$/m);
  assert.match(envExample, /^SYNC_SCHEDULE_CRON=0 2 \* \* \*$/m);
  assert.match(envExample, /^SYNC_SCHEDULE_TIMEZONE=Asia\/Bangkok$/m);
  assert.equal(envExample.includes(FAKE_TOKEN), false);

  assert.equal(packageJson.dependencies['node-cron'], '4.6.2');
  assert.equal(packageJson.scripts['server:sync-postgres'], 'tsx server/src/sync/runSync.ts');
  assert.equal(packageJson.scripts['sync:facebook'], 'npm --prefix scripts run sync:facebook');
  assert.match(syncLogSnapshotSource, /WHERE status = 'partial'/);
  assert.equal(syncLogSnapshotSource.includes('error_message'), false);
});

test('no runtime cron task is created by importing or constructing scheduler modules', () => {
  assert.equal(nodeCron.getTasks().size, 0);
  const timer = new NodeCronTimer();
  assert.equal(typeof timer.schedule, 'function');
  assert.equal(nodeCron.getTasks().size, 0);
});
