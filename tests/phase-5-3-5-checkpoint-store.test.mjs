import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { CheckpointStore, CorruptedCheckpointError, CHECKPOINT_FILE_NAME } from '../server/src/sync/checkpointStore.ts';

const pageId = '472557406152242';
const runId = '9672fec7-83f3-41e4-ba6a-a59e02abe697';
const token = 'fixture-secret-token';

async function setup(t, options = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'social-analytics-checkpoint-'));
  t.after(async () => fs.rm(root, { recursive: true, force: true }));
  const config = {
    pageId,
    graphApiVersion: 'v27.0',
    pageAccessToken: token,
    pageSize: 50,
    maxPages: 5,
    retryCount: 2,
    checkpointPath: path.join(root, 'private-checkpoint-dir'),
  };
  return { root, config: { ...config, ...options }, store: new CheckpointStore({ ...config, ...options }) };
}

function checkpoint(overrides = {}) {
  return {
    formatVersion: 1,
    pageId,
    graphApiVersion: 'v27.0',
    syncRunId: runId,
    pageOrdinal: 2,
    continuationUrl: `https://graph.facebook.com/v27.0/${pageId}/published_posts?after=cursor-2&limit=50`,
    updatedAt: '2026-12-20T12:00:00.000Z',
    ...overrides,
  };
}

async function filesIn(directory) {
  try { return await fs.readdir(directory); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
}

test('returns null when checkpoint is missing', async (t) => {
  const { store } = await setup(t);
  assert.equal(await store.read(), null);
});

test('writes and reads a valid checkpoint without token or payload fields', async (t) => {
  const { config, store } = await setup(t);
  await store.write(checkpoint());
  const loaded = await store.read();
  assert.deepEqual(loaded, checkpoint());
  const raw = await fs.readFile(path.join(config.checkpointPath, CHECKPOINT_FILE_NAME), 'utf8');
  assert.equal(raw.includes(token), false);
  assert.equal(raw.includes('message'), false);
  assert.equal(raw.includes('access_token'), false);
});

test('atomically replaces an existing valid checkpoint and leaves no temporary file', async (t) => {
  const { config, store } = await setup(t);
  await store.write(checkpoint());
  await store.write(checkpoint({ pageOrdinal: 3, continuationUrl: `https://graph.facebook.com/v27.0/${pageId}/published_posts?after=cursor-3` }));
  assert.equal((await store.read()).pageOrdinal, 3);
  assert.deepEqual((await filesIn(config.checkpointPath)).sort(), [CHECKPOINT_FILE_NAME]);
});

test('quarantines invalid JSON and returns an explicit recoverable error', async (t) => {
  const { config, store } = await setup(t);
  await fs.mkdir(config.checkpointPath, { recursive: true });
  await fs.writeFile(path.join(config.checkpointPath, CHECKPOINT_FILE_NAME), '{bad json', { mode: 0o600 });
  await assert.rejects(store.read(), CorruptedCheckpointError);
  const files = await filesIn(config.checkpointPath);
  assert.equal(files.some((file) => file.includes('.corrupt.')), true);
  assert.equal(files.includes(CHECKPOINT_FILE_NAME), false);
});

test('does not overwrite a corrupted checkpoint before quarantine', async (t) => {
  const { config, store } = await setup(t);
  await fs.mkdir(config.checkpointPath, { recursive: true });
  await fs.writeFile(path.join(config.checkpointPath, CHECKPOINT_FILE_NAME), '{broken');
  await assert.rejects(store.write(checkpoint()), CorruptedCheckpointError);
  const files = await filesIn(config.checkpointPath);
  assert.equal(files.includes(CHECKPOINT_FILE_NAME), false);
  assert.equal(files.filter((file) => file.includes('.corrupt.')).length, 1);
});

test('quarantines unsupported version, wrong Page, wrong Graph version, and invalid continuation URL', async (t) => {
  const cases = [
    ['version', { formatVersion: 2 }],
    ['page', { pageId: '999999999999999' }],
    ['graph version', { graphApiVersion: 'v26.0' }],
    ['url', { continuationUrl: 'https://example.test/not-graph' }],
  ];
  for (const [label, overrides] of cases) {
    await t.test(label, async (subtest) => {
      const { config, store } = await setup(subtest);
      await fs.mkdir(config.checkpointPath, { recursive: true });
      await fs.writeFile(path.join(config.checkpointPath, CHECKPOINT_FILE_NAME), JSON.stringify(checkpoint(overrides)));
      await assert.rejects(store.read(), CorruptedCheckpointError);
      assert.equal((await filesIn(config.checkpointPath)).some((file) => file.includes('.corrupt.')), true);
    });
  }
});

test('rejects credential-bearing continuation URLs and never writes a checkpoint', async (t) => {
  const { config, store } = await setup(t);
  await assert.rejects(
    store.write(checkpoint({ continuationUrl: `https://graph.facebook.com/v27.0/${pageId}/published_posts?access_token=${token}` })),
    /CHECKPOINT_CONTAINS_CREDENTIALS/
  );
  await assert.rejects(
    store.write(checkpoint({ continuationUrl: `https://graph.facebook.com/v27.0/${pageId}/published_posts?after=${token}` })),
    /CHECKPOINT_CONTAINS_CREDENTIALS/
  );
  assert.deepEqual(await filesIn(config.checkpointPath), []);
});

test('does not follow a checkpoint symlink and quarantines the link itself', async (t) => {
  const { root, config, store } = await setup(t);
  await fs.mkdir(config.checkpointPath, { recursive: true });
  const outsideFile = path.join(root, 'outside.json');
  await fs.writeFile(outsideFile, JSON.stringify(checkpoint()));
  const linkPath = path.join(config.checkpointPath, CHECKPOINT_FILE_NAME);
  try {
    await fs.symlink(outsideFile, linkPath, 'file');
  } catch (error) {
    if (['EPERM', 'EACCES', 'ENOSYS'].includes(error.code)) return t.skip('Symlink creation is not permitted on this platform.');
    throw error;
  }
  await assert.rejects(store.read(), CorruptedCheckpointError);
  assert.equal((await fs.readFile(outsideFile, 'utf8')).includes('cursor-2'), true);
  assert.equal((await filesIn(config.checkpointPath)).some((file) => file.includes('.corrupt.')), true);
});

test('cleans up a temporary file after atomic rename failure', async (t) => {
  const { config, root } = await setup(t);
  const wrappedFs = new Proxy(fs, {
    get(target, property) {
      if (property === 'rename') return async () => { throw new Error('simulated rename failure'); };
      const value = Reflect.get(target, property);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const store = new CheckpointStore(config, wrappedFs);
  await assert.rejects(store.write(checkpoint()), /CHECKPOINT_WRITE_FAILED/);
  assert.deepEqual(await filesIn(config.checkpointPath), []);
  assert.equal(await fs.stat(root).then((stat) => stat.isDirectory()), true);
});

test('rejects configured paths containing traversal segments', async (t) => {
  const { config, root } = await setup(t);
  const traversalConfig = { ...config, checkpointPath: path.join(root, '..', 'outside-checkpoint') };
  // path.join normalizes traversal, so supply a literal parent segment to the constructor.
  traversalConfig.checkpointPath = `${root}${path.sep}..${path.sep}outside-checkpoint`;
  assert.throws(() => new CheckpointStore(traversalConfig), /INVALID_CHECKPOINT_DIRECTORY/);
});

test('restricts directory and file permissions where POSIX modes are supported', async (t) => {
  if (process.platform === 'win32') return t.skip('POSIX mode bits are not authoritative on Windows.');
  const { config, store } = await setup(t);
  await store.write(checkpoint());
  const directoryMode = (await fs.stat(config.checkpointPath)).mode & 0o777;
  const fileMode = (await fs.stat(path.join(config.checkpointPath, CHECKPOINT_FILE_NAME))).mode & 0o777;
  assert.equal(directoryMode, 0o700);
  assert.equal(fileMode, 0o600);
});

test('deletes only after caller requests deletion and can verify run ID', async (t) => {
  const { config, store } = await setup(t);
  await store.write(checkpoint());
  await assert.rejects(store.delete('0672fec7-83f3-41e4-ba6a-a59e02abe697'), /CHECKPOINT_RUN_MISMATCH/);
  assert.equal(await store.delete(runId), true);
  assert.equal(await store.read(), null);
  assert.equal((await filesIn(config.checkpointPath)).length, 0);
});
