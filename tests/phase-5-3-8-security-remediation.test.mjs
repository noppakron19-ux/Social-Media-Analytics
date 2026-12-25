import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetaGraphClient, GraphClientError } from '../server/src/meta/graphClient.ts';

const secret = 'fixture-secret-token-93847';
const pageId = '472557406152242';
const config = {
  pageId,
  graphApiVersion: 'v27.0',
  pageAccessToken: secret,
  pageSize: 50,
  maxPages: 5,
  retryCount: 2,
  checkpointPath: 'C:\\tmp\\checkpoint',
};

test('rejects redirects without fetching the redirect target host', async () => {
  const calls = [];
  const logs = [];
  const originalLog = console.log;
  const originalError = console.error;
  console.log = (...args) => logs.push(args.join(' '));
  console.error = (...args) => logs.push(args.join(' '));
  try {
    const client = createMetaGraphClient(config, {
      fetchImpl: async (url, init) => {
        calls.push({ url: String(url), init });
        return new Response(null, {
          status: 302,
          headers: { location: `https://evil.example/steal?access_token=${secret}` },
        });
      },
      sleep: async () => {},
    });
    await assert.rejects(client.fetchPage(), (error) => {
      assert.ok(error instanceof GraphClientError);
      assert.match(error.message, /redirect was rejected/);
      assert.equal(error.details.httpStatus, 302);
      assert.equal(JSON.stringify(error).includes(secret), false);
      assert.equal(error.message.includes('evil.example'), false);
      return true;
    });
    assert.equal(calls.length, 1);
    assert.equal(new URL(calls[0].url).hostname, 'graph.facebook.com');
    assert.equal(calls[0].init.redirect, 'manual');
    assert.equal(calls[0].init.headers.authorization, `Bearer ${secret}`);
    assert.equal(logs.length, 0);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});

test('does not retry or issue a second request after a redirect response', async () => {
  let calls = 0;
  const client = createMetaGraphClient(config, {
    fetchImpl: async () => {
      calls += 1;
      return new Response(null, { status: 307, headers: { location: 'https://unexpected.example/redirect' } });
    },
    sleep: async () => {},
  });
  await assert.rejects(client.fetchPage(), /redirect was rejected/);
  assert.equal(calls, 1);
});
