import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

async function readSource(relativePath) {
  return readFile(path.join(root, relativePath), 'utf8');
}

async function listSourceFiles(dir = 'src') {
  const entries = await readdir(path.join(root, dir), { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const relativePath = path.posix.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(relativePath)));
    } else if (/\.(ts|tsx)$/.test(entry.name)) {
      files.push(relativePath);
    }
  }
  return files;
}

test('No legacy Cloud Firestore (Live) or firebase_firestore UI indicator remains in src', async () => {
  for (const file of await listSourceFiles()) {
    const source = await readSource(file);
    assert.equal(/Cloud Firestore \(Live\)/i.test(source), false, `${file} must not contain Cloud Firestore (Live)`);
    assert.equal(source.includes('firebase_firestore'), false, `${file} must not declare firebase_firestore`);
  }
});

test('Topbar and Sidebar present the PostgreSQL Backend API as the data source status', async () => {
  const topbar = await readSource('src/components/Topbar.tsx');
  assert.match(topbar, /export type BackendApiStatus/);
  assert.match(topbar, /backendApiStatus/);
  assert.match(topbar, /PostgreSQL Backend API/);
  assert.match(topbar, /PostgreSQL API พร้อมใช้งาน/);
  assert.match(topbar, /data-backend-api-status/);
  assert.equal(/hasFirebaseConfig|Firebase|Firestore|Spark|Ollama/i.test(topbar), false);
  assert.equal(topbar.includes('isUsingLiveFirestore'), false);

  const sidebar = await readSource('src/components/Sidebar.tsx');
  assert.match(sidebar, /ข้อมูลจาก PostgreSQL Backend API/);
  assert.equal(/Firebase|Firestore|Spark|Ollama/i.test(sidebar), false);
});

test('DashboardView is driven exclusively by DashboardApiViewModel from the PostgreSQL Dashboard API', async () => {
  const view = await readSource('src/components/DashboardView.tsx');

  assert.match(view, /import type \{ DashboardApiViewModel \} from '\.\.\/services\/dashboardApiMapper';/);
  assert.match(view, /data: DashboardApiViewModel \| null;/);
  assert.match(view, /isLoading: boolean;/);
  assert.match(view, /error: string \| null;/);
  assert.match(view, /onRetry: \(\) => void;/);

  // Every metric/chart consumes API-provided fields, not legacy Firestore props or local mock data.
  for (const field of [
    'overview',
    'dailyStats',
    'monthlyStats',
    'postTypeBreakdown',
    'categoryBreakdown',
    'workloadStats',
  ]) {
    assert.match(view, new RegExp(field), `DashboardView must consume data.${field}`);
  }
  assert.match(view, /data\.overview\.outsideOfficePosts/);
  assert.match(view, /data\.overview\.weekendPosts/);
  assert.match(view, /data\.overview\.holidayPosts/);
  assert.match(view, /data\.overview\.normalWorkdayPosts/);
  const kpiBlock = view.slice(view.indexOf('const kpiMetrics'), view.indexOf('// Post type breakdown'));
  assert.match(kpiBlock, /overview\.todayPosts/);
  assert.match(kpiBlock, /overview\.weekPosts/);
  assert.match(kpiBlock, /overview\.spanDays/);
  assert.match(kpiBlock, /overview\.totalPosts/);
  assert.match(view, /data-dashboard-view-state/);
  assert.match(view, /role="status"/);
  assert.match(view, /role="alert"/);
  assert.match(view, /PostgreSQL Backend API/);

  // Separate loading / error / idle / empty / success states.
  for (const state of ['loading', 'error', 'idle', 'empty', 'success']) {
    assert.match(view, new RegExp(`'${state}'`));
  }

  assert.equal(/Firestore|Firebase|Spark|Ollama/i.test(view), false);
  assert.equal(/from '\.\.\/services\/firestoreService'/.test(view), false);
  assert.equal(/from '\.\.\/services\/firebase'/.test(view), false);
  assert.equal(/from '\.\.\/services\/statsAggregationService'/.test(view), false);
  assert.equal(/posts: Post\[\]|dailyStats: DailyStat\[\]|monthlyStats: MonthlyStat\[\]/.test(view), false);
  assert.equal(/fetch\(|getDashboard\(/.test(view), false, 'DashboardView must not issue duplicate API requests itself');
});

test('App wires DashboardView to dashboardApiData and removes legacy Firestore dashboard flow', async () => {
  const app = await readSource('src/App.tsx');

  assert.match(app, /import Topbar from '\.\/components\/Topbar';/);
  assert.match(app, /import type \{ BackendApiStatus \} from '\.\/components\/Topbar';/);
  assert.match(app, /backendApiStatus=\{backendApiStatus\}/);
  assert.match(app, /data-source-mode=\{dataSourceMode\}/);
  assert.match(app, /'postgresql_api'/);
  assert.equal(app.includes('firebase_firestore'), false);
  assert.equal(app.includes('isUsingLiveFirestore'), false);

  const dashboardBlock = app.slice(app.indexOf('<DashboardView'), app.indexOf('/>', app.indexOf('<DashboardView')));
  assert.match(dashboardBlock, /data=\{dashboardApiData\}/);
  assert.match(dashboardBlock, /isLoading=\{isDashboardApiLoading\}/);
  assert.match(dashboardBlock, /error=\{dashboardApiError\}/);
  assert.match(dashboardBlock, /onRetry=\{retryDashboardApi\}/);
  assert.equal(dashboardBlock.includes('posts={legacyPosts}'), false);
  assert.equal(dashboardBlock.includes('dailyStats='), false);
  assert.equal(dashboardBlock.includes('monthlyStats='), false);
  assert.equal(dashboardBlock.includes('statsError='), false);

  // Phase 5.13 moved Reports to PostgreSQL too, so App no longer runs any legacy Firestore loader.
  assert.equal(/loadFromFirestore|loadPostsFromFirestore|loadSupportingFirestoreData/.test(app), false);
  assert.equal(/from '\.\/services\/firestoreService'/.test(app), false);
  assert.match(app, /if \(activeMenu !== 'dashboard'\) return;/);
  assert.match(app, /void loadDashboardFromApi\(dashboardFilters\.startDate, dashboardFilters.endDate\);/);
  assert.match(app, /loadPostsFromApi/);
  assert.match(app, /getDashboard/);
});

test('Dashboard API mapper and backend route remain the PostgreSQL source of truth contract', async () => {
  const mapper = await readSource('src/services/dashboardApiMapper.ts');
  assert.match(mapper, /DashboardApiResponse/);
  assert.match(mapper, /overview/);
  assert.match(mapper, /dailyStats/);
  assert.match(mapper, /monthlyStats/);
  assert.match(mapper, /postTypeBreakdown/);
  assert.match(mapper, /categoryBreakdown/);
  assert.match(mapper, /workloadStats/);
  assert.match(mapper, /Asia\/Bangkok/);

  const route = await readSource('server/src/routes/dashboard.routes.ts');
  assert.match(route, /FROM public\.v_post_workload/);
  assert.match(route, /JOIN public\.posts/);
  assert.match(route, /LEFT JOIN public\.post_analysis/);
  assert.match(route, /LEFT JOIN public\.categories/);
  assert.match(route, /overview/);
  assert.match(route, /dailyStats/);
  assert.match(route, /monthlyStats/);
  assert.match(route, /postTypeBreakdown/);
  assert.match(route, /categoryBreakdown/);
  assert.match(route, /workloadStats/);

  // Dashboard API remains read-only (SELECT/CTE only, no INSERT/UPDATE/DELETE).
  assert.equal(/\b(INSERT|UPDATE|DELETE)\b/i.test(route), false);
});

test('No src file imports mock data, and the legacy mock fixture stays isolated', async () => {
  for (const file of await listSourceFiles()) {
    if (file === 'src/data/mockData.ts') continue;
    const source = await readSource(file);
    assert.equal(/from ['"][^'"]*mockData['"]/.test(source), false, `${file} must not import mockData`);
  }
  const mockData = await readSource('src/data/mockData.ts');
  assert.match(mockData, /INITIAL_POSTS/);
  assert.equal(mockData.includes('INITIAL_SETTINGS'), false);
});

test('Phase 5.10 combined audit report exists', async () => {
  await access(path.join(root, 'Report/PHASE_5_10_SETTINGS_AND_DASHBOARD_AUDIT.md'));
});
