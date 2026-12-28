import test from 'node:test';
import assert from 'node:assert/strict';
import { PostRepository } from '../server/src/sync/postRepository.ts';

const pageId = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';
const otherPageId = '4672fec7-83f3-41e4-ba6a-a59e02abe697';
const runTimestamp = '2026-12-20T12:00:00.000Z';

function post(overrides = {}) {
  return {
    facebook_post_id: '472557406152242_10001',
    page_id: pageId,
    message: 'fixture message',
    created_time: '2026-12-18T03:15:30.000Z',
    post_type: 'text',
    permalink_url: 'https://www.facebook.com/example/post/10001',
    media_url: null,
    like_count: 10,
    share_count: null,
    comment_count: 3,
    ...overrides,
  };
}

function makePool(seed = [], { failUpdate = false } = {}) {
  const state = new Map(seed.map((row) => [row.facebook_post_id, structuredClone(row)]));
  let snapshot;
  const transactionLog = [];
  const client = {
    async query(sql, values = []) {
      const query = sql.trim();
      if (query === 'BEGIN') {
        snapshot = structuredClone([...state.entries()]);
        transactionLog.push('BEGIN');
        return { rows: [], rowCount: null };
      }
      if (query === 'COMMIT') {
        transactionLog.push('COMMIT');
        snapshot = undefined;
        return { rows: [], rowCount: null };
      }
      if (query === 'ROLLBACK') {
        transactionLog.push('ROLLBACK');
        state.clear();
        for (const [id, row] of snapshot ?? []) state.set(id, row);
        snapshot = undefined;
        return { rows: [], rowCount: null };
      }
      if (query.startsWith('INSERT INTO public.posts')) {
        assert.match(query, /ON CONFLICT \(facebook_post_id\) DO NOTHING/);
        assert.match(query, /RETURNING facebook_post_id/);
        const inserted = [];
        for (let offset = 0; offset < values.length; offset += 11) {
          const [rowPageId, id, message, createdTime, postType, permalink, media, likes, shares, comments, timestamp] = values.slice(offset, offset + 11);
          if (state.has(id)) continue;
          state.set(id, {
            page_id: rowPageId,
            facebook_post_id: id,
            message,
            created_time: createdTime,
            post_type: postType,
            permalink_url: permalink,
            media_url: media,
            like_count: likes,
            share_count: shares,
            comment_count: comments,
            synced_at: timestamp,
            updated_at: timestamp,
          });
          inserted.push({ facebook_post_id: id });
        }
        return { rows: inserted, rowCount: inserted.length };
      }
      if (query.startsWith('WITH incoming')) {
        assert.match(query, /IS DISTINCT FROM/);
        if (failUpdate) throw new Error('simulated database failure with no post details');
        const updated = [];
        for (let offset = 0; offset < values.length; offset += 11) {
          const [rowPageId, id, message, createdTime, postType, permalink, media, likes, shares, comments, timestamp] = values.slice(offset, offset + 11);
          const existing = state.get(id);
          if (!existing || existing.page_id !== rowPageId) continue;
          const effective = {
            message: message ?? existing.message,
            created_time: createdTime,
            post_type: postType ?? existing.post_type,
            permalink_url: permalink ?? existing.permalink_url,
            media_url: media ?? existing.media_url,
            like_count: likes ?? existing.like_count,
            share_count: shares ?? existing.share_count,
            comment_count: comments ?? existing.comment_count,
          };
          const changed = Object.entries(effective).some(([key, value]) => existing[key] !== value);
          if (!changed) continue;
          state.set(id, { ...existing, ...effective, synced_at: timestamp, updated_at: timestamp });
          updated.push({ facebook_post_id: id });
        }
        return { rows: updated, rowCount: updated.length };
      }
      if (query.startsWith('SELECT facebook_post_id, page_id')) {
        const ids = values[0];
        return {
          rows: ids.filter((id) => state.has(id)).map((id) => ({ facebook_post_id: id, page_id: state.get(id).page_id })),
          rowCount: ids.filter((id) => state.has(id)).length,
        };
      }
      throw new Error('Unexpected SQL in mocked test client.');
    },
    release() {},
  };
  return {
    pool: { async connect() { return client; } },
    state,
    transactionLog,
  };
}

test('inserts new Post and uses one run timestamp for synced_at and updated_at', async () => {
  const db = makePool();
  const result = await new PostRepository(db.pool).persistPosts([post()], runTimestamp);
  const saved = db.state.get(post().facebook_post_id);
  assert.equal(result.insertedCount, 1);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.unchangedCount, 0);
  assert.equal(result.failedCount, 0);
  assert.equal(saved.synced_at, runTimestamp);
  assert.equal(saved.updated_at, runTimestamp);
  assert.deepEqual(db.transactionLog, ['BEGIN', 'COMMIT']);
});

test('updates a changed Post and advances both timestamps', async () => {
  const original = post({ synced_at: '2026-12-19T00:00:00.000Z', updated_at: '2026-12-19T00:00:00.000Z' });
  const db = makePool([original]);
  const result = await new PostRepository(db.pool).persistPosts([post({ message: 'changed fixture' })], runTimestamp);
  assert.equal(result.updatedCount, 1);
  assert.equal(result.insertedCount, 0);
  assert.equal(db.state.get(original.facebook_post_id).message, 'changed fixture');
  assert.equal(db.state.get(original.facebook_post_id).synced_at, runTimestamp);
  assert.equal(db.state.get(original.facebook_post_id).updated_at, runTimestamp);
});

test('leaves no-op Post and timestamps unchanged', async () => {
  const original = post({ synced_at: '2026-12-19T00:00:00.000Z', updated_at: '2026-12-19T00:00:00.000Z' });
  const db = makePool([original]);
  const result = await new PostRepository(db.pool).persistPosts([post()], runTimestamp);
  assert.equal(result.unchangedCount, 1);
  assert.equal(result.updatedCount, 0);
  assert.equal(db.state.get(original.facebook_post_id).synced_at, original.synced_at);
  assert.equal(db.state.get(original.facebook_post_id).updated_at, original.updated_at);
});

test('preserves existing optional values when incoming fields are NULL', async () => {
  const original = post({ message: 'retained', media_url: 'https://example.test/old.jpg', share_count: 7 });
  const db = makePool([original]);
  const result = await new PostRepository(db.pool).persistPosts([post({ message: null, media_url: null, share_count: null })], runTimestamp);
  assert.equal(result.unchangedCount, 1);
  assert.equal(db.state.get(original.facebook_post_id).message, original.message);
  assert.equal(db.state.get(original.facebook_post_id).media_url, original.media_url);
  assert.equal(db.state.get(original.facebook_post_id).share_count, original.share_count);
});

test('normalizes invalid optional values to NULL and preserves stored values', async () => {
  const original = post({ message: 'retained', like_count: 12, post_type: 'photo' });
  const db = makePool([original]);
  const result = await new PostRepository(db.pool).persistPosts([post({ message: '', like_count: 2_147_483_648, post_type: 'not-a-type' })], runTimestamp);
  assert.equal(result.unchangedCount, 1);
  assert.equal(db.state.get(original.facebook_post_id).message, original.message);
  assert.equal(db.state.get(original.facebook_post_id).like_count, original.like_count);
  assert.equal(db.state.get(original.facebook_post_id).post_type, original.post_type);
});

test('normalizes malformed, non-HTTPS, userinfo, and credential-key URLs to NULL on insert', async () => {
  const invalidCases = [
    { permalink_url: 'javascript:alert(1)', media_url: 'not a URL' },
    { permalink_url: 'http://www.facebook.com/example/posts/1', media_url: 'http://scontent.example.test/image.jpg' },
    { permalink_url: 'https://user:pass@www.facebook.com/example/posts/1', media_url: 'https://user:pass@scontent.example.test/image.jpg' },
    {
      permalink_url: 'https://www.facebook.com/example/posts/1?access_token=fixture',
      media_url: 'https://scontent.example.test/image.jpg?appsecret_proof=fixture',
    },
    {
      permalink_url: 'https://www.facebook.com/example/posts/1?Access-Token=fixture',
      media_url: 'https://scontent.example.test/image.jpg?client_secret=fixture',
    },
  ];
  for (const [index, urls] of invalidCases.entries()) {
    const candidate = post({ facebook_post_id: `invalid-url-${index}`, ...urls });
    const db = makePool();
    const result = await new PostRepository(db.pool).persistPosts([candidate], runTimestamp);
    const saved = db.state.get(candidate.facebook_post_id);
    assert.equal(result.insertedCount, 1);
    assert.equal(saved.permalink_url, null);
    assert.equal(saved.media_url, null);
  }
});

test('keeps valid HTTPS URLs including benign query parameters', async () => {
  const candidate = post({
    permalink_url: 'https://www.facebook.com/example/posts/10001?ref=feed',
    media_url: 'https://scontent.example.test/image.jpg?stp=c1&oh=abc',
  });
  const db = makePool();
  const result = await new PostRepository(db.pool).persistPosts([candidate], runTimestamp);
  const saved = db.state.get(candidate.facebook_post_id);
  assert.equal(result.insertedCount, 1);
  assert.equal(saved.permalink_url, candidate.permalink_url);
  assert.equal(saved.media_url, candidate.media_url);
});

test('incoming invalid URLs normalize to NULL and preserve existing stored URLs', async () => {
  const original = post({
    permalink_url: 'https://www.facebook.com/example/posts/old',
    media_url: 'https://scontent.example.test/old.jpg?stp=c1',
    synced_at: '2026-12-19T00:00:00.000Z',
    updated_at: '2026-12-19T00:00:00.000Z',
  });
  const db = makePool([original]);
  const result = await new PostRepository(db.pool).persistPosts([post({
    permalink_url: 'https://www.facebook.com/example/posts/new?access_token=fixture',
    media_url: 'https://user:pass@scontent.example.test/new.jpg',
  })], runTimestamp);
  const saved = db.state.get(original.facebook_post_id);
  assert.equal(result.unchangedCount, 1);
  assert.equal(result.updatedCount, 0);
  assert.equal(saved.permalink_url, original.permalink_url);
  assert.equal(saved.media_url, original.media_url);
  assert.equal(saved.synced_at, original.synced_at);
  assert.equal(saved.updated_at, original.updated_at);
});

test('updates stored URLs when incoming HTTPS URLs are valid and changed', async () => {
  const original = post({
    permalink_url: 'https://www.facebook.com/example/posts/old',
    media_url: 'https://scontent.example.test/old.jpg',
    synced_at: '2026-12-19T00:00:00.000Z',
    updated_at: '2026-12-19T00:00:00.000Z',
  });
  const db = makePool([original]);
  const result = await new PostRepository(db.pool).persistPosts([post({
    permalink_url: 'https://www.facebook.com/example/posts/new',
    media_url: 'https://scontent.example.test/new.jpg?stp=c2',
  })], runTimestamp);
  const saved = db.state.get(original.facebook_post_id);
  assert.equal(result.updatedCount, 1);
  assert.equal(saved.permalink_url, 'https://www.facebook.com/example/posts/new');
  assert.equal(saved.media_url, 'https://scontent.example.test/new.jpg?stp=c2');
  assert.equal(saved.synced_at, runTimestamp);
  assert.equal(saved.updated_at, runTimestamp);
});

test('deduplicates Facebook Post IDs in input and persists the latest occurrence once', async () => {
  const db = makePool();
  const result = await new PostRepository(db.pool).persistPosts([post(), post({ message: 'latest fixture' })], runTimestamp);
  assert.equal(result.insertedCount, 1);
  assert.equal(result.duplicateInputCount, 1);
  assert.equal(db.state.size, 1);
  assert.equal(db.state.get(post().facebook_post_id).message, 'latest fixture');
});

test('cross-Page facebook_post_id is an integrity error and rolls back the whole batch', async () => {
  const existing = post({ facebook_post_id: '472557406152242_conflict', page_id: otherPageId, message: 'existing fixture' });
  const db = makePool([existing]);
  const result = await new PostRepository(db.pool).persistPosts([
    post({ facebook_post_id: 'new-before-conflict' }),
    post({ facebook_post_id: existing.facebook_post_id }),
  ], runTimestamp);
  assert.equal(result.insertedCount, 0);
  assert.equal(result.failedCount, 2);
  assert.deepEqual(result.errors, [{ code: 'PAGE_INTEGRITY_ERROR', count: 2 }]);
  assert.equal(db.state.has('new-before-conflict'), false);
  assert.deepEqual(db.transactionLog, ['BEGIN', 'ROLLBACK']);
});

test('SQL failure rolls the batch back and reports failed count without leaking message', async () => {
  const db = makePool([post()], { failUpdate: true });
  const result = await new PostRepository(db.pool).persistPosts([
    post({ facebook_post_id: 'new-in-failing-batch' }),
    post({ message: 'changed and private fixture text' }),
  ], runTimestamp);
  assert.equal(result.insertedCount, 0);
  assert.equal(result.updatedCount, 0);
  assert.equal(result.failedCount, 2);
  assert.deepEqual(result.errors, [{ code: 'BATCH_ROLLED_BACK', count: 2 }]);
  assert.equal(db.state.has('new-in-failing-batch'), false);
  assert.equal(JSON.stringify(result).includes('private fixture text'), false);
  assert.deepEqual(db.transactionLog, ['BEGIN', 'ROLLBACK']);
});

test('counts invalid inputs as failed while valid rows succeed', async () => {
  const db = makePool();
  const result = await new PostRepository(db.pool).persistPosts([
    post({ facebook_post_id: '' }),
    post({ facebook_post_id: 'valid-after-invalid' }),
  ], runTimestamp);
  assert.equal(result.failedCount, 1);
  assert.equal(result.insertedCount, 1);
  assert.deepEqual(result.errors, [{ code: 'INVALID_POST_INPUT', count: 1 }]);
});

test('uses bounded batches and reports later rows as not attempted after a failed batch', async () => {
  const db = makePool([post({ facebook_post_id: 'seed-existing' })], { failUpdate: true });
  const repo = new PostRepository(db.pool, 2);
  const result = await repo.persistPosts([
    post({ facebook_post_id: 'new-1' }),
    post({ facebook_post_id: 'seed-existing', message: 'change' }),
    post({ facebook_post_id: 'not-attempted' }),
  ], runTimestamp);
  assert.equal(result.failedCount, 2);
  assert.equal(result.notAttemptedCount, 1);
  assert.equal(db.state.has('new-1'), false);
  assert.equal(db.state.has('not-attempted'), false);
});

test('uses a caller-owned transaction client without beginning, committing, rolling back, or releasing it', async () => {
  const db = makePool();
  const callerClient = await db.pool.connect();
  const result = await new PostRepository(db.pool).persistPosts([post()], runTimestamp, callerClient);
  assert.equal(result.insertedCount, 1);
  assert.equal(db.transactionLog.length, 0);
  assert.equal(db.state.has(post().facebook_post_id), true);
});
