import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parse as parseDotenv } from 'dotenv';
import {
  META_PAGE_ACCESS_TOKEN_ENV,
  PageTokenAcquisitionError,
  TARGET_PAGE_ID,
  runPageTokenAcquisitionCli,
  updateMetaPageAccessTokenAtomic,
} from '../server/src/meta/pageTokenAcquisition.ts';

const BASE_ENV = Object.freeze({
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'dummy-app-secret-for-tests',
  META_GRAPH_API_VERSION: 'v27.0',
});
const SHORT_TOKEN = 'short-lived-user-token-for-tests';
const LONG_TOKEN = 'long-lived-user-token-for-tests';
const PAGE_TOKEN = 'target-page-token-for-tests';
const OTHER_PAGE_TOKEN = 'other-page-token-for-tests';
const OLD_PAGE_TOKEN = 'old-page-token-for-tests';
const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const EXPIRES_IN = 5_183_944;

const ENV_CONTENT = [
  '# preserved comment',
  'NODE_ENV=test',
  `META_PAGE_ACCESS_TOKEN=${OLD_PAGE_TOKEN}`,
  'META_APP_ID=1234567890',
  'META_APP_SECRET=dummy-app-secret-for-tests',
  'META_GRAPH_API_VERSION=v27.0',
  'OTHER_SETTING=keep-this-value',
  '',
].join('\r\n');

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function oauthSuccess() {
  return jsonResponse({
    access_token: LONG_TOKEN,
    token_type: 'bearer',
    expires_in: EXPIRES_IN,
  });
}

function accountsResponse(data, paging) {
  return jsonResponse({
    data,
    ...(paging === undefined ? {} : { paging }),
  });
}

function makeFetchSequence(responses) {
  const queue = [...responses];
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), parsed: new URL(url), init });
    if (queue.length === 0) throw new Error('unexpected fetch call');
    const next = queue.shift();
    if (next instanceof Error) throw next;
    return typeof next === 'function' ? next() : next;
  };
  return { fetchImpl, calls };
}

async function createTempEnv(t, content = ENV_CONTENT) {
  const dir = await mkdtemp(join(tmpdir(), 'meta-page-token-'));
  t.after(async () => {
    await rm(dir, { recursive: true, force: true });
  });
  const envPath = join(dir, '.env');
  await writeFile(envPath, content, 'utf8');
  return { dir, envPath };
}

async function runCli(envFilePath, overrides = {}) {
  const lines = [];
  const readCalls = [];
  const options = {
    environment: BASE_ENV,
    envFilePath,
    readShortLivedToken: async () => {
      readCalls.push(1);
      return SHORT_TOKEN;
    },
    writeLine: (line) => lines.push(line),
    now: () => NOW,
    ...overrides,
  };
  const exitCode = await runPageTokenAcquisitionCli(options);
  const output = lines.join('\n');
  return {
    exitCode,
    output,
    lines,
    readCalls,
    summary: lines.length === 1 ? JSON.parse(lines[0]) : null,
  };
}

function assertNoSecrets(output, extraSensitive = []) {
  for (const sensitive of [
    SHORT_TOKEN,
    LONG_TOKEN,
    PAGE_TOKEN,
    OTHER_PAGE_TOKEN,
    OLD_PAGE_TOKEN,
    BASE_ENV.META_APP_ID,
    BASE_ENV.META_APP_SECRET,
    'client_secret',
    'fb_exchange_token',
    'access_token=',
    'graph.facebook.com',
    'oauth/access_token',
    '/me/accounts',
    'Bearer ',
    'https://',
    ...extraSensitive,
  ]) {
    assert.equal(output.includes(sensitive), false, `output leaked ${sensitive}`);
  }
}

test('updateMetaPageAccessTokenAtomic replaces only the target key and preserves CRLF content', async (t) => {
  const { dir, envPath } = await createTempEnv(t);

  await updateMetaPageAccessTokenAtomic(envPath, PAGE_TOKEN);

  const updated = await readFile(envPath, 'utf8');
  const expected = ENV_CONTENT.replace(
    `META_PAGE_ACCESS_TOKEN=${OLD_PAGE_TOKEN}`,
    `META_PAGE_ACCESS_TOKEN=${PAGE_TOKEN}`
  );
  assert.equal(updated, expected);
  assert.deepEqual(await readdir(dir), ['.env']);
});

test('updateMetaPageAccessTokenAtomic appends the key when missing and preserves existing values', async (t) => {
  const { envPath } = await createTempEnv(t, 'FIRST=one\r\nSECOND=two');

  await updateMetaPageAccessTokenAtomic(envPath, PAGE_TOKEN);

  const updated = await readFile(envPath, 'utf8');
  assert.equal(updated, `FIRST=one\r\nSECOND=two\r\nMETA_PAGE_ACCESS_TOKEN=${PAGE_TOKEN}`);
  const parsed = parseDotenv(updated);
  assert.equal(parsed.FIRST, 'one');
  assert.equal(parsed.SECOND, 'two');
  assert.equal(parsed.META_PAGE_ACCESS_TOKEN, PAGE_TOKEN);
});

test('updateMetaPageAccessTokenAtomic fails closed on duplicate keys, invalid tokens, and missing files', async (t) => {
  const duplicate = await createTempEnv(t, 'A=1\nMETA_PAGE_ACCESS_TOKEN=one\nMETA_PAGE_ACCESS_TOKEN=two\n');
  await assert.rejects(
    updateMetaPageAccessTokenAtomic(duplicate.envPath, PAGE_TOKEN),
    (error) => error instanceof PageTokenAcquisitionError && error.code === 'ENV_TARGET_KEY_DUPLICATE'
  );
  assert.equal(await readFile(duplicate.envPath, 'utf8'), 'A=1\nMETA_PAGE_ACCESS_TOKEN=one\nMETA_PAGE_ACCESS_TOKEN=two\n');

  const invalid = await createTempEnv(t);
  for (const badToken of ['', 'bad token', 'line\nbreak', 'quote"token', 'hash#token']) {
    await assert.rejects(
      updateMetaPageAccessTokenAtomic(invalid.envPath, badToken),
      (error) => error instanceof PageTokenAcquisitionError && error.code === 'ENV_VALUE_INVALID'
    );
  }
  assert.equal(await readFile(invalid.envPath, 'utf8'), ENV_CONTENT);

  const missingPath = join(invalid.dir, 'missing.env');
  await assert.rejects(
    updateMetaPageAccessTokenAtomic(missingPath, PAGE_TOKEN),
    (error) => error instanceof PageTokenAcquisitionError && error.code === 'ENV_FILE_MISSING'
  );
});

test('runPageTokenAcquisitionCli exchanges token, calls /me/accounts with Bearer auth, and atomically saves the target page token', async (t) => {
  const { dir, envPath } = await createTempEnv(t);
  const fetchMock = makeFetchSequence([
    oauthSuccess(),
    accountsResponse([
      { id: '111111111111111', access_token: OTHER_PAGE_TOKEN },
      { id: TARGET_PAGE_ID, access_token: PAGE_TOKEN },
    ]),
  ]);

  const result = await runCli(envPath, { fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.summary, {
    status: 'success',
    pageMatched: true,
    pageTokenSaved: true,
    envVariable: META_PAGE_ACCESS_TOKEN_ENV,
  });
  assert.equal(result.lines.length, 1);
  assert.equal(result.readCalls.length, 1);
  assert.equal(fetchMock.calls.length, 2);
  assertNoSecrets(result.output);

  const exchangeCall = fetchMock.calls[0];
  assert.equal(exchangeCall.parsed.origin, 'https://graph.facebook.com');
  assert.equal(exchangeCall.parsed.pathname, '/v27.0/oauth/access_token');
  assert.equal(exchangeCall.parsed.searchParams.get('grant_type'), 'fb_exchange_token');
  assert.equal(exchangeCall.parsed.searchParams.get('client_id'), BASE_ENV.META_APP_ID);
  assert.equal(exchangeCall.parsed.searchParams.get('client_secret'), BASE_ENV.META_APP_SECRET);
  assert.equal(exchangeCall.parsed.searchParams.get('fb_exchange_token'), SHORT_TOKEN);

  const accountsCall = fetchMock.calls[1];
  assert.equal(accountsCall.parsed.origin, 'https://graph.facebook.com');
  assert.equal(accountsCall.parsed.pathname, '/v27.0/me/accounts');
  assert.equal(accountsCall.parsed.searchParams.get('fields'), 'id,access_token');
  assert.equal(accountsCall.parsed.searchParams.get('limit'), '100');
  assert.equal(accountsCall.parsed.searchParams.has('access_token'), false);
  assert.equal(accountsCall.url.includes(LONG_TOKEN), false);
  assert.equal(accountsCall.init.method, 'GET');
  assert.equal(accountsCall.init.redirect, 'manual');
  assert.equal(accountsCall.init.headers.authorization, `Bearer ${LONG_TOKEN}`);
  assert.equal(accountsCall.init.headers.accept, 'application/json');

  const updated = await readFile(envPath, 'utf8');
  const expected = ENV_CONTENT.replace(
    `META_PAGE_ACCESS_TOKEN=${OLD_PAGE_TOKEN}`,
    `META_PAGE_ACCESS_TOKEN=${PAGE_TOKEN}`
  );
  assert.equal(updated, expected);
  assert.equal(updated.includes(SHORT_TOKEN), false);
  assert.equal(updated.includes(LONG_TOKEN), false);
  assert.deepEqual(await readdir(dir), ['.env']);
});

test('runPageTokenAcquisitionCli follows /me/accounts cursors and finds exactly one target page', async (t) => {
  const { envPath } = await createTempEnv(t);
  const fetchMock = makeFetchSequence([
    oauthSuccess(),
    accountsResponse(
      [{ id: '111111111111111', access_token: OTHER_PAGE_TOKEN }],
      {
        next: 'https://graph.facebook.com/v27.0/me/accounts?after=cursor-one',
        cursors: { after: 'cursor-one' },
      }
    ),
    accountsResponse([{ id: TARGET_PAGE_ID, access_token: PAGE_TOKEN }]),
  ]);

  const result = await runCli(envPath, { fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 0);
  assert.equal(result.summary.status, 'success');
  assert.equal(fetchMock.calls.length, 3);
  assert.equal(fetchMock.calls[1].parsed.searchParams.has('after'), false);
  assert.equal(fetchMock.calls[2].parsed.searchParams.get('after'), 'cursor-one');
  assert.equal(fetchMock.calls[2].init.headers.authorization, `Bearer ${LONG_TOKEN}`);
  assert.equal(fetchMock.calls[2].url.includes(LONG_TOKEN), false);
  assertNoSecrets(result.output);

  const updated = await readFile(envPath, 'utf8');
  assert.equal(parseDotenv(updated).META_PAGE_ACCESS_TOKEN, PAGE_TOKEN);
});

test('runPageTokenAcquisitionCli fails when target page is missing and leaves env unchanged', async (t) => {
  const { envPath } = await createTempEnv(t);
  const fetchMock = makeFetchSequence([
    oauthSuccess(),
    accountsResponse([
      { id: '111111111111111', access_token: OTHER_PAGE_TOKEN },
      { id: '222222222222222', access_token: OTHER_PAGE_TOKEN },
    ]),
  ]);

  const result = await runCli(envPath, { fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, { status: 'failed', errorCode: 'PAGE_NOT_FOUND' });
  assertNoSecrets(result.output);
  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);
});

test('runPageTokenAcquisitionCli fails when the target page appears more than once and leaves env unchanged', async (t) => {
  const { envPath } = await createTempEnv(t);
  const fetchMock = makeFetchSequence([
    oauthSuccess(),
    accountsResponse([
      { id: TARGET_PAGE_ID, access_token: PAGE_TOKEN },
      { id: TARGET_PAGE_ID, access_token: OTHER_PAGE_TOKEN },
    ]),
  ]);

  const result = await runCli(envPath, { fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, { status: 'failed', errorCode: 'PAGE_MATCH_NOT_UNIQUE' });
  assertNoSecrets(result.output);
  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);
});

test('runPageTokenAcquisitionCli rejects an invalid target page access token and leaves env unchanged', async (t) => {
  const { envPath } = await createTempEnv(t);
  for (const targetItem of [
    { id: TARGET_PAGE_ID },
    { id: TARGET_PAGE_ID, access_token: 'bad token' },
  ]) {
    const fetchMock = makeFetchSequence([
      oauthSuccess(),
      accountsResponse([targetItem]),
    ]);
    const result = await runCli(envPath, { fetchImpl: fetchMock.fetchImpl });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.summary, { status: 'failed', errorCode: 'PAGE_ACCESS_TOKEN_INVALID' });
    assertNoSecrets(result.output);
    assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);
  }
});

test('runPageTokenAcquisitionCli fails closed before any fetch for missing config or invalid prompt input', async (t) => {
  const { envPath } = await createTempEnv(t);

  const missingSecretFetch = makeFetchSequence([]);
  const missingSecret = await runCli(envPath, {
    environment: { ...BASE_ENV, META_APP_SECRET: undefined },
    fetchImpl: missingSecretFetch.fetchImpl,
  });
  assert.equal(missingSecret.exitCode, 1);
  assert.deepEqual(missingSecret.summary, { status: 'failed', errorCode: 'META_APP_SECRET_MISSING' });
  assert.equal(missingSecret.readCalls.length, 0);
  assert.equal(missingSecretFetch.calls.length, 0);
  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);

  const promptFailureFetch = makeFetchSequence([]);
  const promptFailure = await runCli(envPath, {
    readShortLivedToken: async () => { throw new Error('raw prompt detail'); },
    fetchImpl: promptFailureFetch.fetchImpl,
  });
  assert.equal(promptFailure.exitCode, 1);
  assert.deepEqual(promptFailure.summary, { status: 'failed', errorCode: 'SHORT_LIVED_TOKEN_PROMPT_FAILED' });
  assert.equal(promptFailure.output.includes('raw prompt detail'), false);
  assert.equal(promptFailureFetch.calls.length, 0);

  const invalidTokenFetch = makeFetchSequence([]);
  const invalidToken = await runCli(envPath, {
    readShortLivedToken: async () => 'bad token with spaces',
    fetchImpl: invalidTokenFetch.fetchImpl,
  });
  assert.equal(invalidToken.exitCode, 1);
  assert.deepEqual(invalidToken.summary, { status: 'failed', errorCode: 'SHORT_LIVED_TOKEN_INVALID' });
  assert.equal(invalidTokenFetch.calls.length, 0);
  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);
});

test('runPageTokenAcquisitionCli maps OAuth exchange errors to safe diagnostic fields without modifying env', async (t) => {
  const { envPath } = await createTempEnv(t);
  const rawMessage = `provider detail ${SHORT_TOKEN} ${BASE_ENV.META_APP_SECRET}`;
  const fetchMock = makeFetchSequence([
    jsonResponse({
      error: {
        message: rawMessage,
        type: 'OAuthException',
        code: 1,
        error_subcode: 458,
        fbtrace_id: 'AbCd_123+/=-xyz',
      },
    }, 400),
  ]);

  const result = await runCli(envPath, { fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, {
    status: 'failed',
    errorCode: 'META_TOKEN_EXCHANGE_FAILED',
    httpStatus: 400,
    metaErrorCode: 1,
    metaErrorSubcode: 458,
    metaFbTraceId: 'AbCd_123+/=-xyz',
  });
  assert.equal(fetchMock.calls.length, 1);
  assertNoSecrets(result.output, [rawMessage, 'OAuthException']);
  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);
});

test('runPageTokenAcquisitionCli maps /me/accounts errors, redirects, and network failures safely without modifying env', async (t) => {
  const { envPath } = await createTempEnv(t);
  const rawMessage = `accounts failure ${LONG_TOKEN} ${BASE_ENV.META_APP_SECRET}`;

  const errorFetch = makeFetchSequence([
    oauthSuccess(),
    jsonResponse({
      error: {
        message: rawMessage,
        type: 'OAuthException',
        code: 190,
        error_subcode: 463,
        fbtrace_id: 'TraceAccounts123',
      },
    }, 400),
  ]);
  const errorResult = await runCli(envPath, { fetchImpl: errorFetch.fetchImpl });
  assert.equal(errorResult.exitCode, 1);
  assert.deepEqual(errorResult.summary, {
    status: 'failed',
    errorCode: 'META_ACCOUNTS_REQUEST_FAILED',
    httpStatus: 400,
    metaErrorCode: 190,
    metaErrorSubcode: 463,
    metaFbTraceId: 'TraceAccounts123',
  });
  assertNoSecrets(errorResult.output, [rawMessage, 'OAuthException']);
  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);

  const redirectUrl = `https://evil.example/callback?access_token=${LONG_TOKEN}&client_secret=${BASE_ENV.META_APP_SECRET}`;
  const redirectFetch = makeFetchSequence([
    oauthSuccess(),
    new Response(null, { status: 302, headers: { location: redirectUrl } }),
  ]);
  const redirectResult = await runCli(envPath, { fetchImpl: redirectFetch.fetchImpl });
  assert.equal(redirectResult.exitCode, 1);
  assert.deepEqual(redirectResult.summary, {
    status: 'failed',
    errorCode: 'META_ACCOUNTS_REDIRECT_REJECTED',
    httpStatus: 302,
  });
  assertNoSecrets(redirectResult.output, [rawMessage, 'evil.example']);
  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);

  const networkFetch = makeFetchSequence([
    oauthSuccess(),
    new Error(`network failed ${LONG_TOKEN}`),
  ]);
  const networkResult = await runCli(envPath, { fetchImpl: networkFetch.fetchImpl });
  assert.equal(networkResult.exitCode, 1);
  assert.deepEqual(networkResult.summary, {
    status: 'failed',
    errorCode: 'META_ACCOUNTS_NETWORK_ERROR',
  });
  assertNoSecrets(networkResult.output, ['network failed']);
  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);
});

test('runPageTokenAcquisitionCli rejects malformed accounts responses and invalid paging without modifying env', async (t) => {
  const { envPath } = await createTempEnv(t);

  const badResponseFetch = makeFetchSequence([
    oauthSuccess(),
    jsonResponse({ data: 'not-an-array' }),
  ]);
  const badResponse = await runCli(envPath, { fetchImpl: badResponseFetch.fetchImpl });
  assert.equal(badResponse.exitCode, 1);
  assert.deepEqual(badResponse.summary, {
    status: 'failed',
    errorCode: 'META_ACCOUNTS_INVALID_RESPONSE',
    httpStatus: 200,
  });

  const badPagingFetch = makeFetchSequence([
    oauthSuccess(),
    accountsResponse(
      [{ id: '111111111111111', access_token: OTHER_PAGE_TOKEN }],
      { next: 'https://graph.facebook.com/v27.0/me/accounts?after=bad', cursors: {} }
    ),
  ]);
  const badPaging = await runCli(envPath, { fetchImpl: badPagingFetch.fetchImpl });
  assert.equal(badPaging.exitCode, 1);
  assert.deepEqual(badPaging.summary, { status: 'failed', errorCode: 'META_ACCOUNTS_INVALID_PAGING' });

  const repeatedCursorFetch = makeFetchSequence([
    oauthSuccess(),
    accountsResponse(
      [{ id: '111111111111111', access_token: OTHER_PAGE_TOKEN }],
      { next: 'https://graph.facebook.com/v27.0/me/accounts?after=loop', cursors: { after: 'loop' } }
    ),
    accountsResponse(
      [{ id: '222222222222222', access_token: OTHER_PAGE_TOKEN }],
      { next: 'https://graph.facebook.com/v27.0/me/accounts?after=loop', cursors: { after: 'loop' } }
    ),
  ]);
  const repeatedCursor = await runCli(envPath, { fetchImpl: repeatedCursorFetch.fetchImpl });
  assert.equal(repeatedCursor.exitCode, 1);
  assert.deepEqual(repeatedCursor.summary, { status: 'failed', errorCode: 'META_ACCOUNTS_INVALID_PAGING' });

  assert.equal(await readFile(envPath, 'utf8'), ENV_CONTENT);
});
