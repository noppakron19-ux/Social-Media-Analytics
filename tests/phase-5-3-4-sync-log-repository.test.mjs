import test from 'node:test';
import assert from 'node:assert/strict';
import { SyncLogRepository, sanitizeSyncLogError } from '../server/src/sync/syncLogRepository.ts';

const pageId = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';
const logId = '9672fec7-83f3-41e4-ba6a-a59e02abe697';

function initialRow(overrides = {}) {
  return {
    id: logId,
    page_id: pageId,
    status: 'running',
    fetched_count: 0,
    inserted_count: 0,
    updated_count: 0,
    failed_count: 0,
    error_message: null,
    started_at: '2026-12-20T12:00:00.000Z',
    completed_at: null,
    ...overrides,
  };
}

function mockClient(seed = initialRow()) {
  const rows = new Map([[seed.id, structuredClone(seed)]]);
  const calls = [];
  const client = {
    async query(sql, values = []) {
      calls.push({ sql, values });
      const statement = sql.trim();
      if (statement.startsWith('INSERT INTO public.sync_logs')) {
        assert.equal(values[0], pageId);
        const created = initialRow({ id: '0672fec7-83f3-41e4-ba6a-a59e02abe697', page_id: values[0] });
        rows.set(created.id, created);
        return { rows: [created], rowCount: 1 };
      }
      if (statement.startsWith('UPDATE public.sync_logs')) {
        const row = rows.get(values[0]);
        if (!row) return { rows: [], rowCount: 0 };
        if (statement.includes('fetched_count = fetched_count +')) {
          if (row.status !== 'running') return { rows: [], rowCount: 0 };
          const deltas = values.slice(1, 5);
          const names = ['fetched_count', 'inserted_count', 'updated_count', 'failed_count'];
          if (names.some((name, index) => row[name] + deltas[index] > 2_147_483_647)) return { rows: [], rowCount: 0 };
          names.forEach((name, index) => { row[name] += deltas[index]; });
          return { rows: [structuredClone(row)], rowCount: 1 };
        }
        if (statement.includes('SET error_message')) {
          if (row.status !== 'running') return { rows: [], rowCount: 0 };
          row.error_message = values[1];
          return { rows: [structuredClone(row)], rowCount: 1 };
        }
        const status = values[1];
        if (row.status !== 'running' || (status === 'success' && row.failed_count !== 0)) return { rows: [], rowCount: 0 };
        row.status = status;
        row.error_message = values[2] ?? row.error_message;
        row.completed_at = '2026-12-20T12:30:00.000Z';
        return { rows: [structuredClone(row)], rowCount: 1 };
      }
      if (statement.startsWith('SELECT id, page_id')) {
        const row = rows.get(values[0]);
        return { rows: row ? [structuredClone(row)] : [], rowCount: row ? 1 : 0 };
      }
      throw new Error('Unexpected SQL in test mock.');
    },
  };
  return { client, rows, calls };
}

test('creates a running Sync Log with database-default zero counters', async () => {
  const db = mockClient();
  const repository = new SyncLogRepository(db.client);
  const created = await repository.createRunningLog(pageId);
  assert.equal(created.status, 'running');
  assert.equal(created.fetched_count, 0);
  assert.equal(created.inserted_count, 0);
  assert.equal(created.updated_count, 0);
  assert.equal(created.failed_count, 0);
  assert.match(db.calls[0].sql, /INSERT INTO public\.sync_logs \(page_id, status\)/);
  assert.deepEqual(db.calls[0].values, [pageId]);
});

test('increments valid counters without replacing or decrementing stored values', async () => {
  const db = mockClient(initialRow({ fetched_count: 2, inserted_count: 1 }));
  const updated = await new SyncLogRepository(db.client).incrementCounters(logId, { fetched: 3, inserted: 2 });
  assert.equal(updated.fetched_count, 5);
  assert.equal(updated.inserted_count, 3);
  assert.match(db.calls[0].sql, /fetched_count = fetched_count \+/);
  assert.match(db.calls[0].sql, /status = 'running'/);
});

test('rejects negative, fractional, and out-of-range counters before querying', async (t) => {
  for (const value of [-1, 1.5, Number.MAX_SAFE_INTEGER, 2_147_483_648]) {
    await t.test(String(value), async () => {
      const db = mockClient();
      await assert.rejects(
        new SyncLogRepository(db.client).incrementCounters(logId, { fetched: value }),
        /INVALID_SYNC_LOG_COUNTER/
      );
      assert.equal(db.calls.length, 0);
    });
  }
});

test('rejects aggregate overflow and does not update counters', async () => {
  const db = mockClient(initialRow({ fetched_count: 2_147_483_647 }));
  await assert.rejects(new SyncLogRepository(db.client).incrementCounters(logId, { fetched: 1 }), /COUNTER_OVERFLOW/);
  assert.equal(db.rows.get(logId).fetched_count, 2_147_483_647);
});

test('accepts valid success, partial, and failed final statuses', async (t) => {
  const cases = [
    ['success', { committedPosts: 4, failedRows: 0, recoverableFailures: 0, hasMorePages: false }],
    ['partial', { committedPosts: 2, failedRows: 1, recoverableFailures: 1, hasMorePages: true }],
    ['partial', { committedPosts: 0, failedRows: 0, recoverableFailures: 0, hasMorePages: true }],
    ['failed', { committedPosts: 0, failedRows: 0, recoverableFailures: 0, hasMorePages: false }],
  ];
  for (const [status, facts] of cases) {
    await t.test(status, async () => {
      const db = mockClient();
      const row = await new SyncLogRepository(db.client).complete(logId, status, facts, 'safe summary');
      assert.equal(row.status, status);
      assert.ok(row.completed_at);
    });
  }
});

test('rejects invalid status and invalid status transitions', async (t) => {
  const invalidCases = [
    ['invented', { committedPosts: 0, failedRows: 0, recoverableFailures: 0, hasMorePages: false }],
    ['running', { committedPosts: 0, failedRows: 0, recoverableFailures: 0, hasMorePages: false }],
    ['success', { committedPosts: 2, failedRows: 0, recoverableFailures: 0, hasMorePages: true }],
    ['partial', { committedPosts: 0, failedRows: 1, recoverableFailures: 0, hasMorePages: false }],
    ['partial', { committedPosts: 2, failedRows: 1, recoverableFailures: 0, hasMorePages: false }],
    ['failed', { committedPosts: 1, failedRows: 0, recoverableFailures: 0, hasMorePages: false }],
  ];
  for (const [status, facts] of invalidCases) {
    await t.test(status, async () => {
      const db = mockClient();
      await assert.rejects(new SyncLogRepository(db.client).complete(logId, status, facts), /INVALID_/);
      assert.equal(db.calls.length, 0);
    });
  }
  const doneDb = mockClient(initialRow({ status: 'success' }));
  await assert.rejects(new SyncLogRepository(doneDb.client).complete(logId, 'failed', {
    committedPosts: 0, failedRows: 0, recoverableFailures: 0, hasMorePages: false,
  }), /SYNC_LOG_NOT_RUNNING/);
});

test('sanitizes credentials and raw URLs, and bounds error message length', async () => {
  const secret = 'fixture-secret-token-value';
  const input = `Failure Bearer ${secret}; token=${secret}; request=https://example.test/path?access_token=${secret} ${'x'.repeat(1500)}`;
  const sanitized = sanitizeSyncLogError(input, [secret]);
  assert.equal(sanitized.includes(secret), false);
  assert.equal(sanitized.includes('https://'), false);
  assert.ok(sanitized.length <= 1000);

  const db = mockClient();
  const row = await new SyncLogRepository(db.client).recordError(logId, input, db.client, [secret]);
  assert.equal(row.error_message.includes(secret), false);
  assert.ok(row.error_message.length <= 1000);
  assert.equal(db.calls[0].values[1].includes('https://'), false);
});

test('accepts a caller-provided transaction client and never starts/commits/rolls back it', async () => {
  const db = mockClient();
  const repository = new SyncLogRepository({
    async query() { throw new Error('default executor must not be used'); },
  });
  await repository.createRunningLog(pageId, db.client);
  await repository.incrementCounters(logId, { fetched: 1 }, db.client);
  await repository.recordError(logId, 'safe error', db.client);
  await repository.complete(logId, 'failed', {
    committedPosts: 0, failedRows: 1, recoverableFailures: 0, hasMorePages: false,
  }, null, db.client);
  await repository.getById(logId, db.client);
  assert.equal(db.calls.some(({ sql }) => /\b(BEGIN|COMMIT|ROLLBACK)\b/i.test(sql)), false);
});

test('uses parameterized SQL and retrieves logs by parameterized ID', async () => {
  const db = mockClient();
  const repository = new SyncLogRepository(db.client);
  await repository.createRunningLog(pageId);
  await repository.incrementCounters(logId, { fetched: 1 });
  const found = await repository.getById(logId);
  assert.equal(found.id, logId);
  for (const call of db.calls) {
    assert.ok(call.sql.includes('$1'));
    assert.equal(call.sql.includes(logId), false);
    assert.equal(call.sql.includes(pageId), false);
  }
});
