import test from 'node:test';
import assert from 'node:assert/strict';
import { access, readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { mapTopicsApiToViewModel } from '../src/services/topicsApiMapper.ts';
import { formatTopicsResponse } from '../server/src/routes/topicsPayload.ts';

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

function apiResponse(overrides = {}) {
  return {
    success: true,
    data: {
      totalPosts: 25,
      analyzedPosts: 10,
      overview: {
        totalPosts: 25,
        analyzedPosts: 10,
        pendingPosts: 13,
        failedPosts: 2,
        categoriesFound: 2,
      },
      categorySummary: [
        {
          id: '11111111-1111-4111-8111-111111111111',
          name: 'ข่าวประชาสัมพันธ์',
          description: 'desc',
          count: 15,
          percentage: 60,
          avgLikes: 12,
          topKeywords: ['road'],
        },
        {
          id: null,
          name: 'ยังไม่จัดหมวด',
          description: null,
          count: 10,
          percentage: 40,
          avgLikes: null,
          topKeywords: [],
        },
      ],
      keywordsSummary: [{ keyword: 'road', postCount: 7 }],
      analysisStatus: { pending: 13, completed: 10, failed: 2 },
      monthlyTrend: [
        {
          month: '2026-12',
          categories: [
            { id: '11111111-1111-4111-8111-111111111111', name: 'ข่าวประชาสัมพันธ์', count: 10 },
          ],
        },
      ],
      dailyTrend: [{ date: '2026-12-01', totalPosts: 5, analyzedPosts: 2 }],
      contentMonthlyTrend: [{ month: '2026-12', totalPosts: 25, analyzedPosts: 10 }],
      contentPosts: {
        items: [
          {
            id: '22222222-2222-4222-8222-222222222222',
            postId: '123_456',
            messageExcerpt: 'hello',
            messageLength: 5,
            createdTime: '2026-12-01T00:00:00.000000Z',
            postType: 'text',
            permalinkUrl: 'https://example.test/post',
            categoryId: '11111111-1111-4111-8111-111111111111',
            categoryName: 'ข่าวประชาสัมพันธ์',
            analysisStatus: 'completed',
            analyzed: true,
          },
        ],
        pagination: {
          page: 2,
          limit: 10,
          totalItems: 25,
          totalPages: 3,
          hasNextPage: true,
          hasPreviousPage: true,
        },
      },
      ...overrides.data,
    },
    meta: {
      startDate: null,
      endDate: null,
      categoryId: null,
      page: 2,
      limit: 10,
      timeZone: 'Asia/Bangkok',
      ...overrides.meta,
    },
  };
}

function queryRow(overrides = {}) {
  return {
    total_posts: '25',
    analyzed_total: '10',
    analysis_status: { pending: '13', completed: '10', failed: '2' },
    categories_found: '2',
    category_summary: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: 'ข่าวประชาสัมพันธ์',
        description: 'desc',
        count: '15',
        avgLikes: '12',
        topKeywords: ['road'],
      },
      {
        id: null,
        name: 'ยังไม่จัดหมวด',
        description: null,
        count: '10',
        avgLikes: null,
        topKeywords: [],
      },
    ],
    keywords_summary: [{ keyword: 'road', postCount: '7' }],
    monthly_trend: [
      {
        month: '2026-12',
        categories: [{ id: '11111111-1111-4111-8111-111111111111', name: 'ข่าวประชาสัมพันธ์', count: '10' }],
      },
    ],
    daily_trend: [{ date: '2026-12-01', totalPosts: '5', analyzedPosts: '2' }],
    content_monthly_trend: [{ month: '2026-12', totalPosts: '25', analyzedPosts: '10' }],
    content_posts: [
      {
        id: '22222222-2222-4222-8222-222222222222',
        postId: '123_456',
        messageExcerpt: 'hello',
        messageLength: 5,
        createdTime: '2026-12-01T00:00:00.000000Z',
        postType: 'text',
        permalinkUrl: null,
        categoryId: null,
        categoryName: null,
        analysisStatus: 'pending',
        analyzed: false,
      },
    ],
    ...overrides,
  };
}

test('Topics API route uses PostgreSQL aggregates, parameterized queries, pagination, and no N+1 or writes', async () => {
  const route = await readSource('server/src/routes/topics.routes.ts');
  const payload = await readSource('server/src/routes/topicsPayload.ts');

  assert.match(route, /topicsRouter\.get\('\/'/);
  assert.match(route, /FROM public\.posts p/);
  assert.match(route, /LEFT JOIN public\.post_analysis pa ON pa\.post_id = p\.id/);
  assert.match(route, /LEFT JOIN public\.categories c ON c\.id = pa\.category_id/);
  assert.match(route, /AND \(\$2::date IS NULL OR p\.created_time >=/);
  assert.match(route, /AND \(\$3::date IS NULL OR p\.created_time </);
  assert.match(route, /AND \(\$4::uuid IS NULL OR \(pa\.category_id = \$4::uuid AND c\.is_active = true\)\)/);
  assert.match(route, /ORDER BY cs\.post_count::bigint DESC, cs\.name ASC/);
  assert.match(route, /count\(\*\) FILTER \(WHERE analysis_status = 'completed'\)/);
  assert.match(route, /COALESCE\(analysis_status, 'pending'\)/);
  assert.match(route, /categories_found/);
  assert.match(route, /daily_trend/);
  assert.match(route, /content_monthly_trend/);
  assert.match(route, /LIMIT \$5::integer OFFSET \$6::integer/);
  assert.match(route, /content_posts/);

  // Parameterized SQL: no template interpolation inside the aggregate SQL statement.
  const sqlBlock = route.slice(route.indexOf('const TOPICS_QUERY = `'), route.indexOf('`;', route.indexOf('const TOPICS_QUERY = `')));
  assert.equal(sqlBlock.includes('${'), false);
  assert.match(route, /client\.query<TopicsQueryRow>\(\s*TOPICS_QUERY,\s*\[\s*trackedPage\.id,\s*startDate \?\? null,\s*endDate \?\? null,\s*categoryId \?\? null,\s*limit,\s*offset\s*\]/);

  // Only the page lookup and one aggregate query run; no per-row queries.
  assert.equal((route.match(/client\.query/g) ?? []).length, 2);
  assert.equal(/for\s*\(|\.map\(async|Promise\.all/.test(route), false);

  // Read-only: no INSERT/UPDATE/DELETE anywhere in the route or formatter.
  assert.equal(/\b(INSERT|UPDATE|DELETE)\b/i.test(route), false);
  assert.equal(/\b(INSERT|UPDATE|DELETE)\b/i.test(payload), false);
  assert.equal(/firestore|firebase|meta\/graph|scheduler/i.test(route), false);
  assert.equal(/firestore|firebase|meta\/graph|scheduler/i.test(payload), false);

  // Pagination validation uses bounded integers and the payload constants.
  assert.match(route, /TOPICS_DEFAULT_PAGE_LIMIT/);
  assert.match(route, /TOPICS_MAX_PAGE_LIMIT/);
  assert.match(route, /parseBoundedInteger\(pageRaw, 1, 1, MAX_PAGE_NUMBER\)/);
  assert.match(route, /parseBoundedInteger\(limitRaw, TOPICS_DEFAULT_PAGE_LIMIT, 1, TOPICS_MAX_PAGE_LIMIT\)/);
  assert.match(payload, /TOPICS_DEFAULT_PAGE_LIMIT = 10/);
  assert.match(payload, /TOPICS_MAX_PAGE_LIMIT = 50/);
});

test('Topics API response formatter maps real aggregates without fabricating data', () => {
  const formatted = formatTopicsResponse(queryRow(), {
    startDate: null,
    endDate: null,
    categoryId: null,
    page: 2,
    limit: 10,
  });

  assert.equal(formatted.data.totalPosts, 25);
  assert.equal(formatted.data.analyzedPosts, 10);
  assert.deepEqual(formatted.data.overview, {
    totalPosts: 25,
    analyzedPosts: 10,
    pendingPosts: 13,
    failedPosts: 2,
    categoriesFound: 2,
  });
  assert.deepEqual(formatted.data.analysisStatus, { pending: 13, completed: 10, failed: 2 });
  assert.deepEqual(formatted.data.categorySummary.map((category) => [category.name, category.count, category.percentage]), [
    ['ข่าวประชาสัมพันธ์', 15, 60],
    ['ยังไม่จัดหมวด', 10, 40],
  ]);
  assert.equal(formatted.data.categorySummary[1].id, null);
  assert.equal(formatted.data.categorySummary[1].avgLikes, null);
  assert.deepEqual(formatted.data.keywordsSummary, [{ keyword: 'road', postCount: 7 }]);
  assert.deepEqual(formatted.data.dailyTrend, [{ date: '2026-12-01', totalPosts: 5, analyzedPosts: 2 }]);
  assert.deepEqual(formatted.data.contentMonthlyTrend, [{ month: '2026-12', totalPosts: 25, analyzedPosts: 10 }]);
  assert.deepEqual(formatted.data.contentPosts.pagination, {
    page: 2,
    limit: 10,
    totalItems: 25,
    totalPages: 3,
    hasNextPage: true,
    hasPreviousPage: true,
  });
  assert.equal(formatted.data.contentPosts.items[0].analyzed, false);
  assert.equal(formatted.data.contentPosts.items[0].analysisStatus, 'pending');
  assert.equal(formatted.data.contentPosts.items[0].categoryName, null);
  assert.equal(formatted.meta.page, 2);
  assert.equal(formatted.meta.limit, 10);
  assert.equal(formatted.meta.timeZone, 'Asia/Bangkok');

  // Last page and first page boundaries.
  const lastPage = formatTopicsResponse(queryRow(), { startDate: null, endDate: null, categoryId: null, page: 3, limit: 10 });
  assert.equal(lastPage.data.contentPosts.pagination.hasNextPage, false);
  assert.equal(lastPage.data.contentPosts.pagination.hasPreviousPage, true);
  const firstPage = formatTopicsResponse(queryRow(), { startDate: null, endDate: null, categoryId: null, page: 1, limit: 10 });
  assert.equal(firstPage.data.contentPosts.pagination.hasNextPage, true);
  assert.equal(firstPage.data.contentPosts.pagination.hasPreviousPage, false);

  // Empty dataset: real zero aggregates, empty arrays, no fabricated categories or keywords.
  const empty = formatTopicsResponse(queryRow({
    total_posts: '0',
    analyzed_total: '0',
    analysis_status: { pending: '0', completed: '0', failed: '0' },
    categories_found: '0',
    category_summary: [],
    keywords_summary: [],
    monthly_trend: [],
    daily_trend: [],
    content_monthly_trend: [],
    content_posts: [],
  }), { startDate: null, endDate: null, categoryId: null, page: 1, limit: 10 });
  assert.equal(empty.data.totalPosts, 0);
  assert.equal(empty.data.overview.pendingPosts, 0);
  assert.equal(empty.data.overview.categoriesFound, 0);
  assert.deepEqual(empty.data.categorySummary, []);
  assert.deepEqual(empty.data.keywordsSummary, []);
  assert.deepEqual(empty.data.dailyTrend, []);
  assert.deepEqual(empty.data.contentMonthlyTrend, []);
  assert.deepEqual(empty.data.contentPosts.items, []);
  assert.equal(empty.data.contentPosts.pagination.totalPages, 0);
  assert.equal(empty.data.contentPosts.pagination.hasNextPage, false);

  // Invalid safe-integer aggregate values are rejected instead of coerced.
  assert.throws(() => formatTopicsResponse(queryRow({ total_posts: 'not-a-count' }), {
    startDate: null, endDate: null, categoryId: null, page: 1, limit: 10,
  }), /Invalid aggregate value/);
});

test('Topics API mapper maps all Content Intelligence fields correctly and validates response', () => {
  const mapped = mapTopicsApiToViewModel(apiResponse());

  assert.equal(mapped.totalPosts, 25);
  assert.equal(mapped.analyzedPosts, 10);
  assert.deepEqual(mapped.overview, {
    totalPosts: 25,
    analyzedPosts: 10,
    pendingPosts: 13,
    failedPosts: 2,
    categoriesFound: 2,
  });
  assert.equal(mapped.filters.page, 2);
  assert.equal(mapped.filters.limit, 10);
  assert.equal(mapped.filters.timeZone, 'Asia/Bangkok');
  assert.equal(mapped.categorySummary[0].categoryId, '11111111-1111-4111-8111-111111111111');
  assert.equal(mapped.categorySummary[1].categoryId, null);
  assert.equal(mapped.categorySummary[1].categoryName, 'ยังไม่จัดหมวด');
  assert.deepEqual(mapped.keywordsSummary, [{ keyword: 'road', postCount: 7 }]);
  assert.deepEqual(mapped.dailyTrend, [{ date: '2026-12-01', totalPosts: 5, analyzedPosts: 2 }]);
  assert.deepEqual(mapped.contentMonthlyTrend, [{ month: '2026-12', totalPosts: 25, analyzedPosts: 10 }]);
  assert.equal(mapped.contentPosts.items[0].postId, '123_456');
  assert.equal(mapped.contentPosts.items[0].analysisStatus, 'completed');
  assert.equal(mapped.contentPosts.items[0].analyzed, true);
  assert.deepEqual(mapped.contentPosts.pagination, {
    page: 2,
    limit: 10,
    totalItems: 25,
    totalPages: 3,
    hasNextPage: true,
    hasPreviousPage: true,
  });
  assert.equal(mapped.aiTopics, null);
  assert.equal(mapped.engagementSummary, null);

  assert.throws(
    () => mapTopicsApiToViewModel(apiResponse({ data: { overview: { totalPosts: 999 } } })),
    /inconsistent overview totals|invalid overview/
  );
  assert.throws(
    () => mapTopicsApiToViewModel(apiResponse({ meta: { startDate: '2026-12-02', endDate: '2026-12-01' } })),
    /reversed date range/
  );
  assert.throws(
    () => mapTopicsApiToViewModel(apiResponse({
      data: {
        contentPosts: {
          items: [],
          pagination: { page: 1, limit: 10, totalItems: 20, totalPages: 2, hasNextPage: true, hasPreviousPage: false },
        },
      },
    })),
    /inconsistent content post pagination totals/
  );
});

test('App and TopicsView use the PostgreSQL Topics API with no Firestore loader for Topics', async () => {
  const app = await readSource('src/App.tsx');
  const view = await readSource('src/components/TopicsView.tsx');
  const sidebar = await readSource('src/components/Sidebar.tsx');
  const topbar = await readSource('src/components/Topbar.tsx');

  // Phase 5.13 completed the Reports migration, so no Firestore loader remains in App.
  assert.equal(app.includes("if (activeMenu !== 'reports') return;"), false);
  assert.equal(app.includes("activeMenu !== 'topics' && activeMenu !== 'reports'"), false);
  assert.equal(/hasFirebaseConfig|fetchPostsWithCursor|firestoreService/.test(app), false);
  assert.match(app, /getTopics/);

  const topicsBlock = app.slice(app.indexOf("{activeMenu === 'topics' && ("), app.indexOf("{activeMenu === 'reports' && ("));
  assert.match(topicsBlock, /<TopicsView/);
  assert.match(topicsBlock, /data=\{topicsApiData\}/);
  assert.match(topicsBlock, /isLoading=\{isTopicsApiLoading\}/);
  assert.match(topicsBlock, /error=\{topicsApiError\}/);
  assert.match(topicsBlock, /onRetry=\{retryTopicsApi\}/);
  assert.match(topicsBlock, /onPageChange=\{handleTopicsPageChange\}/);
  assert.equal(/legacyPosts|isAnalysisLoading|analysisError|onRetryAnalyses|isPostsLoading|postsError|onRetryPosts|categories=/.test(topicsBlock), false);

  // Cache key and fetch include pagination so pages are not mixed.
  assert.match(app, /normalizedFilters\.page/);
  assert.match(app, /normalizedFilters\.limit/);
  assert.match(app, /getTopics\(normalizedFilters, \{ signal: controller\.signal \}\)/);
  assert.match(app, /const handleTopicsPageChange = useCallback/);

  // TopicsView is API-only and has no legacy Firestore props/imports or direct fetch.
  assert.match(view, /import type \{ TopicsApiViewModel \} from '\.\.\/services\/topicsApiMapper';/);
  assert.match(view, /data: TopicsApiViewModel \| null;/);
  assert.match(view, /isLoading: boolean;/);
  assert.match(view, /error: string \| null;/);
  assert.match(view, /onRetry: \(\) => void;/);
  assert.match(view, /onPageChange: \(page: number\) => void;/);
  assert.equal(/firestore|firebase|spark|ollama/i.test(view), false);
  assert.equal(/from '\.\.\/services\/(firebase|firestoreService|apiClient)'/.test(view), false);
  assert.equal(/\b(posts|pages|categories):\s*(Post|FacebookPage|Category)\[\]/.test(view), false);
  assert.equal(/fetch\(|getTopics\(/.test(view), false);
  assert.equal(/mockData/.test(view), false);

  // Menu + header copy.
  assert.match(sidebar, /label: 'วิเคราะห์เนื้อหา'/);
  assert.equal(sidebar.includes('วิเคราะห์หัวข้อ'), false);
  assert.match(topbar, /title: 'Content Intelligence'/);
  assert.match(topbar, /วิเคราะห์เนื้อหาและรูปแบบการสื่อสารขององค์การบริหารส่วนตำบลท่าตูม/);
  assert.match(view, /Content Intelligence/);
  assert.match(view, /วิเคราะห์เนื้อหาและรูปแบบการสื่อสารขององค์การบริหารส่วนตำบลท่าตูม/);
});

test('TopicsView implements loading, error, empty, success states, overview KPIs, distribution, trends, table, and keyword empty state', async () => {
  const view = await readSource('src/components/TopicsView.tsx');

  for (const state of ['loading', 'error', 'idle', 'empty', 'success']) {
    assert.match(view, new RegExp(`'${state}'`));
  }
  assert.match(view, /data-topics-view-state=\{viewState\}/);
  assert.match(view, /role="status"/);
  assert.match(view, /role="alert"/);
  assert.match(view, /onClick=\{onRetry\}/);
  assert.match(view, /PostgreSQL Backend API/);

  // A. Content Overview KPI from API overview fields.
  for (const field of [
    'data.overview.totalPosts',
    'data.overview.analyzedPosts',
    'data.overview.pendingPosts',
    'data.overview.categoriesFound',
  ]) {
    assert.match(view, new RegExp(field.replace(/\./g, '\\.')));
  }
  for (const label of ['จำนวนโพสต์ทั้งหมด', 'โพสต์ที่วิเคราะห์แล้ว', 'โพสต์ที่รอวิเคราะห์', 'จำนวนหมวดหมู่ที่พบ']) {
    assert.match(view, new RegExp(label));
  }

  // B. Topic Distribution from categorySummary with count and percentage.
  assert.match(view, /Topic Distribution/);
  assert.match(view, /data\.categorySummary/);
  assert.match(view, /category\.percentage/);
  assert.match(view, /category\.count/);
  assert.match(view, /sort\(\(a, b\) => b\.count - a\.count/);

  // C. Top Topics separates Categories from AI-Derived Topics.
  assert.match(view, /Top Topics/);
  assert.match(view, /Top Categories/);
  assert.match(view, /AI-Derived Topics/);
  assert.match(view, /ไม่ใช่หัวข้อจาก AI/);
  assert.match(view, /ยังไม่มีข้อมูลหัวข้อจาก AI/);
  assert.equal(/AI Topic.*categorySummary|categorySummary.*AI Topic/.test(view), false);

  // D. Keyword Insights from PostgreSQL keywordsSummary with exact empty state.
  assert.match(view, /Keyword Insights/);
  assert.match(view, /data\??\.keywordsSummary/);
  assert.match(view, /ยังไม่มีข้อมูลวิเคราะห์เนื้อหา/);

  // E. Daily and monthly content trends from API-provided series.
  assert.match(view, /Content Trend — รายวัน/);
  assert.match(view, /Content Trend — รายเดือน/);
  assert.match(view, /data\.dailyTrend/);
  assert.match(view, /data\.contentMonthlyTrend/);

  // F. Paginated Content Analysis Table with required columns, statuses, and detail action.
  assert.match(view, /Content Analysis Table/);
  assert.match(view, /data\.contentPosts\.items/);
  assert.match(view, /data\.contentPosts\.pagination/);
  assert.match(view, /วันที่เผยแพร่/);
  assert.match(view, /ข้อความโพสต์/);
  assert.match(view, /สถานะการวิเคราะห์/);
  assert.match(view, /ดูรายละเอียดโพสต์/);
  assert.match(view, /'Analyzed'/);
  assert.match(view, /'Pending Analysis'/);
  assert.match(view, /post\.messageExcerpt/);
  assert.match(view, /post\.permalinkUrl/);
  assert.match(view, /onPageChange\(data\.contentPosts\.pagination\.page - 1\)/);
  assert.match(view, /onPageChange\(data\.contentPosts\.pagination\.page \+ 1\)/);
  assert.match(view, /hasPreviousPage/);
  assert.match(view, /hasNextPage/);
  assert.equal(/INITIAL_POSTS|mockData/.test(view), false);
});

test('API types and client expose Topics pagination and Content Intelligence DTO fields', async () => {
  const apiClient = await readSource('src/services/apiClient.ts');
  const types = await readSource('src/types/api.ts');

  assert.match(apiClient, /getTopics: \(params: TopicsQueryParams = \{\}, requestOptions\?: ApiRequestOptions\)/);
  assert.match(apiClient, /get<TopicsApiResponse\['data'\]>\('\/topics', params, requestOptions\)/);
  for (const field of [
    'overview: TopicsOverviewDto',
    'dailyTrend: TopicsDailyTrendDto[]',
    'contentMonthlyTrend: TopicsMonthTrendDto[]',
    'contentPosts:',
    'page?: number',
    'limit?: number',
    'pendingPosts: number',
    'categoriesFound: number',
  ]) {
    assert.ok(types.includes(field), `src/types/api.ts must include ${field}`);
  }
});

test('No src file imports mock data and no Topics file contains mock fixtures or Firestore references', async () => {
  for (const file of await listSourceFiles()) {
    if (file === 'src/data/mockData.ts') continue;
    const source = await readSource(file);
    assert.equal(/from ['"][^'"]*mockData['"]/.test(source), false, `${file} must not import mockData`);
  }
  const view = await readSource('src/components/TopicsView.tsx');
  const mapper = await readSource('src/services/topicsApiMapper.ts');
  for (const source of [view, mapper]) {
    assert.equal(/firestore|firebase/i.test(source), false);
    assert.equal(/INITIAL_POSTS|MOCK_|mockData/.test(source), false);
  }
});

test('Phase 5.12 report exists', async () => {
  await access(path.join(root, 'Report/PHASE_5_12_CONTENT_INTELLIGENCE.md'));
});
