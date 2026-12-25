import test from 'node:test';
import assert from 'node:assert/strict';
import { createMetaGraphClient, GraphClientError } from '../server/src/meta/graphClient.ts';

const token = 'fixture-token-not-a-secret';
const pageId = '472557406152242';
const config = {
  pageId,
  graphApiVersion: 'v27.0',
  pageAccessToken: token,
  pageSize: 50,
  maxPages: 5,
  retryCount: 2,
  checkpointPath: 'C:\\temp\\sync-checkpoint.json',
};

function post(id) {
  return { id, message: 'fixture', created_time: '2026-12-18T10:00:00+07:00' };
}

function jsonResponse(payload, { status = 200, headers = {} } = {}) {
  return new Response(JSON.stringify(payload), { status, headers });
}

function nextUrl({ host = 'graph.facebook.com', path = `/v27.0/${pageId}/published_posts`, tokenValue = token, after = 'cursor-2' } = {}) {
  const url = new URL(`https://${host}${path}`);
  url.searchParams.set('after', after);
  url.searchParams.set('access_token', tokenValue);
  return url.toString();
}

function mockedClient(fetchImpl, extra = {}) {
  return createMetaGraphClient(config, {
    fetchImpl,
    sleep: async () => {},
    random: () => 0,
    ...extra,
  });
}

test('fetches and validates a successful first page', async () => {
  let requested;
  const client = mockedClient(async (url, init) => {
    requested = { url: new URL(url), init };
    return jsonResponse({ data: [post('post-1')], paging: {} });
  });
  const result = await client.fetchPosts();
  assert.deepEqual(result, { posts: [post('post-1')], pagesFetched: 1, hasMore: false });
  assert.equal(requested.url.protocol, 'https:');
  assert.equal(requested.url.hostname, 'graph.facebook.com');
  assert.equal(requested.url.pathname, `/v27.0/${pageId}/published_posts`);
  assert.equal(requested.url.searchParams.get('limit'), '50');
  assert.match(requested.url.searchParams.get('fields'), /full_picture/);
  assert.equal(requested.url.searchParams.has('access_token'), false);
  assert.equal(requested.init.headers.authorization, `Bearer ${token}`);
  assert.equal(requested.init.method, 'GET');
});

test('follows validated paging.next URLs across multiple pages', async () => {
  const requestedPaths = [];
  const client = mockedClient(async (url) => {
    const parsed = new URL(url);
    requestedPaths.push(parsed.searchParams.get('after'));
    if (requestedPaths.length === 1) return jsonResponse({ data: [post('p1')], paging: { next: nextUrl() } });
    return jsonResponse({ data: [post('p2')], paging: {} });
  });
  const result = await client.fetchPosts();
  assert.deepEqual(result.posts.map((item) => item.id), ['p1', 'p2']);
  assert.equal(result.pagesFetched, 2);
  assert.equal(result.hasMore, false);
  assert.deepEqual(requestedPaths, [null, 'cursor-2']);
});

test('stops at configured maximum pages and reports that more pages remain', async () => {
  let calls = 0;
  const client = createMetaGraphClient({ ...config, maxPages: 2 }, {
    fetchImpl: async () => {
    calls += 1;
    return jsonResponse({ data: [post(`p${calls}`)], paging: { next: nextUrl({ after: `c${calls}` }) } });
    },
    sleep: async () => {},
  });
  const result = await client.fetchPosts();
  assert.equal(calls, 2);
  assert.equal(result.pagesFetched, 2);
  assert.equal(result.hasMore, true);
});

test('rejects non-HTTPS, unexpected host, path, and Page continuation URLs before fetching', async (t) => {
  const cases = [
    ['non-HTTPS', nextUrl().replace('https:', 'http:')],
    ['unexpected host', nextUrl({ host: 'evil.example' })],
    ['unexpected path', nextUrl({ path: `/v27.0/999999999/published_posts` })],
    ['unexpected endpoint', nextUrl({ path: `/v27.0/${pageId}/photos` })],
    ['unexpected token', nextUrl({ tokenValue: 'different-token' })],
  ];
  for (const [label, continuation] of cases) {
    await t.test(label, async () => {
      let calls = 0;
      const client = mockedClient(async () => {
        calls += 1;
        return jsonResponse({ data: [], paging: { next: continuation } });
      });
      await assert.rejects(client.fetchPosts(), /paging.next|continuation URL/i);
      assert.equal(calls, 1);
    });
  }
});

test('retries network failures using the configured retry count', async () => {
  let calls = 0;
  const delays = [];
  const client = mockedClient(async () => {
    calls += 1;
    if (calls < 3) throw new TypeError(`network failure ${token}`);
    return jsonResponse({ data: [post('network-ok')] });
  }, { sleep: async (ms) => delays.push(ms), baseBackoffMs: 10 });
  const result = await client.fetchPosts();
  assert.equal(calls, 3);
  assert.deepEqual(delays, [10, 20]);
  assert.equal(result.posts[0].id, 'network-ok');
});

test('retries HTTP 5xx responses', async () => {
  let calls = 0;
  const client = mockedClient(async () => {
    calls += 1;
    return calls === 1 ? jsonResponse({ error: { message: 'temporary' } }, { status: 503 }) : jsonResponse({ data: [] });
  });
  const result = await client.fetchPosts();
  assert.equal(calls, 2);
  assert.deepEqual(result.posts, []);
});

test('does not retry authentication or permission errors', async () => {
  let calls = 0;
  const client = mockedClient(async () => {
    calls += 1;
    return jsonResponse({ error: { code: 190, type: 'OAuthException', message: `Invalid token ${token}` } }, { status: 400 });
  });
  await assert.rejects(client.fetchPosts(), (error) => {
    assert.ok(error instanceof GraphClientError);
    assert.equal(error.details.metaCode, 190);
    assert.equal(error.details.metaType, 'OAuthException');
    assert.equal(error.message.includes(token), false);
    return true;
  });
  assert.equal(calls, 1);
});

test('retries recognized Meta throttling errors', async () => {
  let calls = 0;
  const client = mockedClient(async () => {
    calls += 1;
    return calls === 1
      ? jsonResponse({ error: { code: 4, message: 'throttled' } }, { status: 400 })
      : jsonResponse({ data: [post('throttle-ok')] });
  });
  const result = await client.fetchPosts();
  assert.equal(calls, 2);
  assert.equal(result.posts[0].id, 'throttle-ok');
});

test('rejects malformed JSON without retrying', async () => {
  let calls = 0;
  const client = mockedClient(async () => {
    calls += 1;
    return new Response('{not-json', { status: 200 });
  });
  await assert.rejects(client.fetchPosts(), (error) => error.message.includes('malformed JSON'));
  assert.equal(calls, 1);
});

test('rejects malformed response data and paging structures', async (t) => {
  for (const payload of [{}, { data: 'bad' }, { data: [null] }, { data: [], paging: 'bad' }, { data: [], paging: { next: 42 } }]) {
    await t.test(JSON.stringify(payload), async () => {
      const client = mockedClient(async () => jsonResponse(payload));
      await assert.rejects(client.fetchPosts(), GraphClientError);
    });
  }
});

test('does not write logs or expose token in error object text', async () => {
  const originalLog = console.log;
  const originalError = console.error;
  const logged = [];
  console.log = (...args) => logged.push(args.join(' '));
  console.error = (...args) => logged.push(args.join(' '));
  try {
    const client = mockedClient(async () => jsonResponse({ error: { code: 100, message: `bad request ${token}` } }, { status: 400 }));
    await assert.rejects(client.fetchPosts(), (error) => {
      assert.equal(JSON.stringify(error).includes(token), false);
      assert.equal(error.message.includes(token), false);
      return true;
    });
    assert.deepEqual(logged, []);
  } finally {
    console.log = originalLog;
    console.error = originalError;
  }
});
