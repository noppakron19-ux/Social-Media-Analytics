import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import {
  loadTokenExchangeConfig,
  exchangeShortLivedToken,
  runTokenExchangeCli,
  TokenExchangeError,
} from '../server/src/meta/tokenExchange.ts';
import { readHiddenLine } from '../server/src/meta/hiddenInput.ts';

const BASE_ENV = Object.freeze({
  META_APP_ID: '1234567890',
  META_APP_SECRET: 'dummy-app-secret-for-tests',
  META_GRAPH_API_VERSION: 'v27.0',
});
const SHORT_TOKEN = 'short-lived-user-token-for-tests';
const LONG_TOKEN = 'long-lived-user-token-for-tests';
const NOW = Date.UTC(2026, 0, 1, 0, 0, 0);
const EXPIRES_IN = 5_183_944;

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function makeFetch(responseOrError) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push({ url: String(url), parsed: new URL(url), init });
    if (responseOrError instanceof Error) throw responseOrError;
    if (typeof responseOrError === 'function') return responseOrError();
    return responseOrError;
  };
  return { fetchImpl, calls };
}

async function runCli(overrides = {}) {
  const lines = [];
  const readCalls = [];
  const defaults = {
    environment: BASE_ENV,
    readShortLivedToken: async () => {
      readCalls.push(1);
      return SHORT_TOKEN;
    },
    writeLine: (line) => lines.push(line),
    now: () => NOW,
  };
  const options = { ...defaults, ...overrides };
  if (!('readShortLivedToken' in overrides)) options.readShortLivedToken = defaults.readShortLivedToken;
  const exitCode = await runTokenExchangeCli(options);
  const output = lines.join('\n');
  return {
    exitCode,
    output,
    summary: lines.length === 1 ? JSON.parse(lines[0]) : null,
    lines,
    readCalls,
  };
}

test('loadTokenExchangeConfig requires the exact server-side app variables and validates them', async (t) => {
  const valid = loadTokenExchangeConfig(BASE_ENV);
  assert.deepEqual(valid, {
    appId: BASE_ENV.META_APP_ID,
    appSecret: BASE_ENV.META_APP_SECRET,
    graphApiVersion: 'v27.0',
  });

  await t.test('missing app id', () => {
    assert.throws(
      () => loadTokenExchangeConfig({ ...BASE_ENV, META_APP_ID: undefined }),
      (error) => error instanceof TokenExchangeError && error.code === 'META_APP_ID_MISSING'
    );
  });

  await t.test('invalid app id', () => {
    assert.throws(
      () => loadTokenExchangeConfig({ ...BASE_ENV, META_APP_ID: 'not-numeric' }),
      (error) => error instanceof TokenExchangeError && error.code === 'META_APP_ID_INVALID'
    );
  });

  await t.test('missing app secret', () => {
    assert.throws(
      () => loadTokenExchangeConfig({ ...BASE_ENV, META_APP_SECRET: '   ' }),
      (error) => error instanceof TokenExchangeError && error.code === 'META_APP_SECRET_MISSING'
    );
  });

  await t.test('invalid app secret with whitespace', () => {
    assert.throws(
      () => loadTokenExchangeConfig({ ...BASE_ENV, META_APP_SECRET: 'bad secret' }),
      (error) => error instanceof TokenExchangeError && error.code === 'META_APP_SECRET_INVALID'
    );
  });

  await t.test('missing graph version', () => {
    assert.throws(
      () => loadTokenExchangeConfig({ ...BASE_ENV, META_GRAPH_API_VERSION: undefined }),
      (error) => error instanceof TokenExchangeError && error.code === 'META_GRAPH_API_VERSION_MISSING'
    );
  });

  await t.test('invalid graph version', () => {
    assert.throws(
      () => loadTokenExchangeConfig({ ...BASE_ENV, META_GRAPH_API_VERSION: '27.0' }),
      (error) => error instanceof TokenExchangeError && error.code === 'META_GRAPH_API_VERSION_INVALID'
    );
  });

  await t.test('error messages never contain the app secret', () => {
    try {
      loadTokenExchangeConfig({ ...BASE_ENV, META_APP_SECRET: 'secret with space' });
      assert.fail('expected error');
    } catch (error) {
      assert.equal(error instanceof TokenExchangeError, true);
      assert.equal(String(error.message).includes('secret with space'), false);
    }
  });
});

test('exchangeShortLivedToken calls the Meta OAuth endpoint once with the expected request', async () => {
  const fetchMock = makeFetch(jsonResponse({ access_token: LONG_TOKEN, token_type: 'bearer', expires_in: EXPIRES_IN }));
  const config = loadTokenExchangeConfig(BASE_ENV);
  const result = await exchangeShortLivedToken(config, SHORT_TOKEN, {
    fetchImpl: fetchMock.fetchImpl,
    now: () => NOW,
  });

  assert.deepEqual(result, {
    accessToken: LONG_TOKEN,
    expiresInSeconds: EXPIRES_IN,
    expiresAt: new Date(NOW + EXPIRES_IN * 1000).toISOString(),
  });
  assert.equal(fetchMock.calls.length, 1);

  const call = fetchMock.calls[0];
  assert.equal(call.parsed.protocol, 'https:');
  assert.equal(call.parsed.hostname, 'graph.facebook.com');
  assert.equal(call.parsed.pathname, '/v27.0/oauth/access_token');
  assert.equal(call.parsed.searchParams.get('grant_type'), 'fb_exchange_token');
  assert.equal(call.parsed.searchParams.get('client_id'), BASE_ENV.META_APP_ID);
  assert.equal(call.parsed.searchParams.get('client_secret'), BASE_ENV.META_APP_SECRET);
  assert.equal(call.parsed.searchParams.get('fb_exchange_token'), SHORT_TOKEN);
  assert.equal(call.init.method, 'GET');
  assert.equal(call.init.redirect, 'manual');
  assert.equal(call.init.headers.accept, 'application/json');
  assert.equal(call.init.signal instanceof AbortSignal, true);
});

test('exchangeShortLivedToken accepts numeric-string expires_in', async () => {
  const fetchMock = makeFetch(jsonResponse({ access_token: LONG_TOKEN, expires_in: String(EXPIRES_IN) }));
  const config = loadTokenExchangeConfig(BASE_ENV);
  const result = await exchangeShortLivedToken(config, SHORT_TOKEN, {
    fetchImpl: fetchMock.fetchImpl,
    now: () => NOW,
  });
  assert.equal(result.expiresInSeconds, EXPIRES_IN);
  assert.equal(result.expiresAt, new Date(NOW + EXPIRES_IN * 1000).toISOString());
});

test('CLI success emits only status and expiry, never tokens, app secret, app id, or URL', async () => {
  const fetchMock = makeFetch(jsonResponse({ access_token: LONG_TOKEN, token_type: 'bearer', expires_in: EXPIRES_IN }));
  const result = await runCli({ fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 0);
  assert.deepEqual(result.summary, {
    status: 'success',
    expiresInSeconds: EXPIRES_IN,
    expiresAt: new Date(NOW + EXPIRES_IN * 1000).toISOString(),
  });
  assert.equal(result.lines.length, 1);
  for (const sensitive of [
    SHORT_TOKEN,
    LONG_TOKEN,
    BASE_ENV.META_APP_SECRET,
    BASE_ENV.META_APP_ID,
    'client_secret',
    'fb_exchange_token',
    'graph.facebook.com',
    'oauth/access_token',
    'http',
  ]) {
    assert.equal(result.output.includes(sensitive), false, `output leaked ${sensitive}`);
  }
});

test('CLI fails closed before prompting when required env variables are missing', async () => {
  const fetchMock = makeFetch(jsonResponse({ access_token: LONG_TOKEN, expires_in: EXPIRES_IN }));
  const result = await runCli({
    environment: { ...BASE_ENV, META_APP_SECRET: undefined },
    fetchImpl: fetchMock.fetchImpl,
  });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, { status: 'failed', errorCode: 'META_APP_SECRET_MISSING' });
  assert.equal(result.readCalls.length, 0);
  assert.equal(fetchMock.calls.length, 0);
});

test('CLI maps hidden prompt failure and invalid short-lived tokens to safe errors without fetching', async () => {
  const fetchMock = makeFetch(jsonResponse({ access_token: LONG_TOKEN, expires_in: EXPIRES_IN }));
  const promptFailure = await runCli({
    fetchImpl: fetchMock.fetchImpl,
    readShortLivedToken: async () => { throw new Error('raw prompt secret detail'); },
  });
  assert.equal(promptFailure.exitCode, 1);
  assert.deepEqual(promptFailure.summary, { status: 'failed', errorCode: 'SHORT_LIVED_TOKEN_PROMPT_FAILED' });
  assert.equal(promptFailure.output.includes('raw prompt secret detail'), false);
  assert.equal(fetchMock.calls.length, 0);

  for (const badToken of ['', '   ', 'token with whitespace', 'line\nbreak']) {
    const invalid = await runCli({
      fetchImpl: fetchMock.fetchImpl,
      readShortLivedToken: async () => badToken,
    });
    assert.equal(invalid.exitCode, 1);
    assert.deepEqual(invalid.summary, { status: 'failed', errorCode: 'SHORT_LIVED_TOKEN_INVALID' });
    if (badToken.trim()) assert.equal(invalid.output.includes(badToken.trim()), false);
  }
  assert.equal(fetchMock.calls.length, 0);
});

test('CLI rejects redirects without following them or leaking the location URL', async () => {
  const redirectUrl = 'https://evil.example/callback?client_secret=dummy-app-secret-for-tests';
  const fetchMock = makeFetch(new Response(null, { status: 302, headers: { location: redirectUrl } }));
  const result = await runCli({ fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, {
    status: 'failed',
    errorCode: 'META_TOKEN_EXCHANGE_REDIRECT_REJECTED',
    httpStatus: 302,
  });
  assert.equal(fetchMock.calls.length, 1);
  assert.equal(result.output.includes('evil.example'), false);
  assert.equal(result.output.includes(BASE_ENV.META_APP_SECRET), false);
});

test('CLI maps Meta OAuth error responses to a safe code and numeric Meta code only', async () => {
  const response = jsonResponse({
    error: {
      message: `Invalid token ${SHORT_TOKEN} for secret ${BASE_ENV.META_APP_SECRET}`,
      type: 'OAuthException',
      code: 190,
    },
  }, 400);
  const fetchMock = makeFetch(response);
  const result = await runCli({ fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, {
    status: 'failed',
    errorCode: 'META_TOKEN_EXCHANGE_FAILED',
    httpStatus: 400,
    metaErrorCode: 190,
  });
  assert.equal(fetchMock.calls.length, 1);
  assert.equal(result.output.includes(SHORT_TOKEN), false);
  assert.equal(result.output.includes(BASE_ENV.META_APP_SECRET), false);
  assert.equal(result.output.includes('OAuthException'), false);
});

test('CLI fails closed on HTTP 200 with a Meta error object', async () => {
  const fetchMock = makeFetch(jsonResponse({ error: { message: 'bad', code: 190 } }));
  const result = await runCli({ fetchImpl: fetchMock.fetchImpl });
  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, {
    status: 'failed',
    errorCode: 'META_TOKEN_EXCHANGE_FAILED',
    httpStatus: 200,
    metaErrorCode: 190,
  });
  assert.equal(fetchMock.calls.length, 1);
});

test('CLI includes safe Meta error_subcode and fbtrace_id without exposing raw error details', async () => {
  const rawMessage = `raw provider detail ${SHORT_TOKEN} ${BASE_ENV.META_APP_SECRET}`;
  const response = jsonResponse({
    error: {
      message: rawMessage,
      type: 'OAuthException',
      code: 1,
      error_subcode: 458,
      fbtrace_id: 'AbCd_123+/=-xyz',
    },
  }, 400);
  const fetchMock = makeFetch(response);
  const result = await runCli({ fetchImpl: fetchMock.fetchImpl });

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
  for (const sensitive of [rawMessage, SHORT_TOKEN, BASE_ENV.META_APP_SECRET, 'OAuthException', 'client_secret']) {
    assert.equal(result.output.includes(sensitive), false, `output leaked ${sensitive}`);
  }
});

test('CLI omits Meta diagnostic fields when error_subcode and fbtrace_id are absent', async () => {
  const fetchMock = makeFetch(jsonResponse({
    error: { message: 'provider detail not shown', type: 'OAuthException', code: 190 },
  }, 400));
  const result = await runCli({ fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, {
    status: 'failed',
    errorCode: 'META_TOKEN_EXCHANGE_FAILED',
    httpStatus: 400,
    metaErrorCode: 190,
  });
  assert.equal('metaErrorSubcode' in result.summary, false);
  assert.equal('metaFbTraceId' in result.summary, false);
  assert.equal(result.output.includes('provider detail not shown'), false);
});

test('CLI ignores non-numeric error_subcode and malformed or oversized fbtrace_id values', async () => {
  const invalidCases = [
    { error_subcode: '458' },
    { error_subcode: 458.5 },
    { error_subcode: Number.MAX_SAFE_INTEGER + 1 },
    { error_subcode: null },
    { fbtrace_id: '' },
    { fbtrace_id: 'has space' },
    { fbtrace_id: 'line\nbreak' },
    { fbtrace_id: 'bad@char' },
    { fbtrace_id: 'x'.repeat(129) },
    { fbtrace_id: 12345 },
    { fbtrace_id: null },
  ];

  for (const fields of invalidCases) {
    const fetchMock = makeFetch(jsonResponse({
      error: {
        message: 'raw provider message',
        type: 'OAuthException',
        code: 190,
        ...fields,
      },
    }, 400));
    const result = await runCli({ fetchImpl: fetchMock.fetchImpl });

    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.summary, {
      status: 'failed',
      errorCode: 'META_TOKEN_EXCHANGE_FAILED',
      httpStatus: 400,
      metaErrorCode: 190,
    });
    assert.equal('metaErrorSubcode' in result.summary, false);
    assert.equal('metaFbTraceId' in result.summary, false);
    assert.equal(result.output.includes('raw provider message'), false);
  }
});

test('CLI accepts the maximum allowed fbtrace_id length and preserves safe characters', async () => {
  const boundaryTraceId = 'A1b2_C3d4-+/=' + 'A'.repeat(128 - 13);
  assert.equal(boundaryTraceId.length, 128);

  const fetchMock = makeFetch(jsonResponse({
    error: { code: 1, fbtrace_id: boundaryTraceId },
  }, 400));
  const result = await runCli({ fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, {
    status: 'failed',
    errorCode: 'META_TOKEN_EXCHANGE_FAILED',
    httpStatus: 400,
    metaErrorCode: 1,
    metaFbTraceId: boundaryTraceId,
  });
});

test('TokenExchangeError validates Meta diagnostic fields in its constructor', () => {
  const valid = new TokenExchangeError('META_TOKEN_EXCHANGE_FAILED', {
    metaErrorCode: 1,
    metaErrorSubcode: 458,
    metaFbTraceId: 'A2XXlvhri+g',
  });
  assert.equal(valid.metaErrorCode, 1);
  assert.equal(valid.metaErrorSubcode, 458);
  assert.equal(valid.metaFbTraceId, 'A2XXlvhri+g');

  const invalid = new TokenExchangeError('META_TOKEN_EXCHANGE_FAILED', {
    metaErrorCode: 1,
    metaErrorSubcode: 4.5,
    metaFbTraceId: 'contains whitespace',
  });
  assert.equal(invalid.metaErrorSubcode, null);
  assert.equal(invalid.metaFbTraceId, null);
});

test('CLI maps network failures to a fixed safe code without raw error details', async () => {
  const fetchMock = makeFetch(new Error(`request failed for ${BASE_ENV.META_APP_SECRET}`));
  const result = await runCli({ fetchImpl: fetchMock.fetchImpl });

  assert.equal(result.exitCode, 1);
  assert.deepEqual(result.summary, {
    status: 'failed',
    errorCode: 'META_TOKEN_EXCHANGE_NETWORK_ERROR',
  });
  assert.equal(fetchMock.calls.length, 1);
  assert.equal(result.output.includes('request failed'), false);
  assert.equal(result.output.includes(BASE_ENV.META_APP_SECRET), false);
});

test('CLI rejects malformed or incomplete Meta responses without leaking payload values', async () => {
  const cases = [
    { response: new Response('not-json', { status: 200 }), expectedCode: 'META_TOKEN_EXCHANGE_INVALID_RESPONSE', expectedStatus: 200 },
    { response: jsonResponse({ token_type: 'bearer', expires_in: EXPIRES_IN }), expectedCode: 'META_TOKEN_EXCHANGE_INVALID_RESPONSE', expectedStatus: 200 },
    { response: jsonResponse({ access_token: 'has whitespace', expires_in: EXPIRES_IN }), expectedCode: 'META_TOKEN_EXCHANGE_INVALID_RESPONSE', expectedStatus: 200 },
    { response: jsonResponse({ access_token: LONG_TOKEN }), expectedCode: 'META_TOKEN_EXCHANGE_INVALID_RESPONSE', expectedStatus: 200 },
    { response: jsonResponse({ access_token: LONG_TOKEN, expires_in: 0 }), expectedCode: 'META_TOKEN_EXCHANGE_INVALID_RESPONSE', expectedStatus: 200 },
    { response: jsonResponse({ access_token: LONG_TOKEN, expires_in: 'never' }), expectedCode: 'META_TOKEN_EXCHANGE_INVALID_RESPONSE', expectedStatus: 200 },
    { response: new Response('upstream error text', { status: 502 }), expectedCode: 'META_TOKEN_EXCHANGE_FAILED', expectedStatus: 502 },
  ];

  for (const item of cases) {
    const fetchMock = makeFetch(item.response);
    const result = await runCli({ fetchImpl: fetchMock.fetchImpl });
    assert.equal(result.exitCode, 1);
    assert.deepEqual(result.summary, {
      status: 'failed',
      errorCode: item.expectedCode,
      httpStatus: item.expectedStatus,
    });
    assert.equal(fetchMock.calls.length, 1);
    assert.equal(result.output.includes('upstream error text'), false);
    assert.equal(result.output.includes('not-json'), false);
    assert.equal(result.output.includes('has whitespace'), false);
    assert.equal(result.output.includes(LONG_TOKEN), false);
  }
});

test('exchangeShortLivedToken rejects whitespace-containing short-lived tokens locally', async () => {
  const fetchMock = makeFetch(jsonResponse({ access_token: LONG_TOKEN, expires_in: EXPIRES_IN }));
  await assert.rejects(
    exchangeShortLivedToken(loadTokenExchangeConfig(BASE_ENV), 'bad token', { fetchImpl: fetchMock.fetchImpl }),
    (error) => error instanceof TokenExchangeError && error.code === 'SHORT_LIVED_TOKEN_INVALID'
  );
  assert.equal(fetchMock.calls.length, 0);
});

class FakeTtyInput extends EventEmitter {
  constructor() {
    super();
    this.isTTY = true;
    this.rawModes = [];
    this.encoding = null;
    this.resumed = 0;
    this.paused = 0;
  }

  setRawMode(mode) {
    this.rawModes.push(mode);
    return this;
  }

  setEncoding(encoding) {
    this.encoding = encoding;
    return this;
  }

  resume() {
    this.resumed += 1;
    return this;
  }

  pause() {
    this.paused += 1;
    return this;
  }
}

function makeOutput() {
  let text = '';
  return {
    write(chunk) {
      text += chunk;
      return true;
    },
    get text() {
      return text;
    },
  };
}

test('readHiddenLine reads a TTY line without echoing typed characters and supports backspace', async () => {
  const input = new FakeTtyInput();
  const output = makeOutput();
  const resultPromise = readHiddenLine('Token: ', { input, output });
  input.emit('data', 'sec');
  input.emit('data', '\u007f');
  input.emit('data', 'cret-token\r');
  const value = await resultPromise;

  assert.equal(value, 'secret-token');
  assert.equal(output.text, 'Token: \n');
  assert.equal(output.text.includes('secret-token'), false);
  assert.deepEqual(input.rawModes, [true, false]);
  assert.equal(input.encoding, 'utf8');
  assert.equal(input.resumed, 1);
  assert.equal(input.paused, 1);
});

test('readHiddenLine rejects Ctrl+C and non-TTY input without exposing typed values', async () => {
  const input = new FakeTtyInput();
  const output = makeOutput();
  const cancelled = readHiddenLine('Token: ', { input, output });
  input.emit('data', 'private-value\u0003');
  await assert.rejects(cancelled, /HIDDEN_INPUT_CANCELLED/);
  assert.equal(output.text.includes('private-value'), false);
  assert.deepEqual(input.rawModes, [true, false]);

  const nonTty = new FakeTtyInput();
  nonTty.isTTY = false;
  const nonTtyOutput = makeOutput();
  await assert.rejects(
    readHiddenLine('Token: ', { input: nonTty, output: nonTtyOutput }),
    /HIDDEN_INPUT_REQUIRES_TTY/
  );
  assert.equal(nonTtyOutput.text, '');
});
