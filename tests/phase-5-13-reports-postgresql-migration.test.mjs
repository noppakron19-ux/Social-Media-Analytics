import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import {
  mapReportsApiToViewModel,
  mapSavedReportsApiToViewModel,
  mapSavedReportDetailApiToViewModel,
} from '../src/services/reportsApiMapper.ts';
import {
  countAsNumber,
  formatSavedReportDetail,
  formatSavedReportsResponse,
  serializeReportPreview,
} from '../server/src/routes/reportsPayload.ts';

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

function previewResponse(overrides = {}) {
  const base = {
    success: true,
    data: {
      preview: {
        reportType: 'weekly',
        page: { pageId: '472557406152242', name: 'อบต.ท่าตูม' },
        dateRange: {
          startDate: '2026-12-12',
          endDate: '2026-12-18',
          timeZone: 'Asia/Bangkok',
          interval: '[startDate, endDate + 1 day)',
        },
        overview: { totalPosts: 3, averagePostsPerDay: 0.43, spanDays: 7 },
        dailyStats: [
          {
            date: '2026-12-12',
            pageId: '472557406152242',
            totalPosts: 3,
            outsideOfficePosts: 1,
            weekendPosts: 0,
            holidayPosts: 0,
            normalWorkdayPosts: 2,
            postTypeSummary: { text: 2, photo: 1 },
            categorySummary: { 'ข่าวประชาสัมพันธ์': 3 },
          },
        ],
        monthlyStats: [
          {
            month: '2026-12',
            pageId: '472557406152242',
            totalPosts: 3,
            outsideOfficePosts: 1,
            weekendPosts: 0,
            holidayPosts: 0,
            normalWorkdayPosts: 2,
            postTypeSummary: { text: 2 },
            categorySummary: { 'ข่าวประชาสัมพันธ์': 3 },
          },
        ],
        postTypeBreakdown: [
          { type: 'text', count: 2 },
          { type: 'photo', count: 1 },
        ],
        categoryBreakdown: [
          { categoryId: null, name: 'ข่าวประชาสัมพันธ์', count: 3 },
        ],
        workload: {
          outsideOfficePosts: 1,
          weekendPosts: 0,
          holidayPosts: 0,
          normalWorkdayPosts: 2,
        },
        peakDay: { date: '2026-12-12', totalPosts: 3 },
        previousMonthComparison: null,
        posts: [
          {
            id: '11111111-1111-4111-8111-111111111111',
            postId: '123_456',
            pageId: '472557406152242',
            message: 'hello',
            postType: 'text',
            mediaCount: 0,
            imageUrl: null,
            permalinkUrl: null,
            createdTime: '2026-12-12T03:00:00.000000Z',
            likeCount: 2,
            shareCount: null,
            commentCount: 0,
            categoryId: null,
            category: 'ข่าวประชาสัมพันธ์',
            aiSummary: 'summary',
            keywords: ['road'],
            analysisStatus: 'completed',
          },
        ],
      },
      meta: {
        source: 'postgresql',
        previewOnly: true,
        snapshotSaved: false,
        historyIncluded: false,
        postListLimit: 50,
        postListCount: 1,
        postListTruncated: false,
      },
    },
  };
  const dataOverrides = overrides.data ?? {};
  return {
    success: true,
    data: {
      ...base.data,
      ...dataOverrides,
      preview: {
        ...base.data.preview,
        ...(dataOverrides.preview ?? {}),
      },
      meta: {
        ...base.data.meta,
        ...(dataOverrides.meta ?? {}),
      },
    },
  };
}

function savedReportsResponse(overrides = {}) {
  return {
    success: true,
    data: {
      items: [
        {
          id: 'r-1',
          title: 'รายงานสัปดาห์ 12-18 ธ.ค.',
          reportType: 'weekly',
          startDate: '2026-12-12',
          endDate: '2026-12-18',
          generatedAt: '2026-12-19T03:00:00.000Z',
          hasSnapshot: true,
          status: 'snapshot_available',
        },
      ],
      pagination: {
        page: 1,
        limit: 10,
        totalItems: 1,
        totalPages: 1,
        hasNextPage: false,
        hasPreviousPage: false,
      },
      overview: { totalReports: 1, withSnapshot: 1, withoutSnapshot: 0 },
      ...overrides.data,
    },
    meta: {
      source: 'postgresql',
      timeZone: 'Asia/Bangkok',
      filters: {
        reportType: 'weekly',
        startDate: '2026-12-12',
        endDate: '2026-12-18',
        status: null,
      },
      ...overrides.meta,
    },
  };
}

function savedDetailResponse(overrides = {}) {
  return {
    success: true,
    data: {
      id: 'r-1',
      title: 'รายงานสัปดาห์ 12-18 ธ.ค.',
      reportType: 'weekly',
      startDate: '2026-12-12',
      endDate: '2026-12-18',
      generatedAt: '2026-12-19T03:00:00.000Z',
      hasSnapshot: true,
      status: 'snapshot_available',
      filters: { reportType: 'weekly' },
      snapshot: { overview: { totalPosts: 3 } },
      ...overrides.data,
    },
  };
}

test('Reports API is PostgreSQL-only, read-only, parameterized, paginated, and backward compatible', async () => {
  const route = await readSource('server/src/routes/reports.routes.ts');
  const payload = await readSource('server/src/routes/reportsPayload.ts');

  // Existing preview endpoint and the new read-only saved report endpoints exist under /api/v1/reports.
  assert.match(route, /reportsRouter\.get\('\/', async \(req, res\) =>/);
  assert.match(route, /reportsRouter\.get\('\/saved', async \(req, res\) =>/);
  assert.match(route, /reportsRouter\.get\('\/saved\/:id', async \(req, res\) =>/);
  assert.equal(/reportsRouter\.(post|put|patch|delete)\(/.test(route), false);

  // Preview SQL contract stays unchanged and parameterized, including mediaCount for API-native export.
  assert.match(route, /FROM public\.v_post_workload w/);
  assert.match(route, /JOIN public\.posts p ON p\.id = w\.id/);
  assert.match(route, /LEFT JOIN public\.post_analysis pa ON pa\.post_id = p\.id/);
  assert.match(route, /LEFT JOIN public\.categories c ON c\.id = pa\.category_id/);
  assert.match(route, /CASE WHEN p\.media_url IS NULL OR p\.media_url = '' THEN 0 ELSE 1 END AS media_count/);
  assert.match(route, /'mediaCount', media_count/);
  assert.match(route, /row_num <= \$8::int/);
  assert.match(route, /client\.query<ReportPreviewQueryRow>\(REPORT_QUERY, \[/);
  assert.match(route, /filters\.range\.endDate,\s*filters\.reportType === 'monthly',\s*previousStart,\s*REPORT_LIST_LIMIT,/);

  // Saved reports SQL reads public.reports only, derives status from result_snapshot, and uses bounded pagination.
  assert.match(route, /FROM public\.reports r/);
  assert.match(route, /\(r\.result_snapshot IS NOT NULL\) AS has_snapshot/);
  assert.match(route, /ORDER BY f\.generated_at DESC, f\.id DESC/);
  assert.match(route, /LIMIT \$6::int OFFSET \$5::int/);
  assert.match(route, /pool\.query<SavedReportsQueryRow>\(SAVED_REPORTS_QUERY, \[\s*filters\.reportType,\s*filters\.startDate,\s*filters\.endDate,\s*filters\.status,\s*offset,\s*filters\.limit,\s*\]\)/);
  assert.match(route, /WHERE r\.id::text = \$1/);
  assert.match(route, /pool\.query<SavedReportDetailQueryRow>\(SAVED_REPORT_DETAIL_QUERY, \[rawId\]\)/);

  // No template interpolation inside any SQL statement and no per-row queries (no N+1).
  for (const constantName of ['REPORT_QUERY', 'SAVED_REPORTS_QUERY', 'SAVED_REPORT_DETAIL_QUERY']) {
    const start = route.indexOf(`const ${constantName} = \``);
    assert.ok(start >= 0, `${constantName} must exist`);
    const end = route.indexOf('`;', start);
    const sqlBlock = route.slice(start, end);
    assert.equal(sqlBlock.includes('${'), false, `${constantName} must not interpolate values into SQL`);
  }
  assert.equal(/for\s*\(|\.map\(async|Promise\.all/.test(route), false);
  assert.equal((route.match(/client\.query/g) ?? []).length, 2);
  assert.equal((route.match(/pool\.query/g) ?? []).length, 2);

  // Read-only and no prohibited integrations in route/payload.
  for (const source of [route, payload]) {
    assert.equal(/\b(INSERT|UPDATE|DELETE)\b/i.test(source), false);
    assert.equal(/firestore|firebase|meta\/graph|scheduler/i.test(source), false);
  }

  // Backward-compatible preview meta remains intact.
  assert.match(payload, /previewOnly: true as const/);
  assert.match(payload, /snapshotSaved: false as const/);
  assert.match(payload, /historyIncluded: false as const/);
  assert.match(payload, /postListLimit: 50/);
  assert.match(payload, /postListTruncated: totalPosts > 50/);

  // Query bounds and pagination defaults are explicit and unit-testable.
  assert.match(route, /SAVED_REPORTS_DEFAULT_LIMIT/);
  assert.match(route, /SAVED_REPORTS_MAX_LIMIT/);
  assert.match(route, /MAX_PAGE_NUMBER = 1_000_000/);
  assert.match(payload, /SAVED_REPORTS_DEFAULT_LIMIT = 10/);
  assert.match(payload, /SAVED_REPORTS_MAX_LIMIT = 50/);
  assert.match(route, /page must be an integer between 1 and/);
  assert.match(route, /limit must be an integer between 1 and/);
  assert.match(route, /startDate must not be after endDate/);
});

test('Reports payload formatters map PostgreSQL rows without fabricating data', () => {
  const previewRow = {
    total_posts: '3',
    daily_stats: [
      {
        date: '2026-12-12',
        totalPosts: '3',
        outsideOfficePosts: '1',
        weekendPosts: '0',
        holidayPosts: '0',
        normalWorkdayPosts: '2',
        postTypeSummary: { text: '2', photo: '1' },
        categorySummary: { 'ข่าวประชาสัมพันธ์': '3' },
      },
    ],
    monthly_stats: [
      {
        month: '2026-12',
        totalPosts: '3',
        outsideOfficePosts: '1',
        weekendPosts: '0',
        holidayPosts: '0',
        normalWorkdayPosts: '2',
        postTypeSummary: { text: '2' },
        categorySummary: { 'ข่าวประชาสัมพันธ์': '3' },
      },
    ],
    post_type_breakdown: [{ type: 'text', count: '2' }, { type: 'unknown-type', count: '1' }],
    category_breakdown: [{ categoryId: null, name: 'ยังไม่จัดหมวด', count: '3' }],
    workload: {
      outside_office_posts: '1',
      weekend_posts: '0',
      holiday_posts: '0',
      normal_workday_posts: '2',
    },
    previous_month_posts: null,
    preview_posts: [
      {
        id: 'p1',
        postId: '123_456',
        message: 'hello',
        postType: 'text',
        mediaCount: '0',
        imageUrl: null,
        permalinkUrl: null,
        createdTime: '2026-12-12T03:00:00.000000Z',
        likeCount: 2,
        shareCount: null,
        commentCount: 0,
        categoryId: null,
        category: 'ยังไม่จัดหมวด',
        aiSummary: null,
        keywords: [],
        analysisStatus: 'pending',
      },
    ],
  };
  const serialized = serializeReportPreview(
    previewRow,
    'weekly',
    { startDate: '2026-12-12', endDate: '2026-12-18' },
    { id: 'uuid-page', external_page_id: '472557406152242', name: 'อบต.ท่าตูม', is_active: true }
  );
  assert.equal(serialized.preview.overview.totalPosts, 3);
  assert.equal(serialized.preview.overview.spanDays, 7);
  assert.equal(serialized.preview.overview.averagePostsPerDay, 0.43);
  assert.equal(serialized.preview.posts[0].mediaCount, 0);
  assert.equal(serialized.preview.postTypeBreakdown[1].type, 'unknown');
  assert.equal(serialized.preview.peakDay.date, '2026-12-12');
  assert.equal(serialized.meta.source, 'postgresql');
  assert.equal(serialized.meta.postListCount, 1);
  assert.equal(serialized.meta.postListTruncated, false);

  const saved = formatSavedReportsResponse(
    {
      total_reports: '12',
      with_snapshot: '9',
      without_snapshot: '3',
      filtered_total: '4',
      items: [
        {
          id: 'r-1',
          title: 'รายงานที่ 1',
          reportType: 'weekly',
          startDate: '2026-12-01',
          endDate: '2026-12-07',
          generatedAt: '2026-12-08T03:00:00.000Z',
          hasSnapshot: true,
          status: 'snapshot_available',
        },
        {
          id: 'r-2',
          title: null,
          reportType: 'weekly',
          startDate: '2026-11-24',
          endDate: '2026-11-30',
          generatedAt: '2026-12-01T03:00:00.000Z',
          hasSnapshot: false,
          status: 'snapshot_missing',
        },
      ],
    },
    { reportType: 'weekly', startDate: '2026-11-01', endDate: '2026-12-31', status: null, page: 1, limit: 2 }
  );
  assert.equal(saved.data.overview.totalReports, 12);
  assert.equal(saved.data.overview.withSnapshot, 9);
  assert.equal(saved.data.overview.withoutSnapshot, 3);
  assert.equal(saved.data.pagination.totalItems, 4);
  assert.equal(saved.data.pagination.totalPages, 2);
  assert.equal(saved.data.pagination.hasNextPage, true);
  assert.equal(saved.data.pagination.hasPreviousPage, false);
  assert.equal(saved.data.items.length, 2);
  assert.equal(saved.data.items[1].status, 'snapshot_missing');
  assert.equal(saved.meta.filters.reportType, 'weekly');
  assert.equal(saved.meta.timeZone, 'Asia/Bangkok');

  const detail = formatSavedReportDetail({
    id: 'r-1',
    title: 'รายงานที่ 1',
    report_type: 'monthly',
    start_date: '2026-11-01',
    end_date: '2026-11-30',
    filters: { pageId: '472557406152242' },
    snapshot: { overview: { totalPosts: 10 } },
    has_snapshot: true,
    generated_at: '2026-12-01T03:00:00.000Z',
  });
  assert.equal(detail.status, 'snapshot_available');
  assert.deepEqual(detail.filters, { pageId: '472557406152242' });
  assert.deepEqual(detail.snapshot, { overview: { totalPosts: 10 } });

  const missingSnapshot = formatSavedReportDetail({
    id: 'r-2',
    title: null,
    report_type: 'daily',
    start_date: '2026-12-01',
    end_date: '2026-12-01',
    filters: null,
    snapshot: null,
    has_snapshot: false,
    generated_at: '2026-12-02T03:00:00.000Z',
  });
  assert.equal(missingSnapshot.status, 'snapshot_missing');
  assert.equal(missingSnapshot.snapshot, null);

  // Reject malformed data instead of coercing or inventing values.
  assert.throws(() => countAsNumber('not-a-count'), /Invalid aggregate value/);
  assert.throws(() => countAsNumber('-1'), /Invalid aggregate value/);
  assert.throws(
    () => formatSavedReportsResponse(
      { total_reports: '1', with_snapshot: '1', without_snapshot: '1', filtered_total: '1', items: [] },
      { reportType: null, startDate: null, endDate: null, status: null, page: 1, limit: 10 }
    ),
    /Inconsistent saved reports overview counts/
  );
  assert.throws(() => formatSavedReportDetail(null), /Saved report not found/);
  assert.throws(
    () => formatSavedReportsResponse(
      {
        total_reports: '1',
        with_snapshot: '1',
        without_snapshot: '0',
        filtered_total: '1',
        items: [{
          id: 'r-1', title: null, reportType: 'weekly', startDate: '2026-12-07', endDate: '2026-12-01',
          generatedAt: '2026-12-08T00:00:00.000Z', hasSnapshot: true, status: 'snapshot_available',
        }],
      },
      { reportType: null, startDate: null, endDate: null, status: null, page: 1, limit: 10 }
    ),
    /Invalid saved report date range/
  );
  assert.throws(
    () => formatSavedReportsResponse(
      {
        total_reports: '1',
        with_snapshot: '1',
        without_snapshot: '0',
        filtered_total: '1',
        items: [{
          id: 'r-1', title: null, reportType: 'weekly', startDate: '2026-12-01', endDate: '2026-12-07',
          generatedAt: '2026-12-08T00:00:00.000Z', hasSnapshot: true, status: 'snapshot_missing',
        }],
      },
      { reportType: null, startDate: null, endDate: null, status: null, page: 1, limit: 10 }
    ),
    /Invalid saved report status/
  );
});

test('Reports mapper validates preview, saved list, and saved detail contracts', () => {
  const mapped = mapReportsApiToViewModel(previewResponse());
  assert.equal(mapped.preview.overview.totalPosts, 3);
  assert.equal(mapped.preview.posts[0].mediaCount, 0);
  assert.equal(mapped.preview.categoryBreakdown[0].color, '#64748B');
  assert.equal(mapped.exportCompatibility.apiPreviewExporterAvailable, true);
  assert.equal(mapped.exportCompatibility.canUseExistingExportPayload, false);

  assert.throws(
    () => mapReportsApiToViewModel(previewResponse({
      data: { preview: { ...previewResponse().data.preview, dateRange: { ...previewResponse().data.preview.dateRange, timeZone: 'UTC' } } },
    })),
    /unsupported date range or timezone/
  );
  assert.throws(
    () => mapReportsApiToViewModel(previewResponse({
      data: {
        preview: {
          ...previewResponse().data.preview,
          posts: [{ ...previewResponse().data.preview.posts[0], mediaCount: -1 }],
        },
      },
    })),
    /invalid posts\.mediaCount/
  );

  const saved = mapSavedReportsApiToViewModel(savedReportsResponse());
  assert.equal(saved.items.length, 1);
  assert.equal(saved.items[0].status, 'snapshot_available');
  assert.equal(saved.pagination.totalPages, 1);
  assert.equal(saved.overview.totalReports, 1);
  assert.equal(saved.meta.filters.reportType, 'weekly');

  assert.throws(
    () => mapSavedReportsApiToViewModel(savedReportsResponse({
      data: { overview: { totalReports: 2, withSnapshot: 1, withoutSnapshot: 0 } },
    })),
    /inconsistent overview counts/
  );
  assert.throws(
    () => mapSavedReportsApiToViewModel(savedReportsResponse({
      data: {
        pagination: { page: 1, limit: 10, totalItems: 5, totalPages: 2, hasNextPage: true, hasPreviousPage: false },
      },
    })),
    /inconsistent pagination totals/
  );
  assert.throws(
    () => mapSavedReportsApiToViewModel(savedReportsResponse({
      data: {
        items: [{ ...savedReportsResponse().data.items[0], hasSnapshot: false }],
      },
    })),
    /invalid item\.status/
  );
  assert.throws(
    () => mapSavedReportsApiToViewModel(savedReportsResponse({
      meta: { filters: { reportType: null, startDate: '2026-12-18', endDate: '2026-12-12', status: null } },
    })),
    /reversed filter date range/
  );

  const detail = mapSavedReportDetailApiToViewModel(savedDetailResponse());
  assert.equal(detail.id, 'r-1');
  assert.equal(detail.hasSnapshot, true);
  assert.equal(detail.status, 'snapshot_available');
  assert.deepEqual(detail.filters, { reportType: 'weekly' });
  assert.deepEqual(detail.snapshot, { overview: { totalPosts: 3 } });

  assert.throws(
    () => mapSavedReportDetailApiToViewModel(savedDetailResponse({
      data: { hasSnapshot: false, status: 'snapshot_missing', snapshot: { overview: { totalPosts: 3 } } },
    })),
    /inconsistent snapshot state/
  );
  assert.throws(
    () => mapSavedReportDetailApiToViewModel(savedDetailResponse({
      data: { startDate: '2026-12-18', endDate: '2026-12-12' },
    })),
    /reversed date range/
  );
});

test('API client and types expose Reports preview, saved list, and saved detail endpoints', async () => {
  const client = await readSource('src/services/apiClient.ts');
  const types = await readSource('src/types/api.ts');

  assert.match(client, /getReports: \(params: ReportsQueryParams = \{\}, requestOptions\?: ApiRequestOptions\)/);
  assert.match(client, /get<ReportsApiResponse\['data'\]>\('\/reports', params, requestOptions\)/);
  assert.match(client, /getSavedReports: \(params: SavedReportsQueryParams = \{\}, requestOptions\?: ApiRequestOptions\)/);
  assert.match(client, /get<SavedReportsApiResponse\['data'\]>\('\/reports\/saved', params, requestOptions\)/);
  assert.match(client, /getSavedReportDetail: \(id: string, requestOptions\?: ApiRequestOptions\)/);
  assert.match(client, /`\/reports\/saved\/\$\{encodeURIComponent\(id\)\}`/);
  assert.match(client, /export const getSavedReports = apiClient\.getSavedReports;/);
  assert.match(client, /export const getSavedReportDetail = apiClient\.getSavedReportDetail;/);

  for (const field of [
    'mediaCount: number;',
    'SavedReportStatus',
    'SavedReportsQueryParams',
    'SavedReportSummaryDto',
    'SavedReportsApiResponse',
    'SavedReportDetailApiResponse',
    'reportType?: ReportType;',
    'status?: SavedReportStatus;',
    'page?: number;',
    'limit?: number;',
    'hasSnapshot: boolean;',
  ]) {
    assert.ok(types.includes(field), `src/types/api.ts must include ${field}`);
  }
});

test('ReportsView is an API-only PostgreSQL Reports UI with overview, list, details, filters, creation limitation, and all states', async () => {
  const view = await readSource('src/components/ReportsView.tsx');

  // Props come from the PostgreSQL viewmodels only; no legacy Firestore props or direct API calls.
  assert.match(view, /import type \{[\s\S]*?ReportsApiViewModel[\s\S]*?SavedReportDetailApiViewModel[\s\S]*?SavedReportsApiViewModel[\s\S]*?\} from '\.\.\/services\/reportsApiMapper';/);
  assert.match(view, /data: ReportsApiViewModel \| null;/);
  assert.match(view, /isLoading: boolean;/);
  assert.match(view, /error: string \| null;/);
  assert.match(view, /onRetry: \(\) => void;/);
  assert.match(view, /onPreviewQueryChange: \(filters: ReportsQueryParams\) => void;/);
  assert.match(view, /savedReports: SavedReportsApiViewModel \| null;/);
  assert.match(view, /isSavedReportsLoading: boolean;/);
  assert.match(view, /savedReportsError: string \| null;/);
  assert.match(view, /onRetrySavedReports: \(\) => void;/);
  assert.match(view, /onSavedReportsFiltersChange: \(filters: SavedReportsQueryParams\) => void;/);
  assert.match(view, /savedReportDetail: SavedReportDetailApiViewModel \| null;/);
  assert.match(view, /onViewSavedReport: \(id: string\) => void;/);
  assert.equal(/firestore|firebase/i.test(view), false);
  assert.equal(/from '\.\.\/services\/(firebase|firestoreService|apiClient)'/.test(view), false);
  assert.equal(/fetch\(|getReports\(|getSavedReports\(|getSavedReportDetail\(/.test(view), false);
  assert.equal(/INITIAL_POSTS|MOCK_|mockData|INITIAL_FACEBOOK_PAGES/.test(view), false);
  assert.equal(/reportsHistory|dailyStats|monthlyStats|isStatsLoading|statsError/.test(view), false);

  // Loading / Error / Idle / Empty / Success states with retry.
  for (const state of ['loading', 'error', 'idle', 'empty', 'success']) {
    assert.match(view, new RegExp(`'${state}'`));
  }
  assert.match(view, /data-reports-view-state=\{previewState\}/);
  assert.match(view, /role="status"/);
  assert.match(view, /role="alert"/);
  assert.match(view, /onClick=\{onRetry\}/);
  assert.match(view, /onClick=\{onRetrySavedReports\}/);
  assert.match(view, /onClick=\{onRetrySavedReportDetail\}/);
  assert.match(view, /PostgreSQL Backend API/);

  // A. Report Overview
  assert.match(view, /Report Overview/);
  assert.match(view, /จำนวนรายงาน/);
  assert.match(view, /savedReports\?\.overview\.totalReports/);
  assert.match(view, /จำนวนโพสต์ที่เกี่ยวข้อง/);
  assert.match(view, /data\?\.preview\.overview\.totalPosts/);
  assert.match(view, /ช่วงเวลาของรายงาน/);
  assert.match(view, /สถานะข้อมูล/);
  assert.match(view, /data\.meta\.previewOnly/);
  assert.match(view, /data\.meta\.snapshotSaved/);

  // B. Report List with required columns, detail action, and pagination.
  assert.match(view, /Report List/);
  assert.match(view, /รายการรายงานที่บันทึกไว้ใน PostgreSQL/);
  assert.match(view, /ชื่อรายงาน/);
  assert.match(view, /ประเภทรายงาน/);
  assert.match(view, /วันที่สร้าง/);
  assert.match(view, /ช่วงข้อมูล/);
  assert.match(view, /ดูรายละเอียด/);
  assert.match(view, /savedReports\.items/);
  assert.match(view, /onViewSavedReport\(report\.id\)/);
  assert.match(view, /hasPreviousPage/);
  assert.match(view, /hasNextPage/);
  assert.match(view, /หน้า \{savedReports\.pagination\.page\}/);
  assert.match(view, /ยังไม่มีรายงานที่บันทึกไว้ใน PostgreSQL/);

  // C. Report Details from PostgreSQL data.
  assert.match(view, /Report Details/);
  assert.match(view, /savedReportDetail\.filters/);
  assert.match(view, /savedReportDetail\.snapshot/);
  assert.match(view, /data-report-details-state=\{detailState\}/);

  // D. Report Filters (report type, status, date range) wired to backend-supported params.
  assert.match(view, /Report Filters/);
  assert.match(view, /saved-filter-type/);
  assert.match(view, /saved-filter-status/);
  assert.match(view, /saved-filter-start/);
  assert.match(view, /saved-filter-end/);
  assert.match(view, /updateSavedFilters\(\{ reportType/);
  assert.match(view, /updateSavedFilters\(\{ status/);
  assert.match(view, /updateSavedFilters\(\{ startDate/);
  assert.match(view, /updateSavedFilters\(\{ endDate/);
  assert.match(view, /onSavedReportsFiltersChange/);
  assert.match(view, /snapshot_available/);
  assert.match(view, /snapshot_missing/);

  // E. Report Creation limitation, no fake creation/save flow.
  assert.match(view, /ข้อจำกัดการสร้างรายงาน/);
  assert.match(view, /POST \/api\/v1\/reports/);
  assert.match(view, /data-report-creation-limitation="true"/);
  assert.equal(/onCreateReport|createReport|saveReport|addDoc|setDoc/.test(view), false);

  // API-native export uses preview data only.
  assert.match(view, /exportReportPreviewToExcel/);
  assert.match(view, /exportReportPreviewToHtmlSnapshot/);
  assert.equal(/exportReportToExcel\(|exportReportToHtmlSnapshot\(/.test(view), false);
});

test('App wires Reports to PostgreSQL preview + saved endpoints and contains no Firestore loader', async () => {
  const app = await readSource('src/App.tsx');

  assert.match(app, /<ReportsView/);
  const reportsBlock = app.slice(app.indexOf('<ReportsView'), app.indexOf('/>', app.indexOf('<ReportsView')));
  assert.match(reportsBlock, /data=\{reportsApiData\}/);
  assert.match(reportsBlock, /isLoading=\{isReportsApiLoading\}/);
  assert.match(reportsBlock, /error=\{reportsApiError\}/);
  assert.match(reportsBlock, /onRetry=\{retryReportsApi\}/);
  assert.match(reportsBlock, /onPreviewQueryChange=\{handleReportsPreviewQueryChange\}/);
  assert.match(reportsBlock, /savedReports=\{savedReportsApiData\}/);
  assert.match(reportsBlock, /isSavedReportsLoading=\{isSavedReportsLoading\}/);
  assert.match(reportsBlock, /savedReportsError=\{savedReportsError\}/);
  assert.match(reportsBlock, /onRetrySavedReports=\{retrySavedReportsApi\}/);
  assert.match(reportsBlock, /onSavedReportsFiltersChange=\{handleSavedReportsFiltersChange\}/);
  assert.match(reportsBlock, /savedReportDetail=\{savedReportDetail\}/);
  assert.match(reportsBlock, /onViewSavedReport=\{handleViewSavedReport\}/);
  assert.match(reportsBlock, /onRetrySavedReportDetail=\{retrySavedReportDetail\}/);
  assert.match(reportsBlock, /onCloseSavedReportDetail=\{closeSavedReportDetail\}/);
  assert.equal(/posts=\{legacyPosts\}|pages=|reportsHistory|dailyStats=|monthlyStats=|statsError=|isStatsLoading=|onRetryStats=/.test(reportsBlock), false);

  // Reports data loading uses PostgreSQL endpoints with request sequencing + AbortController.
  assert.match(app, /getReports\(filters, \{ signal: controller\.signal \}\)/);
  assert.match(app, /getSavedReports\(normalizedFilters, \{ signal: controller\.signal \}\)/);
  assert.match(app, /getSavedReportDetail\(id, \{ signal: controller\.signal \}\)/);
  assert.match(app, /beginLatestRequest\(reportsApiRequestIdRef, reportsApiAbortRef\)/);
  assert.match(app, /beginLatestRequest\(savedReportsRequestIdRef, savedReportsAbortRef\)/);
  assert.match(app, /new AbortController\(\)/);
  assert.match(app, /savedReportsAbortRef\.current\?\.abort\(\)/);
  assert.match(app, /savedReportDetailAbortRef\.current\?\.abort\(\)/);
  assert.match(app, /mapReportsApiToViewModel/);
  assert.match(app, /mapSavedReportsApiToViewModel/);
  assert.match(app, /mapSavedReportDetailApiToViewModel/);

  // No legacy Reports Firestore state, loader, props, or handlers remain in App.
  for (const banned of [
    /\bloadFromFirestore\b/,
    /\bloadPostsFromFirestore\b/,
    /\bloadSupportingFirestoreData\b/,
    /\bretryDashboardStats\b/,
    /\blegacyPosts\b/,
    /\breportsHistory\b/,
    /\bliveDailyStats\b/,
    /\bliveMonthlyStats\b/,
    /\bisStatsLoading\b/,
    /\bstatsError\b/,
    /\buniquePostCount\b/,
    /\bpostsPageNumber\b/,
    /\bsetHasMorePosts\b/,
    /firestoreService/,
    /firebase/,
    /firestore/i,
  ]) {
    assert.equal(banned.test(app), false, `App.tsx must not retain legacy Reports Firestore symbol ${banned}`);
  }
  assert.equal(app.includes("if (activeMenu !== 'reports') return;"), false);

  // Sidebar count is PostgreSQL-backed and never tied to legacy Firestore state.
  assert.match(app, /totalPostsCount=\{totalPostsCount\}/);
  assert.match(app, /reportsApiData\?\.preview\.overview\.totalPosts/);
  assert.match(app, /dashboardApiData\?\.overview\.totalPosts/);
  assert.match(app, /topicsApiData\?\.totalPosts/);
});

test('Legacy Firebase modules and dependencies stay available for rollback while Topics/Dashboard/Manual Sync remain intact', async () => {
  // Rollback assets are preserved, but no source screen imports them into active PostgreSQL flows.
  await access(path.join(root, 'src/services/firebase.ts'));
  await access(path.join(root, 'src/services/firestoreService.ts'));
  const pkg = JSON.parse(await readSource('package.json'));
  assert.equal(typeof pkg.dependencies.firebase, 'string');

  const app = await readSource('src/App.tsx');
  assert.match(app, /getDashboard/);
  assert.match(app, /getTopics/);
  assert.match(app, /<DashboardView/);
  assert.match(app, /<TopicsView/);
  assert.match(app, /import SettingsView from '\.\/components\/SettingsView';/);
  assert.match(app, /<SettingsView \/>/);

  const topicsView = await readSource('src/components/TopicsView.tsx');
  assert.equal(/firestore|firebase|mockData/i.test(topicsView), false);

  const manualSync = await readSource('src/components/ManualSyncPanel.tsx');
  assert.match(manualSync, /startManualSync/);
  assert.match(manualSync, /pauseManualSync/);
  assert.match(manualSync, /cancelManualSync/);
  await access(path.join(root, 'server/src/routes/sync.routes.ts'));
});

test('No src file imports mock data and no Reports file contains mock fixtures or Firestore references', async () => {
  for (const file of await listSourceFiles()) {
    if (file === 'src/data/mockData.ts') continue;
    const source = await readSource(file);
    assert.equal(/from ['"][^'"]*mockData['"]/.test(source), false, `${file} must not import mockData`);
  }
  for (const file of [
    'src/components/ReportsView.tsx',
    'src/services/reportsApiMapper.ts',
    'src/services/exportService.ts',
  ]) {
    const source = await readSource(file);
    assert.equal(/firestore|firebase/i.test(source), false, `${file} must not reference Firestore/Firebase`);
  }
  const view = await readSource('src/components/ReportsView.tsx');
  assert.equal(/INITIAL_POSTS|MOCK_|mockData|INITIAL_FACEBOOK_PAGES/.test(view), false);
  const mapper = await readSource('src/services/reportsApiMapper.ts');
  assert.equal(/INITIAL_POSTS|MOCK_|mockData/.test(mapper), false);
});

test('Phase 5.13 Reports PostgreSQL migration report exists', async () => {
  await access(path.join(root, 'Report/PHASE_5_13_REPORTS_POSTGRESQL_MIGRATION.md'));
});
