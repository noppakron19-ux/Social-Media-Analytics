import test from 'node:test';
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { loadSyncConfig, SYNC_DEFAULTS, TARGET_FACEBOOK_PAGE_ID } from '../server/src/sync/syncConfig.ts';
import { classifyPostType, mapMetaPost, mapMetaPosts, PostMappingError } from '../server/src/sync/postMapper.ts';

const pageUuid = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';
const validPost = {
  id: '472557406152242_900000000000001',
  message: 'ตัวอย่างข้อความจาก fixture',
  created_time: '2026-12-18T10:15:30+07:00',
  permalink_url: 'https://www.facebook.com/example/posts/900000000000001',
  full_picture: 'https://scontent.example.test/image.jpg',
  shares: { count: 8 },
  likes: { summary: { total_count: 21 } },
  comments: { summary: { total_count: 4 } },
  attachments: { data: [{ media_type: 'photo', type: 'photo' }] },
};

function configEnvironment(overrides = {}) {
  return {
    TRACKED_FACEBOOK_PAGE_ID: TARGET_FACEBOOK_PAGE_ID,
    META_GRAPH_API_VERSION: 'v27.0',
    META_PAGE_ACCESS_TOKEN: 'fixture-token-not-a-credential',
    META_SYNC_CHECKPOINT_PATH: resolve('test-data', 'sync-checkpoint.json'),
    ...overrides,
  };
}

test('maps a valid Meta Post to the confirmed PostgreSQL input contract', () => {
  const mapped = mapMetaPost(validPost, pageUuid);
  assert.deepEqual(mapped, {
    facebook_post_id: validPost.id,
    page_id: pageUuid,
    message: validPost.message,
    created_time: '2026-12-18T03:15:30.000Z',
    post_type: 'photo',
    permalink_url: validPost.permalink_url,
    media_url: validPost.full_picture,
    like_count: 21,
    share_count: 8,
    comment_count: 4,
  });
  assert.equal(Object.hasOwn(mapped, 'created_at'), false);
});

test('rejects a missing Facebook Post ID', () => {
  assert.throws(
    () => mapMetaPost({ ...validPost, id: undefined }, pageUuid),
    (error) => error instanceof PostMappingError && error.code === 'INVALID_FACEBOOK_POST_ID'
  );
});

test('rejects created_time without timezone or with invalid calendar/time values', () => {
  for (const value of ['2026-12-18T10:15:30', '2026-02-30T10:15:30Z', 'invalid']) {
    assert.throws(
      () => mapMetaPost({ ...validPost, created_time: value }, pageUuid),
      (error) => error instanceof PostMappingError && error.code === 'INVALID_CREATED_TIME'
    );
  }
});

test('rejects an invalid internal Page UUID', () => {
  assert.throws(
    () => mapMetaPost(validPost, 'not-a-uuid'),
    (error) => error instanceof PostMappingError && error.code === 'INVALID_PAGE_ID'
  );
});

test('maps invalid engagement values to NULL rather than zero', () => {
  const mapped = mapMetaPost({
    ...validPost,
    likes: { summary: { total_count: -1 } },
    shares: { count: 'not-a-count' },
    comments: { summary: { total_count: 1.5 } },
  }, pageUuid);
  assert.equal(mapped.like_count, null);
  assert.equal(mapped.share_count, null);
  assert.equal(mapped.comment_count, null);
});

test('maps PostgreSQL integer overflow engagement values to NULL', () => {
  const mapped = mapMetaPost({
    ...validPost,
    likes: { summary: { total_count: 2_147_483_648 } },
    shares: { count: '9007199254740992' },
    comments: { summary: { total_count: Number.MAX_SAFE_INTEGER + 1 } },
  }, pageUuid);
  assert.equal(mapped.like_count, null);
  assert.equal(mapped.share_count, null);
  assert.equal(mapped.comment_count, null);
});

test('maps missing message, permalink and media to NULL', () => {
  const mapped = mapMetaPost({
    id: validPost.id,
    created_time: validPost.created_time,
  }, pageUuid);
  assert.equal(mapped.message, null);
  assert.equal(mapped.permalink_url, null);
  assert.equal(mapped.media_url, null);
  assert.equal(mapped.post_type, null);
});

test('does not synthesize fake URLs and rejects invalid optional URL fields', () => {
  const mapped = mapMetaPost({
    ...validPost,
    permalink_url: 'javascript:alert(1)',
    full_picture: 'not a URL',
    attachments: { data: [{ media: { image: { src: 'http://insecure.example.test/image.jpg' } } }] },
  }, pageUuid);
  assert.equal(mapped.permalink_url, null);
  assert.equal(mapped.media_url, null);
});

test('classifies all supported attachment kinds and returns null without evidence', () => {
  const cases = [
    [{ attachments: { data: [{ media_type: 'video', type: 'reel' }] } }, 'reels'],
    [{ attachments: { data: [{ type: 'share_story' }] } }, 'shared'],
    [{ attachments: { data: [{ media_type: 'video' }] } }, 'video'],
    [{ attachments: { data: [{ media_type: 'photo' }] } }, 'photo'],
    [{ attachments: { data: [{ type: 'link' }] } }, 'link'],
    [{ message: 'ข้อความ' }, 'text'],
    [{ attachments: { data: [{ type: 'unrecognized' }] } }, 'unknown'],
    [{}, null],
  ];
  for (const [post, expected] of cases) assert.equal(classifyPostType(post), expected);
});

test('deduplicates Facebook Post IDs and keeps the latest occurrence', () => {
  const first = { ...validPost, message: 'รุ่นแรก' };
  const last = { ...validPost, message: 'รุ่นล่าสุด' };
  const result = mapMetaPosts([first, last], pageUuid);
  assert.equal(result.posts.length, 1);
  assert.equal(result.duplicateCount, 1);
  assert.equal(result.failedCount, 0);
  assert.equal(result.posts[0].message, 'รุ่นล่าสุด');
});

test('counts duplicate invalid Facebook Post IDs once at the first failing occurrence', () => {
  const invalid = { ...validPost, created_time: 'not-a-timestamp' };
  const result = mapMetaPosts([invalid, { ...invalid, message: 'second invalid occurrence' }], pageUuid);
  assert.equal(result.posts.length, 0);
  assert.equal(result.duplicateCount, 0);
  assert.equal(result.failedCount, 1);
  assert.deepEqual(result.failures, [{ index: 0, code: 'INVALID_CREATED_TIME' }]);
});

test('lets a valid occurrence win over invalid duplicates of the same Facebook Post ID', () => {
  const invalid = { ...validPost, created_time: 'not-a-timestamp' };
  const first = { ...validPost, message: 'valid-first' };
  const last = { ...validPost, message: 'valid-last' };

  const invalidThenValid = mapMetaPosts([invalid, first], pageUuid);
  assert.equal(invalidThenValid.posts.length, 1);
  assert.equal(invalidThenValid.posts[0].message, 'valid-first');
  assert.equal(invalidThenValid.failedCount, 0);
  assert.deepEqual(invalidThenValid.failures, []);

  const validThenInvalid = mapMetaPosts([first, invalid], pageUuid);
  assert.equal(validThenInvalid.posts.length, 1);
  assert.equal(validThenInvalid.posts[0].message, 'valid-first');
  assert.equal(validThenInvalid.failedCount, 0);
  assert.deepEqual(validThenInvalid.failures, []);

  const mixedWithValidDuplicate = mapMetaPosts([invalid, first, { ...invalid, message: 'invalid-middle' }, last], pageUuid);
  assert.equal(mixedWithValidDuplicate.posts.length, 1);
  assert.equal(mixedWithValidDuplicate.posts[0].message, 'valid-last');
  assert.equal(mixedWithValidDuplicate.duplicateCount, 1);
  assert.equal(mixedWithValidDuplicate.failedCount, 0);
  assert.deepEqual(mixedWithValidDuplicate.failures, []);
});

test('does not deduplicate failures whose Facebook Post ID is missing or malformed', () => {
  const result = mapMetaPosts([
    { ...validPost, id: undefined },
    { ...validPost, id: undefined },
    { ...validPost, id: '' },
    { ...validPost, id: '  spaced  ' },
    { ...validPost, id: 123 },
  ], pageUuid);
  assert.equal(result.posts.length, 0);
  assert.equal(result.failedCount, 5);
  assert.deepEqual(result.failures, [
    { index: 0, code: 'INVALID_FACEBOOK_POST_ID' },
    { index: 1, code: 'INVALID_FACEBOOK_POST_ID' },
    { index: 2, code: 'INVALID_FACEBOOK_POST_ID' },
    { index: 3, code: 'INVALID_FACEBOOK_POST_ID' },
    { index: 4, code: 'INVALID_FACEBOOK_POST_ID' },
  ]);
});

test('rejects userinfo and credential-like query keys in mapper URLs while keeping valid HTTPS URLs', () => {
  const valid = mapMetaPost({
    ...validPost,
    permalink_url: 'https://www.facebook.com/example/posts/900000000000001?ref=feed',
    full_picture: 'https://scontent.example.test/image.jpg?stp=c1&oh=abc',
  }, pageUuid);
  assert.equal(valid.permalink_url, 'https://www.facebook.com/example/posts/900000000000001?ref=feed');
  assert.equal(valid.media_url, 'https://scontent.example.test/image.jpg?stp=c1&oh=abc');

  for (const permalink of [
    'https://user:pass@www.facebook.com/example/posts/900000000000001',
    'https://www.facebook.com/example/posts/900000000000001?access_token=fixture',
    'https://www.facebook.com/example/posts/900000000000001?Access-Token=fixture',
    'https://www.facebook.com/example/posts/900000000000001?client_secret=fixture',
  ]) {
    const mapped = mapMetaPost({
      ...validPost,
      permalink_url: permalink,
      full_picture: 'https://scontent.example.test/image.jpg?appsecret_proof=fixture',
    }, pageUuid);
    assert.equal(mapped.permalink_url, null);
    assert.equal(mapped.media_url, null);
  }
});

test('invalid optional values normalize to NULL while valid fields survive', () => {
  const mapped = mapMetaPost({
    ...validPost,
    message: 99,
    permalink_url: [],
    full_picture: {},
    likes: { summary: { total_count: true } },
    shares: null,
    comments: { summary: { total_count: 'invalid' } },
  }, pageUuid);
  assert.equal(mapped.message, null);
  assert.equal(mapped.permalink_url, null);
  assert.equal(mapped.media_url, null);
  assert.equal(mapped.like_count, null);
  assert.equal(mapped.share_count, null);
  assert.equal(mapped.comment_count, null);
  assert.equal(mapped.created_time, '2026-12-18T03:15:30.000Z');
});

test('loads controlled-trial defaults and requires checkpoint config without displaying token', () => {
  const config = loadSyncConfig(configEnvironment());
  assert.equal(config.pageId, TARGET_FACEBOOK_PAGE_ID);
  assert.equal(config.graphApiVersion, 'v27.0');
  assert.equal(config.pageSize, SYNC_DEFAULTS.pageSize);
  assert.equal(config.maxPages, SYNC_DEFAULTS.maxPages);
  assert.equal(config.retryCount, SYNC_DEFAULTS.retryCount);
  assert.equal(config.checkpointPath, resolve('test-data', 'sync-checkpoint.json'));
  assert.equal(config.pageAccessToken.length > 0, true);
});

test('validates overrides and refuses a VITE token variable', () => {
  const config = loadSyncConfig(configEnvironment({
    META_SYNC_PAGE_SIZE: '100',
    META_SYNC_MAX_PAGES: '3',
    META_SYNC_RETRY_COUNT: '0',
  }));
  assert.equal(config.pageSize, 100);
  assert.equal(config.maxPages, 3);
  assert.equal(config.retryCount, 0);
  assert.throws(() => loadSyncConfig(configEnvironment({
    VITE_META_PAGE_ACCESS_TOKEN: 'fixture-browser-token',
  })), /server-only/);
});
