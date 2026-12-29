import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function readSource(relativePath) {
  return readFile(path.join(root, relativePath), 'utf8');
}

async function assertFileExists(relativePath) {
  await access(path.join(root, relativePath));
}

test('SettingsView only renders the active Manual Sync panel with no legacy settings UI', async () => {
  const source = await readSource('src/components/SettingsView.tsx');

  assert.match(source, /import ManualSyncPanel from '\.\/ManualSyncPanel';/);
  assert.match(source, /<ManualSyncPanel \/>/);
  assert.equal(/useState|useEffect|onSaveSettings|SystemSettings/.test(source), false);

  const bannedUiTerms = [
    /firebase/i,
    /firestore/i,
    /spark/i,
    /ollama/i,
    /composite index/i,
    /collections schema/i,
    /checkFirebaseUsageStatus/,
    /getFirestoreCacheStats/,
    /getEnvStatusChecklist/,
    /FUTURE_BACKEND_ENDPOINTS/,
  ];
  for (const pattern of bannedUiTerms) {
    assert.equal(pattern.test(source), false, `SettingsView must not contain ${pattern}`);
  }
  assert.equal(source.includes('Firebase'), false);
  assert.equal(source.includes('Firestore'), false);
  assert.equal(source.includes('Ollama'), false);
  assert.equal(source.includes('Spark'), false);
});

test('App renders SettingsView without legacy settings props while legacy Firestore modules remain for rollback', async () => {
  const source = await readSource('src/App.tsx');

  assert.match(source, /import SettingsView from '\.\/components\/SettingsView';/);
  assert.match(source, /<SettingsView \/>/);
  assert.equal(source.includes('onSaveSettings'), false);
  assert.equal(source.includes('SystemSettings'), false);
  assert.equal(source.includes('DEFAULT_SETTINGS'), false);
  assert.equal(source.includes('enableMemoryCache'), false);
  assert.equal(source.includes('latestSyncAt'), false);
  assert.equal(source.includes('handleSaveSettings'), false);

  // Legacy Firestore modules stay in the project for rollback, but App no longer loads Firestore.
  assert.equal(/hasFirebaseConfig|fetchPostsWithCursor|firestoreService/.test(source), false);
  const firebaseService = await readSource('src/services/firebase.ts');
  assert.match(firebaseService, /export function hasFirebaseConfig/);
  assert.match(firebaseService, /export function getFirestoreDb/);
  const firestoreService = await readSource('src/services/firestoreService.ts');
  assert.match(firestoreService, /export function clearFirestoreMemoryCache/);
  assert.match(firestoreService, /export async function fetchPostsWithCursor/);
});

test('UI-only legacy exports were removed and obsolete types/helpers are gone', async () => {
  const apiClient = await readSource('src/services/apiClient.ts');
  assert.equal(apiClient.includes('FUTURE_BACKEND_ENDPOINTS'), false);
  assert.equal(apiClient.includes('FutureBackendEndpointSpec'), false);
  assert.equal(apiClient.includes('Ollama'), false);
  assert.equal(apiClient.includes('sparkOptimization'), false);

  const firebase = await readSource('src/services/firebase.ts');
  assert.equal(firebase.includes('getEnvStatusChecklist'), false);
  assert.equal(firebase.includes('getFirebaseConfigSource'), false);
  assert.equal(firebase.includes('FirebaseConfigSource'), false);

  const firestoreService = await readSource('src/services/firestoreService.ts');
  assert.equal(firestoreService.includes('checkFirebaseUsageStatus'), false);
  assert.equal(firestoreService.includes('getFirestoreCacheStats'), false);
  assert.equal(firestoreService.includes('getCountFromServer'), false);

  const firestoreTypes = await readSource('src/types/firestore.ts');
  assert.equal(firestoreTypes.includes('REQUIRED_COMPOSITE_INDEXES'), false);
  assert.equal(firestoreTypes.includes('FirebaseUsageStatus'), false);
  assert.equal(firestoreTypes.includes('CompositeIndexSpec'), false);
  assert.match(firestoreTypes, /export const FIRESTORE_COLLECTIONS/);

  const analyticsTypes = await readSource('src/types/analytics.ts');
  assert.equal(analyticsTypes.includes('SystemSettings'), false);
  assert.equal(analyticsTypes.includes('ollamaEndpoint'), false);

  const mockData = await readSource('src/data/mockData.ts');
  assert.equal(mockData.includes('INITIAL_SETTINGS'), false);
  assert.equal(mockData.includes('ollama'), false);
});

test('Manual Sync UI, API routes, and PostgreSQL sync backend remain intact', async () => {
  const panel = await readSource('src/components/ManualSyncPanel.tsx');
  assert.match(panel, /Sync Now/);
  assert.match(panel, /startManualSync/);
  assert.match(panel, /pauseManualSync/);
  assert.match(panel, /cancelManualSync/);
  assert.match(panel, /getManualSyncStatus/);

  const apiClient = await readSource('src/services/apiClient.ts');
  assert.match(apiClient, /\/sync\/manual\/status/);
  assert.match(apiClient, /\/sync\/manual\/start/);
  assert.match(apiClient, /\/sync\/manual\/pause/);
  assert.match(apiClient, /\/sync\/manual\/cancel/);

  const app = await readSource('server/src/app.ts');
  assert.match(app, /\/api\/v1\/sync\/manual/);
  assert.match(app, /createManualSyncRouter/);

  const routes = await readSource('server/src/routes/sync.routes.ts');
  assert.match(routes, /router\.get\('\/status'/);
  assert.match(routes, /router\.post\('\/start'/);
  assert.match(routes, /router\.post\('\/pause'/);
  assert.match(routes, /router\.post\('\/cancel'/);
  assert.match(routes, /isMutationOriginAllowed/);

  for (const file of [
    'server/src/sync/manualSyncManager.ts',
    'server/src/sync/syncService.ts',
    'server/src/sync/checkpointStore.ts',
    'server/src/sync/syncReadinessCheck.ts',
    'server/src/sync/postRepository.ts',
    'server/src/sync/syncLogRepository.ts',
    'src/components/ManualSyncPanel.tsx',
  ]) {
    await assertFileExists(file);
  }
});

test('Firebase dependency and backend-only config files were not removed or modified', async () => {
  const pkg = JSON.parse(await readSource('package.json'));
  assert.equal(typeof pkg.dependencies.firebase, 'string');
  assert.equal(typeof pkg.dependencies.pg, 'string');
  assert.equal(typeof pkg.dependencies.express, 'string');

  await assertFileExists('firebase-applet-config.json');
  await assertFileExists('server/src/config/env.ts');
  await assertFileExists('server/src/sync/syncConfig.ts');
});
