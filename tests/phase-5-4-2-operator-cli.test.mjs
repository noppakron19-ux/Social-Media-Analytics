import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runOperatorSyncCli } from '../server/src/sync/operatorCli.ts';

const rootPackage = new URL('../package.json', import.meta.url);
const noopClosePool = async () => {};

test('CLI invokes the injected PostgreSQL SyncService and keeps the legacy command separate', async () => {
  let factoryCalls = 0;
  let serviceCalls = 0;
  const output = [];
  const exitCode = await runOperatorSyncCli({
    createService: async () => {
      factoryCalls += 1;
      return { async run() { serviceCalls += 1; return {
        status: 'success', pagesFetched: 1, fetchedCount: 2, insertedCount: 2,
        updatedCount: 0, failedCount: 0,
      }; } };
    },
    writeLine: (line) => output.push(line),
    closePool: noopClosePool,
  });

  assert.equal(exitCode, 0);
  assert.equal(factoryCalls, 1);
  assert.equal(serviceCalls, 1);
  const scripts = JSON.parse(await readFile(rootPackage, 'utf8')).scripts;
  assert.equal(scripts['server:sync-postgres'], 'tsx server/src/sync/runSync.ts');
  assert.equal(scripts['sync:facebook'], 'npm --prefix scripts run sync:facebook');
  const [entrySource, wrapperSource] = await Promise.all([
    readFile(new URL('../server/src/sync/runSync.ts', import.meta.url), 'utf8'),
    readFile(new URL('../server/src/sync/operatorCli.ts', import.meta.url), 'utf8'),
  ]);
  assert.match(entrySource, /runOperatorSyncCli/);
  assert.match(wrapperSource, /createDefaultSyncService/);
  assert.match(wrapperSource, /closeDefaultPool/);
  assert.match(wrapperSource, /pool\.end\(\)/);
  assert.equal(`${entrySource}\n${wrapperSource}`.includes('scripts/sync-facebook'), false);
  assert.equal(output.length, 1);
});

test('success output contains only sanitized status and counters', async () => {
  const output = [];
  const exitCode = await runOperatorSyncCli({
    createService: async () => ({ async run() { return {
      status: 'success', pagesFetched: 3, fetchedCount: 17, insertedCount: 4,
      updatedCount: 2, failedCount: 0, syncLogId: 'private-log-id',
      message: 'private post body', url: 'https://graph.facebook.com?token=hidden',
    }; } }),
    writeLine: (line) => output.push(line),
    closePool: noopClosePool,
  });

  assert.equal(exitCode, 0);
  assert.deepEqual(JSON.parse(output[0]), {
    status: 'success', pagesFetched: 3, fetchedCount: 17, insertedCount: 4,
    updatedCount: 2, failedCount: 0,
  });
  assert.equal(output[0].includes('private-log-id'), false);
  assert.equal(output[0].includes('private post body'), false);
  assert.equal(output[0].includes('graph.facebook.com'), false);
});

test('failure output omits secrets and raw error details and returns non-zero', async () => {
  const secret = 'test-cli-token-secret';
  const output = [];
  const exitCode = await runOperatorSyncCli({
    createService: async () => ({ async run() {
      throw new Error(`failed with ${secret} https://graph.facebook.com/private?access_token=${secret}`);
    } }),
    writeLine: (line) => output.push(line),
    closePool: noopClosePool,
  });

  assert.equal(exitCode, 1);
  assert.deepEqual(JSON.parse(output[0]), {
    status: 'failed', pagesFetched: 0, fetchedCount: 0, insertedCount: 0,
    updatedCount: 0, failedCount: 0, errorCode: 'OPERATOR_SYNC_FAILED',
  });
  assert.equal(output.join('\n').includes(secret), false);
  assert.equal(output.join('\n').includes('graph.facebook.com'), false);
});

test('service failure result returns non-zero and emits only the safe error code', async () => {
  const output = [];
  const exitCode = await runOperatorSyncCli({
    createService: async () => ({ async run() { return {
      status: 'failed', pagesFetched: 0, fetchedCount: 0, insertedCount: 0,
      updatedCount: 0, failedCount: 0, errorCode: 'META_API_ERROR_190',
      detail: 'raw response with secret',
    }; } }),
    writeLine: (line) => output.push(line),
    closePool: noopClosePool,
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(JSON.parse(output[0]), {
    status: 'failed', pagesFetched: 0, fetchedCount: 0, insertedCount: 0,
    updatedCount: 0, failedCount: 0, errorCode: 'META_API_ERROR_190',
  });
});

test('pool closes once after success, failure, partial, and already-running outcomes', async (t) => {
  for (const [status, expectedExitCode] of [
    ['success', 0],
    ['failed', 1],
    ['partial', 2],
    ['already_running', 3],
  ]) {
    await t.test(status, async () => {
      const events = [];
      const output = [];
      let closeCalls = 0;
      const exitCode = await runOperatorSyncCli({
        createService: async () => ({ async run() {
          events.push('run-start');
          events.push('run-finish');
          return {
            status, pagesFetched: 1, fetchedCount: 2, insertedCount: 1,
            updatedCount: 1, failedCount: 0,
          };
        } }),
        closePool: async () => { closeCalls += 1; events.push('pool-close'); },
        writeLine: (line) => output.push(line),
      });
      assert.equal(exitCode, expectedExitCode);
      assert.equal(closeCalls, 1);
      assert.deepEqual(events, ['run-start', 'run-finish', 'pool-close']);
      assert.equal(output.length, 1);
    });
  }
});

test('pool closes after an unexpected thrown error and raw details stay hidden', async () => {
  const secret = 'pool-test-sensitive-value';
  const events = [];
  const output = [];
  const exitCode = await runOperatorSyncCli({
    createService: async () => ({ async run() {
      events.push('run-start');
      throw new Error(`database failed: ${secret}`);
    } }),
    closePool: async () => { events.push('pool-close'); },
    writeLine: (line) => output.push(line),
  });
  assert.equal(exitCode, 1);
  assert.deepEqual(events, ['run-start', 'pool-close']);
  assert.equal(output[0].includes(secret), false);
  assert.deepEqual(JSON.parse(output[0]), {
    status: 'failed', pagesFetched: 0, fetchedCount: 0, insertedCount: 0,
    updatedCount: 0, failedCount: 0, errorCode: 'OPERATOR_SYNC_FAILED',
  });
});

test('pool cleanup waits until SyncService.run has settled', async () => {
  const events = [];
  const output = [];
  let finishRun;
  const cliPromise = runOperatorSyncCli({
    createService: async () => ({ run: () => new Promise((resolve) => {
      finishRun = () => {
        events.push('run-finished');
        resolve({ status: 'success', pagesFetched: 0, fetchedCount: 0, insertedCount: 0, updatedCount: 0, failedCount: 0 });
      };
    }) }),
    closePool: async () => { events.push('pool-close'); },
    writeLine: (line) => output.push(line),
  });

  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(events.includes('pool-close'), false);
  finishRun();
  assert.equal(await cliPromise, 0);
  assert.deepEqual(events, ['run-finished', 'pool-close']);
  assert.equal(output.length, 1);
});

test('pool shutdown failure is sanitized and a successful sync becomes a CLI failure', async () => {
  const secret = 'pool-close-secret';
  const output = [];
  const exitCode = await runOperatorSyncCli({
    createService: async () => ({ async run() { return {
      status: 'success', pagesFetched: 1, fetchedCount: 1, insertedCount: 1,
      updatedCount: 0, failedCount: 0,
    }; } }),
    closePool: async () => { throw new Error(`shutdown error ${secret}`); },
    writeLine: (line) => output.push(line),
  });
  assert.equal(exitCode, 1);
  assert.equal(output[0].includes(secret), false);
  assert.deepEqual(JSON.parse(output[0]), {
    status: 'failed', pagesFetched: 1, fetchedCount: 1, insertedCount: 1,
    updatedCount: 0, failedCount: 0, errorCode: 'POOL_SHUTDOWN_FAILED',
    cleanupErrorCode: 'POOL_SHUTDOWN_FAILED',
  });
});
