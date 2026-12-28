import test from 'node:test';
import assert from 'node:assert/strict';
import { runMinimalReadOnlyProbe } from '../server/src/db/probe-readonly.ts';

function harness(options = {}) {
  const calls = [];
  const output = [];
  let connectCount = 0;
  let releaseCount = 0;
  let endCount = 0;
  const client = {
    async query(sql) {
      calls.push(String(sql).trim().replace(/\s+/g, ' '));
      const statement = calls.at(-1);
      if (statement.startsWith('BEGIN') && options.beginError) throw coded(options.beginError);
      if (statement.startsWith('SELECT') && options.selectError) throw coded(options.selectError);
      if (statement === 'ROLLBACK;' && options.rollbackError) throw coded(options.rollbackError);
      if (statement.startsWith('SELECT')) {
        return { rows: [{
          database_name: options.database ?? 'social_analytics',
          schema_name: options.schema ?? 'public',
          read_only: options.readOnly ?? 'on',
          server_version: options.version ?? 'PostgreSQL 16.16 (fixture)',
        }] };
      }
      return { rows: [] };
    },
    release() { releaseCount += 1; },
  };
  const pool = {
    async connect() {
      connectCount += 1;
      if (options.connectError) throw coded(options.connectError);
      return client;
    },
    async end() {
      endCount += 1;
      if (options.poolEndError) throw coded(options.poolEndError);
    },
  };
  return {
    pool,
    calls,
    output,
    counts: () => ({ connectCount, releaseCount, endCount }),
    run: () => runMinimalReadOnlyProbe(pool, (line) => output.push(line)),
    summary: () => JSON.parse(output[0]),
  };
}

function coded(code) {
  return Object.assign(new Error(`private diagnostic must not leak: ${code}`), { code });
}

test('successful probe performs only BEGIN, one identity SELECT, ROLLBACK, release, and pool close', async () => {
  const h = harness();
  assert.equal(await h.run(), 0);
  assert.equal(h.calls.length, 3);
  assert.match(h.calls[0], /^BEGIN TRANSACTION READ ONLY;$/);
  assert.match(h.calls[1], /^SELECT current_database\(\).*current_schema\(\).*current_setting\('transaction_read_only'\).*version\(\)/);
  assert.equal(h.calls[2], 'ROLLBACK;');
  assert.deepEqual(h.counts(), { connectCount: 1, releaseCount: 1, endCount: 1 });
  assert.deepEqual(h.summary(), {
    status: 'success', stage: 'query.identity-read-only',
    database: 'verified', schema: 'verified', readOnly: 'verified',
    postgresMajorVersion: 16, rollback: 'confirmed', release: 'confirmed', pool: 'confirmed',
  });
});

test('read-only value other than on fails and performs no further audit query', async () => {
  const h = harness({ readOnly: 'off' });
  assert.equal(await h.run(), 1);
  assert.equal(h.calls.length, 3);
  assert.equal(h.summary().errorCode, 'READ_ONLY_NOT_CONFIRMED');
  assert.equal(h.summary().readOnly, 'mismatch');
  assert.equal(h.summary().rollback, 'confirmed');
});

test('unexpected database and schema each fail safely', async (t) => {
  for (const [label, options, code, field] of [
    ['database', { database: 'other_db' }, 'DATABASE_MISMATCH', 'database'],
    ['schema', { schema: 'other_schema' }, 'SCHEMA_MISMATCH', 'schema'],
  ]) {
    await t.test(label, async () => {
      const h = harness(options);
      assert.equal(await h.run(), 1);
      assert.equal(h.summary().errorCode, code);
      assert.equal(h.summary()[field], 'mismatch');
      assert.equal(h.calls.length, 3);
    });
  }
});

test('connection failure emits only safe stage and error code, then closes pool', async () => {
  const h = harness({ connectError: 'ETIMEDOUT' });
  assert.equal(await h.run(), 1);
  assert.deepEqual(h.calls, []);
  assert.equal(h.summary().stage, 'pool.connect');
  assert.equal(h.summary().errorCode, 'ETIMEDOUT');
  assert.deepEqual(h.counts(), { connectCount: 1, releaseCount: 0, endCount: 1 });
});

test('BEGIN failure attempts rollback, releases client, and closes pool', async () => {
  const h = harness({ beginError: '08006' });
  assert.equal(await h.run(), 1);
  assert.deepEqual(h.calls, ['BEGIN TRANSACTION READ ONLY;', 'ROLLBACK;']);
  assert.equal(h.summary().stage, 'transaction.begin-read-only');
  assert.equal(h.summary().errorCode, '08006');
  assert.equal(h.summary().rollback, 'confirmed');
  assert.deepEqual(h.counts(), { connectCount: 1, releaseCount: 1, endCount: 1 });
});

test('SELECT failure rolls back and does not leak raw driver message', async () => {
  const h = harness({ selectError: 'XX000' });
  assert.equal(await h.run(), 1);
  assert.equal(h.summary().stage, 'query.identity-read-only');
  assert.equal(h.summary().errorCode, 'XX000');
  assert.equal(h.summary().rollback, 'confirmed');
  assert.equal(h.output[0].includes('private diagnostic'), false);
});

test('rollback failure is reported safely while release and pool cleanup are still attempted', async () => {
  const h = harness({ rollbackError: '08006' });
  assert.equal(await h.run(), 1);
  assert.equal(h.summary().stage, 'transaction.rollback');
  assert.equal(h.summary().errorCode, '08006');
  assert.equal(h.summary().rollback, 'failed');
  assert.deepEqual(h.counts(), { connectCount: 1, releaseCount: 1, endCount: 1 });
});

test('pool cleanup failure is safe and does not skip client release', async () => {
  const h = harness({ poolEndError: 'POOL_ERR' });
  assert.equal(await h.run(), 1);
  assert.equal(h.summary().stage, 'pool.end');
  assert.equal(h.summary().errorCode, 'POOL_ERR');
  assert.deepEqual(h.counts(), { connectCount: 1, releaseCount: 1, endCount: 1 });
});
