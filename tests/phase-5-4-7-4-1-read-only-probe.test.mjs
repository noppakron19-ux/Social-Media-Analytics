import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runReadOnlyMetaProbe } from '../server/src/meta/readOnlyProbe.ts';
import { createMetaGraphClient } from '../server/src/meta/graphClient.ts';

const PAGE_ID = '472557406152242';
const SECRET = 'fixture-probe-token-do-not-print-93847';
const BASE_ENV = {
  TRACKED_FACEBOOK_PAGE_ID: PAGE_ID,
  META_GRAPH_API_VERSION: 'v27.0',
  META_PAGE_ACCESS_TOKEN: SECRET,
  META_PROBE_REQUIRE_APP_SECRET: 'false',
};

function jsonResponse(payload, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(payload), { status, headers });
}

async function runWithMockedFetch(fetchImpl, environment = BASE_ENV) {
  const calls = [];
  const output = [];
  const exitCode = await runReadOnlyMetaProbe({
    environment,
    writeLine: (line) => output.push(line),
    createClient: (config) => createMetaGraphClient({
      ...config,
      pageSize: 50,
      maxPages: 10,
      retryCount: 2,
    }, {
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), parsed: new URL(String(url)), init });
        return fetchImpl(url, init);
      },
      sleep: async () => {
        throw new Error('The read-only probe must not sleep or retry.');
      },
      random: () => 0,
    }),
  });
  return {
    calls,
    exitCode,
    output,
    summary: JSON.parse(output[0]),
  };
}

function assertNoSensitiveOutput(output, extraForbidden = []) {
  const combined = output.join('\n');
  for (const forbidden of [
    SECRET,
    'authorization',
    'Bearer',
    'access_token',
    'appsecret_proof',
    ...extraForbidden,
  ]) {
    assert.equal(combined.includes(forbidden), false, `Output leaked forbidden text: ${forbidden}`);
  }
}

test('makes exactly one GET with the fixed diagnostic query and emits a sanitized success summary', async () => {
  const postMessage = 'private post message must never be printed';
  const continuation = `https://graph.facebook.com/v27.0/${PAGE_ID}/published_posts?access_token=${SECRET}&after=cursor-secret`;
  const result = await runWithMockedFetch(async () => jsonResponse({
    data: [{
      id: 'private-post-id',
      created_time: '2026-12-25T00:00:00+0000',
      message: postMessage,
      permalink_url: 'https://facebook.com/private-post',
    }],
    paging: { next: continuation, cursors: { after: 'cursor-secret' } },
  }));

  assert.equal(result.exitCode, 0);
  assert.equal(result.calls.length, 1);
  assert.equal(result.calls[0].init.method, 'GET');
  assert.equal(result.calls[0].init.redirect, 'manual');
  assert.equal(result.calls[0].init.headers.authorization, `Bearer ${SECRET}`);
  assert.equal(result.calls[0].init.headers.appsecret_proof, undefined);

  const requested = result.calls[0].parsed;
  assert.equal(requested.protocol, 'https:');
  assert.equal(requested.hostname, 'graph.facebook.com');
  assert.equal(requested.port, '');
  assert.equal(requested.pathname, `/v27.0/${PAGE_ID}/published_posts`);
  assert.equal(requested.searchParams.get('fields'), 'id,created_time');
  assert.equal(requested.searchParams.get('limit'), '1');
  assert.equal(requested.searchParams.has('access_token'), false);
  assert.equal(requested.searchParams.has('appsecret_proof'), false);
  assert.deepEqual(
    [...requested.searchParams.keys()].sort(),
    ['fields', 'limit'],
  );

  assert.equal(result.output.length, 1);
  assert.deepEqual(result.summary, {
    status: 'success',
    httpStatus: 200,
    returnedCount: 1,
    requiredFieldsPresent: true,
  });
  assertNoSensitiveOutput(result.output, [
    postMessage,
    'private-post-id',
    'private-post',
    continuation,
    'cursor-secret',
    'id,created_time',
    'graph.facebook.com',
  ]);
});

test('does not follow paging.next and reports missing required fields without printing values', async () => {
  const postMessage = 'hidden second post body';
  const continuation = `https://graph.facebook.com/v27.0/${PAGE_ID}/published_posts?access_token=${SECRET}&after=page-two`;
  const result = await runWithMockedFetch(async () => jsonResponse({
    data: [
      { id: 'post-one', created_time: '2026-12-25T00:00:00+0000', message: postMessage },
      { id: 'post-two', message: 'missing created_time must be hidden' },
    ],
    paging: { next: continuation },
  }));

  assert.equal(result.exitCode, 0);
  assert.equal(result.calls.length, 1);
  assert.deepEqual(result.summary, {
    status: 'success',
    httpStatus: 200,
    returnedCount: 2,
    requiredFieldsPresent: false,
  });
  assertNoSensitiveOutput(result.output, [
    'post-one',
    'post-two',
    postMessage,
    'missing created_time',
    continuation,
    'page-two',
  ]);
});

test('reports zero returned records with requiredFieldsPresent false', async () => {
  const result = await runWithMockedFetch(async () => jsonResponse({ data: [], paging: {} }));

  assert.equal(result.exitCode, 0);
  assert.equal(result.calls.length, 1);
  assert.deepEqual(result.summary, {
    status: 'success',
    httpStatus: 200,
    returnedCount: 0,
    requiredFieldsPresent: false,
  });
});

test('does not retry throttling or permission errors and sanitizes Meta details', async (t) => {
  for (const [label, code, status] of [
    ['throttling code 4', 4, 400],
    ['permission code 283', 283, 403],
  ]) {
    await t.test(label, async () => {
      const rawMessage = `Meta failure ${SECRET} Authorization: Bearer ${SECRET}`;
      const result = await runWithMockedFetch(async () => jsonResponse({
        error: { code, type: 'OAuthException', message: rawMessage },
      }, {
        status,
        headers: { 'x-fb-trace-id': `trace-${SECRET}` },
      }));

      assert.equal(result.exitCode, 1);
      assert.equal(result.calls.length, 1);
      assert.deepEqual(result.summary, {
        status: 'failed',
        httpStatus: status,
        returnedCount: 0,
        requiredFieldsPresent: false,
        metaErrorCode: code,
      });
      assertNoSensitiveOutput(result.output, [rawMessage, 'OAuthException', `trace-${SECRET}`]);
    });
  }
});

test('does not retry HTTP 5xx responses and prints a fixed safe error code without Meta code', async () => {
  const rawBody = `temporary outage ${SECRET}`;
  const result = await runWithMockedFetch(async () => jsonResponse({
    error: { message: rawBody },
  }, { status: 503 }));

  assert.equal(result.exitCode, 1);
  assert.equal(result.calls.length, 1);
  assert.deepEqual(result.summary, {
    status: 'failed',
    httpStatus: 503,
    returnedCount: 0,
    requiredFieldsPresent: false,
    errorCode: 'META_GRAPH_REQUEST_FAILED',
  });
  assertNoSensitiveOutput(result.output, [rawBody, 'temporary outage']);
});

test('stops before creating a client or making a request when Require App Secret is enabled or unconfirmed', async (t) => {
  for (const [label, value, expectedCode] of [
    ['enabled', 'true', 'APP_SECRET_PROOF_REQUIRED'],
    ['enabled case-insensitive', ' TRUE ', 'APP_SECRET_PROOF_REQUIRED'],
    ['missing', undefined, 'APP_SECRET_SETTING_UNCONFIRMED'],
    ['invalid', 'unknown', 'APP_SECRET_SETTING_UNCONFIRMED'],
  ]) {
    await t.test(label, async () => {
      const environment = { ...BASE_ENV };
      if (value === undefined) {
        delete environment.META_PROBE_REQUIRE_APP_SECRET;
      } else {
        environment.META_PROBE_REQUIRE_APP_SECRET = value;
      }
      const output = [];
      let clientFactoryCalls = 0;
      let fetchCalls = 0;

      const exitCode = await runReadOnlyMetaProbe({
        environment,
        writeLine: (line) => output.push(line),
        createClient: () => {
          clientFactoryCalls += 1;
          return {
            async fetchReadOnlyProbePage() {
              fetchCalls += 1;
              return { httpStatus: 200, posts: [] };
            },
          };
        },
      });

      assert.equal(exitCode, 1);
      assert.equal(clientFactoryCalls, 0);
      assert.equal(fetchCalls, 0);
      assert.deepEqual(JSON.parse(output[0]), {
        status: 'failed',
        httpStatus: null,
        returnedCount: 0,
        requiredFieldsPresent: false,
        errorCode: expectedCode,
      });
      assertNoSensitiveOutput(output);
    });
  }
});

test('validates server-side probe configuration and never requests with invalid configuration', async (t) => {
  const cases = [
    ['wrong Page ID', { ...BASE_ENV, TRACKED_FACEBOOK_PAGE_ID: '999999999999999' }, 'TRACKED_FACEBOOK_PAGE_ID_INVALID'],
    ['invalid version format', { ...BASE_ENV, META_GRAPH_API_VERSION: '27' }, 'META_GRAPH_API_VERSION_INVALID'],
    ['unsupported version', { ...BASE_ENV, META_GRAPH_API_VERSION: 'v26.0' }, 'META_GRAPH_API_VERSION_UNSUPPORTED'],
    ['missing token', { ...BASE_ENV, META_PAGE_ACCESS_TOKEN: '' }, 'META_PAGE_ACCESS_TOKEN_INVALID'],
    ['whitespace token', { ...BASE_ENV, META_PAGE_ACCESS_TOKEN: 'bad token value' }, 'META_PAGE_ACCESS_TOKEN_INVALID'],
    ['frontend VITE token present', { ...BASE_ENV, VITE_META_PAGE_ACCESS_TOKEN: SECRET }, 'VITE_META_PAGE_ACCESS_TOKEN_FORBIDDEN'],
  ];

  for (const [label, environment, expectedCode] of cases) {
    await t.test(label, async () => {
      const output = [];
      let clientFactoryCalls = 0;
      const exitCode = await runReadOnlyMetaProbe({
        environment,
        writeLine: (line) => output.push(line),
        createClient: () => {
          clientFactoryCalls += 1;
          return {
            async fetchReadOnlyProbePage() {
              throw new Error('must not be called');
            },
          };
        },
      });

      assert.equal(exitCode, 1);
      assert.equal(clientFactoryCalls, 0);
      assert.deepEqual(JSON.parse(output[0]), {
        status: 'failed',
        httpStatus: null,
        returnedCount: 0,
        requiredFieldsPresent: false,
        errorCode: expectedCode,
      });
      assertNoSensitiveOutput(output, ['999999999999999', 'bad token value', 'v26.0']);
    });
  }
});

test('unexpected client errors and malformed client results are reduced to fixed safe output', async (t) => {
  await t.test('thrown raw error', async () => {
    const raw = `raw response body ${SECRET} https://graph.facebook.com/private?access_token=${SECRET}`;
    const output = [];
    const exitCode = await runReadOnlyMetaProbe({
      environment: BASE_ENV,
      writeLine: (line) => output.push(line),
      createClient: () => ({
        async fetchReadOnlyProbePage() {
          throw new Error(raw);
        },
      }),
    });

    assert.equal(exitCode, 1);
    assert.deepEqual(JSON.parse(output[0]), {
      status: 'failed',
      httpStatus: null,
      returnedCount: 0,
      requiredFieldsPresent: false,
      errorCode: 'PROBE_FAILED',
    });
    assertNoSensitiveOutput(output, [raw, 'raw response body']);
  });

  await t.test('malformed success result', async () => {
    const output = [];
    const exitCode = await runReadOnlyMetaProbe({
      environment: BASE_ENV,
      writeLine: (line) => output.push(line),
      createClient: () => ({
        async fetchReadOnlyProbePage() {
          return { httpStatus: 200, posts: 'not-an-array', raw: `raw ${SECRET}` };
        },
      }),
    });

    assert.equal(exitCode, 1);
    assert.deepEqual(JSON.parse(output[0]), {
      status: 'failed',
      httpStatus: null,
      returnedCount: 0,
      requiredFieldsPresent: false,
      errorCode: 'PROBE_FAILED',
    });
    assertNoSensitiveOutput(output, ['not-an-array', 'raw']);
  });
});

test('probe modules have no database, ingestion, Firebase, or file-writing dependencies', async () => {
  const sources = await Promise.all([
    readFile(new URL('../server/src/meta/readOnlyProbe.ts', import.meta.url), 'utf8'),
    readFile(new URL('../server/src/meta/runReadOnlyProbe.ts', import.meta.url), 'utf8'),
    readFile(new URL('../server/src/meta/graphClient.ts', import.meta.url), 'utf8'),
  ]);
  const combined = sources.join('\n');

  assert.equal(/SyncService|PostRepository|SyncLogRepository|CheckpointStore|db\/pool/.test(combined), false);
  assert.equal(/from\s+['"]pg['"]|from\s+['"][^'"]*firebase|from\s+['"]node:fs|writeFile|appendFile|createWriteStream/.test(combined), false);
  assert.equal(/postgres/i.test(combined), false);
});

test('operator entry point loads only the server .env and the package exposes the separate probe command', async () => {
  const packageJson = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'));
  const entrySource = await readFile(new URL('../server/src/meta/runReadOnlyProbe.ts', import.meta.url), 'utf8');

  assert.equal(packageJson.scripts['server:probe-meta-readonly'], 'tsx server/src/meta/runReadOnlyProbe.ts');
  assert.equal(packageJson.scripts['server:sync-postgres'], 'tsx server/src/sync/runSync.ts');
  assert.match(entrySource, /loadDotEnv/);
  assert.match(entrySource, /\.\.\/\.\.\/\.env/);
  assert.match(entrySource, /runReadOnlyMetaProbe/);
  assert.equal(entrySource.includes('SyncService'), false);
  assert.equal(entrySource.includes('runOperatorSyncCli'), false);
});
