import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import DashboardView from './components/DashboardView';
import PostsView from './components/PostsView';
import TopicsView from './components/TopicsView';
import ReportsView from './components/ReportsView';
import SettingsView from './components/SettingsView';
import { CATEGORY_ID_TO_NAME, CATEGORY_TAXONOMY } from './config/categoryTaxonomy';
import {
  AnalysisReport,
  CategoryName,
  DailyStat,
  DashboardFilterState,
  FacebookPage,
  MenuSection,
  MonthlyStat,
  Post,
  PostType,
  SystemSettings,
} from './types/analytics';
import { FirestorePostAnalysisDoc, FirestorePostDoc, TRACKED_FACEBOOK_PAGE_ID } from './types/firestore';
import { hasFirebaseConfig } from './services/firebase';
import {
  clearFirestoreMemoryCache,
  fetchDailyStatsRange,
  fetchFacebookPages,
  fetchMonthlyStatsRange,
  fetchPostAnalyses,
  fetchPostsWithCursor,
} from './services/firestoreService';
import { deduplicatePostsByPostId } from './services/postAnalyzer';
import { clearStatsMemoryCache } from './services/statsAggregationService';
import { ApiClientError, getCategories, getDashboard, getPosts, getTopics, getReports } from './services/apiClient';
import { beginLatestRequest, getCachedValue, invalidateLatestRequest, isLatestRequest } from './services/requestControl';
import type { PostsQueryParams, ReportsQueryParams, TopicsQueryParams } from './types/api';
import { mapCategoryApiToPostsOption, mapPostApiToPost } from './services/postsApiMapper';
import type { PostsCategoryOption } from './types/analytics';
import { mapDashboardApiToViewModel } from './services/dashboardApiMapper';
import type { DashboardApiViewModel } from './services/dashboardApiMapper';
import { mapTopicsApiToViewModel } from './services/topicsApiMapper';
import type { TopicsApiViewModel } from './services/topicsApiMapper';
import { mapReportsApiToViewModel } from './services/reportsApiMapper';
import type { ReportsApiViewModel } from './services/reportsApiMapper';

function todayDate(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

const DEFAULT_SETTINGS: SystemSettings = {
  metaGraphApiVersion: 'v27.0',
  metaApiBaseUrl: 'https://graph.facebook.com',
  syncIntervalMinutes: 60,
  autoDeduplicateByPostId: true,
  ollamaEndpoint: 'http://localhost:11434',
  ollamaModel: 'llama3.1',
  ollamaEnabled: false,
  futureBackendApiBaseUrl: '',
  postRetentionMonths: 12,
  syncLogRetentionDays: 90,
  useSummaryCollectionsForDashboard: true,
  enableMemoryCache: true,
};

const DEFAULT_DASHBOARD_FILTERS: DashboardFilterState = {
  startDate: `${Number(todayDate().slice(0, 4)) - 1}${todayDate().slice(4)}`,
  endDate: todayDate(),
  pageId: 'all',
  postType: 'all',
  granularity: 'monthly',
};

function defaultStatsRange() {
  return {
    startDate: DEFAULT_DASHBOARD_FILTERS.startDate,
    endDate: DEFAULT_DASHBOARD_FILTERS.endDate,
    startMonth: DEFAULT_DASHBOARD_FILTERS.startDate.slice(0, 7),
    endMonth: DEFAULT_DASHBOARD_FILTERS.endDate.slice(0, 7),
  };
}

function mapFirestorePosts(
  docs: FirestorePostDoc[],
  analysesMap: Map<string, FirestorePostAnalysisDoc>,
  categoryNames: Map<string, CategoryName>
): Post[] {
  return docs.map((post) => {
    const analysis = analysesMap.get(post.postId);
    const categoryId = analysis?.categoryId ?? null;
    const category = categoryId ? categoryNames.get(categoryId) ?? categoryId : '—';

    return {
      id: post.postId,
      postId: post.postId,
      pageId: post.pageId,
      message: post.message,
      postType: post.postType,
      mediaCount: post.mediaUrl ? 1 : 0,
      imageUrl: post.mediaUrl ?? undefined,
      permalinkUrl: post.permalinkUrl,
      createdTime: post.createdTime,
      likeCount: post.likeCount,
      shareCount: post.shareCount,
      commentCount: post.commentCount,
      categoryId: categoryId ?? '',
      category,
      aiSummary: analysis?.aiSummary ?? '',
      keywords: analysis?.keywords ?? [],
      analyzed: Boolean(analysis),
      analysisStatus: analysis ? 'completed' : post.analysisStatus,
      updatedAt: post.updatedAt,
    };
  });
}

export default function App() {
  const firebaseConfigured = hasFirebaseConfig();
  const [activeMenu, setActiveMenu] = useState<MenuSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [pages, setPages] = useState<FacebookPage[]>([]);
  const [legacyPosts, setLegacyPosts] = useState<Post[]>([]);
  const [apiPosts, setApiPosts] = useState<Post[]>([]);
  const [apiCategories, setApiCategories] = useState<PostsCategoryOption[]>([]);
  const [isApiPostsLoading, setIsApiPostsLoading] = useState(false);
  const [apiPostsError, setApiPostsError] = useState<string | null>(null);
  const [isApiCategoriesLoading, setIsApiCategoriesLoading] = useState(false);
  const [apiCategoriesError, setApiCategoriesError] = useState<string | null>(null);
  const [isUsingLiveApi, setIsUsingLiveApi] = useState(false);
  const [hasMoreApiPosts, setHasMoreApiPosts] = useState(false);
  const [apiPostsPageNumber, setApiPostsPageNumber] = useState(1);
  const [dashboardApiData, setDashboardApiData] = useState<DashboardApiViewModel | null>(null);
  const [isDashboardApiLoading, setIsDashboardApiLoading] = useState(false);
  const [dashboardApiError, setDashboardApiError] = useState<string | null>(null);
  const [topicsApiData, setTopicsApiData] = useState<TopicsApiViewModel | null>(null);
  const [isTopicsApiLoading, setIsTopicsApiLoading] = useState(false);
  const [topicsApiError, setTopicsApiError] = useState<string | null>(null);
  const [reportsApiData, setReportsApiData] = useState<ReportsApiViewModel | null>(null);
  const [isReportsApiLoading, setIsReportsApiLoading] = useState(false);
  const [reportsApiError, setReportsApiError] = useState<string | null>(null);
  const categories = CATEGORY_TAXONOMY;
  const reportsHistory: AnalysisReport[] = [];
  const [settings, setSettings] = useState<SystemSettings>(DEFAULT_SETTINGS);

  const [liveDailyStats, setLiveDailyStats] = useState<DailyStat[]>([]);
  const [liveMonthlyStats, setLiveMonthlyStats] = useState<MonthlyStat[]>([]);
  const [isStatsLoading, setIsStatsLoading] = useState(firebaseConfigured);
  const [statsError, setStatsError] = useState<string | null>(null);
  const [isAnalysisLoading, setIsAnalysisLoading] = useState(firebaseConfigured);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [isPostsLoading, setIsPostsLoading] = useState(firebaseConfigured);
  const [postsError, setPostsError] = useState<string | null>(null);
  const [isUsingLiveFirestore, setIsUsingLiveFirestore] = useState(false);
  const [hasMorePosts, setHasMorePosts] = useState(false);
  const [postsPageNumber, setPostsPageNumber] = useState(1);
  const isMountedRef = useRef(false);
  const postsRequestIdRef = useRef(0);
  const apiPostsRequestIdRef = useRef(0);
  const apiCategoriesRequestIdRef = useRef(0);
  const apiPostsAbortRef = useRef<AbortController | null>(null);
  const apiCategoriesAbortRef = useRef<AbortController | null>(null);
  const apiPostsCursorStackRef = useRef<Array<string | null>>([null]);
  const apiPostsCursorIndexRef = useRef(0);
  const apiNextPostsCursorRef = useRef<string | null>(null);
  const apiPostsFiltersRef = useRef<PostsQueryParams>({});
  const apiCategoriesLoadedRef = useRef(false);
  const dashboardApiRequestIdRef = useRef(0);
  const dashboardApiAbortRef = useRef<AbortController | null>(null);
  const dashboardApiCacheRef = useRef(new Map<string, DashboardApiViewModel>());
  const topicsApiRequestIdRef = useRef(0);
  const topicsApiAbortRef = useRef<AbortController | null>(null);
  const topicsApiFiltersRef = useRef<TopicsQueryParams>({});
  const topicsApiCacheRef = useRef(new Map<string, TopicsApiViewModel>());
  const reportsApiRequestIdRef = useRef(0);
  const reportsApiAbortRef = useRef<AbortController | null>(null);
  const reportsApiFiltersRef = useRef<ReportsQueryParams>({});
  const reportsApiCacheRef = useRef(new Map<string, ReportsApiViewModel>());
  const supportingRequestIdRef = useRef(0);
  const firestorePostsRef = useRef<FirestorePostDoc[] | null>(null);
  const postAnalysesRef = useRef<Map<string, FirestorePostAnalysisDoc>>(new Map());
  const categoryNamesRef = useRef<Map<string, CategoryName>>(CATEGORY_ID_TO_NAME);
  const postsCursorStackRef = useRef<Array<string | null>>([null]);
  const postsCursorIndexRef = useRef(0);
  const nextPostsCursorRef = useRef<string | null>(null);

  const [dashboardFilters, setDashboardFilters] = useState<DashboardFilterState>(
    DEFAULT_DASHBOARD_FILTERS
  );
  const [postsInitialTypeFilter, setPostsInitialTypeFilter] = useState<
    PostType | 'all'
  >('all');

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      postsRequestIdRef.current += 1;
      supportingRequestIdRef.current += 1;
      apiPostsRequestIdRef.current += 1;
      apiCategoriesRequestIdRef.current += 1;
      apiPostsAbortRef.current?.abort();
      apiCategoriesAbortRef.current?.abort();
      dashboardApiRequestIdRef.current += 1;
      dashboardApiAbortRef.current?.abort();
      topicsApiRequestIdRef.current += 1;
      topicsApiAbortRef.current?.abort();
      reportsApiRequestIdRef.current += 1;
      reportsApiAbortRef.current?.abort();
    };
  }, []);

  const loadPostsFromFirestore = useCallback(async (useCache: boolean, cursor: string | null = null) => {
    const requestId = ++postsRequestIdRef.current;
    setIsPostsLoading(true);
    setPostsError(null);

    try {
      const postsPage = await fetchPostsWithCursor(
        { limit: 50, pageId: TRACKED_FACEBOOK_PAGE_ID, sortOrder: 'desc', ...(cursor ? { cursor } : {}) },
        { useCache }
      );
      if (!isMountedRef.current || requestId !== postsRequestIdRef.current) {
        return { hasData: false };
      }

      firestorePostsRef.current = postsPage.items;
      nextPostsCursorRef.current = postsPage.nextCursor;
      setHasMorePosts(postsPage.hasMore);
      setLegacyPosts(mapFirestorePosts(postsPage.items, postAnalysesRef.current, categoryNamesRef.current));
      setIsUsingLiveFirestore(true);
      setPostsError(null);
      setIsAnalysisLoading(true);
      setAnalysisError(null);
      void fetchPostAnalyses(postsPage.items.map((post) => post.postId), useCache)
        .then((analyses) => {
          if (!isMountedRef.current || requestId !== postsRequestIdRef.current) return;
          postAnalysesRef.current = analyses;
          setLegacyPosts(mapFirestorePosts(postsPage.items, analyses, categoryNamesRef.current));
          setIsAnalysisLoading(false);
        })
        .catch((error) => {
          if (!isMountedRef.current || requestId !== postsRequestIdRef.current) return;
          setAnalysisError(error instanceof Error ? error.message : 'โหลดผลวิเคราะห์ไม่สำเร็จ');
          setIsAnalysisLoading(false);
        });
      return { hasData: postsPage.items.length > 0 };
    } catch (error) {
      if (isMountedRef.current && requestId === postsRequestIdRef.current) {
        firestorePostsRef.current = null;
        setLegacyPosts([]);
        setIsUsingLiveFirestore(false);
        setHasMorePosts(false);
        nextPostsCursorRef.current = null;
        setIsAnalysisLoading(false);
        setPostsError(
          error instanceof Error ? error.message : 'เกิดข้อผิดพลาดที่ไม่ทราบสาเหตุ'
        );
        console.warn('Firestore Posts load failed.', error);
      }
      return { hasData: false };
    } finally {
      if (isMountedRef.current && requestId === postsRequestIdRef.current) {
        setIsPostsLoading(false);
      }
    }
  }, []);

  const loadPostsFromApi = useCallback(async (filters: PostsQueryParams, cursor: string | null = null) => {
    apiPostsAbortRef.current?.abort();
    const controller = new AbortController();
    apiPostsAbortRef.current = controller;
    const requestId = ++apiPostsRequestIdRef.current;
    setIsApiPostsLoading(true);
    setApiPostsError(null);
    setIsUsingLiveApi(false);

    try {
      const response = await getPosts({
        limit: 50,
        ...filters,
        ...(cursor ? { cursor } : {}),
      }, { signal: controller.signal });
      if (!isMountedRef.current || requestId !== apiPostsRequestIdRef.current) return;

      setApiPosts(response.data.map(mapPostApiToPost));
      setHasMoreApiPosts(response.pagination.hasNextPage);
      apiNextPostsCursorRef.current = response.pagination.nextCursor;
      setIsUsingLiveApi(true);
      setApiPostsError(null);
    } catch (error) {
      if (!isMountedRef.current || requestId !== apiPostsRequestIdRef.current) return;
      if (error instanceof ApiClientError && error.kind === 'aborted') return;
      setApiPosts([]);
      setHasMoreApiPosts(false);
      apiNextPostsCursorRef.current = null;
      setIsUsingLiveApi(false);
      setApiPostsError(error instanceof Error ? error.message : 'ไม่สามารถโหลด Posts จาก Backend API ได้');
    } finally {
      if (isMountedRef.current && requestId === apiPostsRequestIdRef.current) {
        setIsApiPostsLoading(false);
      }
    }
  }, []);

  const loadCategoriesFromApi = useCallback(async (retry = false) => {
    if (apiCategoriesLoadedRef.current && !retry) return;
    apiCategoriesAbortRef.current?.abort();
    const controller = new AbortController();
    apiCategoriesAbortRef.current = controller;
    const requestId = ++apiCategoriesRequestIdRef.current;
    setIsApiCategoriesLoading(true);
    setApiCategoriesError(null);

    try {
      const response = await getCategories({ signal: controller.signal });
      if (!isMountedRef.current || requestId !== apiCategoriesRequestIdRef.current) return;
      setApiCategories(response.data.map(mapCategoryApiToPostsOption));
      apiCategoriesLoadedRef.current = true;
      setApiCategoriesError(null);
    } catch (error) {
      if (!isMountedRef.current || requestId !== apiCategoriesRequestIdRef.current) return;
      if (error instanceof ApiClientError && error.kind === 'aborted') return;
      setApiCategories([]);
      apiCategoriesLoadedRef.current = false;
      setApiCategoriesError(error instanceof Error ? error.message : 'ไม่สามารถโหลด Categories จาก Backend API ได้');
    } finally {
      if (isMountedRef.current && requestId === apiCategoriesRequestIdRef.current) {
        setIsApiCategoriesLoading(false);
      }
    }
  }, []);

  const loadDashboardFromApi = useCallback(async (startDate: string, endDate: string, retry = false) => {
    const requestId = beginLatestRequest(dashboardApiRequestIdRef, dashboardApiAbortRef);
    const cacheKey = `${startDate}:${endDate}`;
    const cached = getCachedValue(dashboardApiCacheRef.current, cacheKey, retry);
    if (cached) {
      setDashboardApiData(cached);
      setDashboardApiError(null);
      setIsDashboardApiLoading(false);
      return;
    }

    const controller = new AbortController();
    dashboardApiAbortRef.current = controller;
    setDashboardApiData(null);
    setDashboardApiError(null);
    setIsDashboardApiLoading(true);

    try {
      const response = await getDashboard({ startDate, endDate }, { signal: controller.signal });
      if (!isMountedRef.current || !isLatestRequest(dashboardApiRequestIdRef, requestId)) return;
      const mapped = mapDashboardApiToViewModel(response);
      dashboardApiCacheRef.current.set(cacheKey, mapped);
      if (dashboardApiCacheRef.current.size > 12) {
        const oldestKey = dashboardApiCacheRef.current.keys().next().value;
        if (oldestKey) dashboardApiCacheRef.current.delete(oldestKey);
      }
      setDashboardApiData(mapped);
      setDashboardApiError(null);
    } catch (error) {
      if (!isMountedRef.current || !isLatestRequest(dashboardApiRequestIdRef, requestId)) return;
      if (error instanceof ApiClientError && error.kind === 'aborted') return;
      setDashboardApiData(null);
      setDashboardApiError(error instanceof Error ? error.message : 'ไม่สามารถโหลด Dashboard API ได้');
    } finally {
      if (isMountedRef.current && isLatestRequest(dashboardApiRequestIdRef, requestId)) {
        setIsDashboardApiLoading(false);
      }
    }
  }, []);

  const retryDashboardApi = useCallback(() => {
    void loadDashboardFromApi(dashboardFilters.startDate, dashboardFilters.endDate, true);
  }, [dashboardFilters.endDate, dashboardFilters.startDate, loadDashboardFromApi]);

  const loadTopicsFromApi = useCallback(async (filters: TopicsQueryParams, retry = false) => {
    topicsApiFiltersRef.current = filters;
    const requestId = beginLatestRequest(topicsApiRequestIdRef, topicsApiAbortRef);
    const cacheKey = JSON.stringify([
      filters.startDate ?? null,
      filters.endDate ?? null,
      filters.categoryId ?? null,
    ]);
    const cached = getCachedValue(topicsApiCacheRef.current, cacheKey, retry);
    if (cached) {
      setTopicsApiData(cached);
      setTopicsApiError(null);
      setIsTopicsApiLoading(false);
      return;
    }

    const controller = new AbortController();
    topicsApiAbortRef.current = controller;
    setTopicsApiData(null);
    setTopicsApiError(null);
    setIsTopicsApiLoading(true);

    try {
      const response = await getTopics(filters, { signal: controller.signal });
      if (!isMountedRef.current || !isLatestRequest(topicsApiRequestIdRef, requestId)) return;
      const mapped = mapTopicsApiToViewModel(response);
      topicsApiCacheRef.current.set(cacheKey, mapped);
      if (topicsApiCacheRef.current.size > 12) {
        const oldestKey = topicsApiCacheRef.current.keys().next().value;
        if (oldestKey) topicsApiCacheRef.current.delete(oldestKey);
      }
      setTopicsApiData(mapped);
      setTopicsApiError(null);
    } catch (error) {
      if (!isMountedRef.current || !isLatestRequest(topicsApiRequestIdRef, requestId)) return;
      if (error instanceof ApiClientError && error.kind === 'aborted') return;
      setTopicsApiData(null);
      setTopicsApiError(error instanceof Error ? error.message : 'ไม่สามารถโหลด Topics API ได้');
    } finally {
      if (isMountedRef.current && isLatestRequest(topicsApiRequestIdRef, requestId)) {
        setIsTopicsApiLoading(false);
      }
    }
  }, []);

  const retryTopicsApi = useCallback(() => {
    void loadTopicsFromApi(topicsApiFiltersRef.current, true);
  }, [loadTopicsFromApi]);

  const loadReportsFromApi = useCallback(async (filters: ReportsQueryParams, retry = false) => {
    reportsApiFiltersRef.current = filters;
    const requestId = beginLatestRequest(reportsApiRequestIdRef, reportsApiAbortRef);
    const cacheKey = JSON.stringify([
      filters.reportType ?? null,
      filters.startDate ?? null,
      filters.endDate ?? null,
    ]);
    const cached = getCachedValue(reportsApiCacheRef.current, cacheKey, retry);
    if (cached) {
      setReportsApiData(cached);
      setReportsApiError(null);
      setIsReportsApiLoading(false);
      return;
    }

    const controller = new AbortController();
    reportsApiAbortRef.current = controller;
    setReportsApiData(null);
    setReportsApiError(null);
    setIsReportsApiLoading(true);

    try {
      const response = await getReports(filters, { signal: controller.signal });
      if (!isMountedRef.current || !isLatestRequest(reportsApiRequestIdRef, requestId)) return;
      const mapped = mapReportsApiToViewModel(response);
      if (filters.reportType && mapped.preview.reportType !== filters.reportType) {
        throw new Error('Reports API returned a different report type than requested.');
      }
      if ((filters.startDate && mapped.preview.dateRange.startDate !== filters.startDate) ||
          (filters.endDate && mapped.preview.dateRange.endDate !== filters.endDate)) {
        throw new Error('Reports API returned a different date range than requested.');
      }
      reportsApiCacheRef.current.set(cacheKey, mapped);
      if (reportsApiCacheRef.current.size > 12) {
        const oldestKey = reportsApiCacheRef.current.keys().next().value;
        if (oldestKey) reportsApiCacheRef.current.delete(oldestKey);
      }
      setReportsApiData(mapped);
      setReportsApiError(null);
    } catch (error) {
      if (!isMountedRef.current || !isLatestRequest(reportsApiRequestIdRef, requestId)) return;
      if (error instanceof ApiClientError && error.kind === 'aborted') return;
      setReportsApiData(null);
      setReportsApiError(error instanceof Error ? error.message : 'ไม่สามารถโหลด Reports API ได้');
    } finally {
      if (isMountedRef.current && isLatestRequest(reportsApiRequestIdRef, requestId)) {
        setIsReportsApiLoading(false);
      }
    }
  }, []);

  const retryReportsApi = useCallback(() => {
    void loadReportsFromApi(reportsApiFiltersRef.current, true);
  }, [loadReportsFromApi]);

  const handleReportsPreviewQueryChange = useCallback((filters: ReportsQueryParams) => {
    void loadReportsFromApi(filters);
  }, [loadReportsFromApi]);

  const loadNextPostsPage = useCallback(() => {
    const cursor = nextPostsCursorRef.current;
    if (!cursor) return;
    const nextIndex = postsCursorIndexRef.current + 1;
    postsCursorStackRef.current[nextIndex] = cursor;
    postsCursorIndexRef.current = nextIndex;
    setPostsPageNumber(nextIndex + 1);
    void loadPostsFromFirestore(settings.enableMemoryCache, cursor);
  }, [loadPostsFromFirestore, settings.enableMemoryCache]);

  const loadPreviousPostsPage = useCallback(() => {
    const previousIndex = postsCursorIndexRef.current - 1;
    if (previousIndex < 0) return;
    const cursor = postsCursorStackRef.current[previousIndex] ?? null;
    postsCursorIndexRef.current = previousIndex;
    setPostsPageNumber(previousIndex + 1);
    void loadPostsFromFirestore(settings.enableMemoryCache, cursor);
  }, [loadPostsFromFirestore, settings.enableMemoryCache]);

  const handleApiPostsFiltersChange = useCallback((filters: PostsQueryParams) => {
    apiPostsFiltersRef.current = filters;
    apiPostsCursorStackRef.current = [null];
    apiPostsCursorIndexRef.current = 0;
    apiNextPostsCursorRef.current = null;
    setApiPostsPageNumber(1);
    setHasMoreApiPosts(false);
    void loadPostsFromApi(filters, null);
  }, [loadPostsFromApi]);

  const loadNextApiPostsPage = useCallback(() => {
    const cursor = apiNextPostsCursorRef.current;
    if (!cursor || isApiPostsLoading) return;
    const nextIndex = apiPostsCursorIndexRef.current + 1;
    apiPostsCursorStackRef.current[nextIndex] = cursor;
    apiPostsCursorIndexRef.current = nextIndex;
    setApiPostsPageNumber(nextIndex + 1);
    void loadPostsFromApi(apiPostsFiltersRef.current, cursor);
  }, [isApiPostsLoading, loadPostsFromApi]);

  const loadPreviousApiPostsPage = useCallback(() => {
    const previousIndex = apiPostsCursorIndexRef.current - 1;
    if (previousIndex < 0 || isApiPostsLoading) return;
    const cursor = apiPostsCursorStackRef.current[previousIndex] ?? null;
    apiPostsCursorIndexRef.current = previousIndex;
    setApiPostsPageNumber(previousIndex + 1);
    void loadPostsFromApi(apiPostsFiltersRef.current, cursor);
  }, [isApiPostsLoading, loadPostsFromApi]);

  const retryApiPosts = useCallback(() => {
    const cursor = apiPostsCursorStackRef.current[apiPostsCursorIndexRef.current] ?? null;
    void loadPostsFromApi(apiPostsFiltersRef.current, cursor);
  }, [loadPostsFromApi]);

  const loadSupportingFirestoreData = useCallback(async (useCache: boolean) => {
    const requestId = ++supportingRequestIdRef.current;
    setIsStatsLoading(true);
    setIsAnalysisLoading(true);
    const statsRange = defaultStatsRange();
    const results = await Promise.allSettled([
      fetchFacebookPages(useCache),
      fetchDailyStatsRange(statsRange.startDate, statsRange.endDate, useCache),
      fetchMonthlyStatsRange(statsRange.startMonth, statsRange.endMonth, useCache),
    ]);

    if (!isMountedRef.current || requestId !== supportingRequestIdRef.current) {
      return;
    }

    const [pagesResult, dailyResult, monthlyResult] = results;
    const failedStats = [dailyResult, monthlyResult]
      .filter((result) => result.status === 'rejected')
      .map((result) => result.status === 'rejected' ? String(result.reason?.message ?? result.reason) : '');
    setStatsError(failedStats.length ? failedStats.join(' · ') : null);
    setIsStatsLoading(false);

    if (pagesResult.status === 'fulfilled') {
      const mappedPages: FacebookPage[] = pagesResult.value
        .filter((page) => page.pageId === TRACKED_FACEBOOK_PAGE_ID)
        .map((page) => ({
          id: page.pageId,
          pageId: page.pageId,
          pageName: page.pageName,
          pageUrl: page.pageUrl,
          isActive: page.isActive,
          accessTokenConfiguredOnBackend: false,
          lastSyncAt: page.lastSyncAt,
          createdAt: page.createdAt,
          status: page.isActive ? 'awaiting_api' : 'paused',
          categoryLabel: 'เพจในระบบ Firestore',
          followersCount: 0,
        }));
      setPages(mappedPages);
    } else {
      setPages([]);
      console.warn(
        'Firestore Pages load failed.',
        pagesResult.reason
      );
    }

    if (dailyResult.status === 'fulfilled') {
      setLiveDailyStats(dailyResult.value);
    } else {
      setLiveDailyStats([]);
      console.warn('Firestore daily stats load failed.', dailyResult.reason);
    }

    if (monthlyResult.status === 'fulfilled') {
      setLiveMonthlyStats(monthlyResult.value);
    } else {
      setLiveMonthlyStats([]);
      console.warn('Firestore monthly stats load failed.', monthlyResult.reason);
    }

  }, []);

  const retryPostAnalyses = useCallback(async () => {
    setIsAnalysisLoading(true);
    setAnalysisError(null);
    try {
      const postIds = firestorePostsRef.current?.map((post) => post.postId) ?? [];
      const analyses = await fetchPostAnalyses(postIds, false);
      if (!isMountedRef.current) return;
      postAnalysesRef.current = analyses;
      if (firestorePostsRef.current !== null) {
        setLegacyPosts(mapFirestorePosts(firestorePostsRef.current, analyses, categoryNamesRef.current));
      }
    } catch (error) {
      if (isMountedRef.current) setAnalysisError(error instanceof Error ? error.message : 'โหลดผลวิเคราะห์ไม่สำเร็จ');
    } finally {
      if (isMountedRef.current) setIsAnalysisLoading(false);
    }
  }, []);

  const retryDashboardStats = useCallback(async () => {
    setIsStatsLoading(true);
    setStatsError(null);
    const statsRange = defaultStatsRange();
    const [dailyResult, monthlyResult] = await Promise.allSettled([
      fetchDailyStatsRange(statsRange.startDate, statsRange.endDate, false),
      fetchMonthlyStatsRange(statsRange.startMonth, statsRange.endMonth, false),
    ]);
    if (!isMountedRef.current) return;
    setLiveDailyStats(dailyResult.status === 'fulfilled' ? dailyResult.value : []);
    setLiveMonthlyStats(monthlyResult.status === 'fulfilled' ? monthlyResult.value : []);
    const errors = [dailyResult, monthlyResult]
      .filter((result) => result.status === 'rejected')
      .map((result) => result.status === 'rejected' ? String(result.reason?.message ?? result.reason) : '');
    setStatsError(errors.length ? errors.join(' · ') : null);
    setIsStatsLoading(false);
  }, []);

  const loadFromFirestore = useCallback(
    async (useCache: boolean) => {
      const [postsResult] = await Promise.all([
        loadPostsFromFirestore(useCache),
        loadSupportingFirestoreData(useCache),
      ]);
      return postsResult;
    },
    [loadPostsFromFirestore, loadSupportingFirestoreData]
  );

  useEffect(() => {
    if (!firebaseConfigured) {
      setIsUsingLiveFirestore(false);
      setIsPostsLoading(false);
      setPostsError('ยังไม่ได้ตั้งค่า Firebase จึงไม่สามารถโหลด Posts จาก Firestore ได้');
      setStatsError('ยังไม่ได้ตั้งค่า Firebase จึงไม่สามารถโหลดสถิติจาก Firestore ได้');
      setIsStatsLoading(false);
      setAnalysisError('ยังไม่ได้ตั้งค่า Firebase จึงไม่สามารถโหลดผลวิเคราะห์จาก Firestore ได้');
      setIsAnalysisLoading(false);
      setHasMorePosts(false);
      setPostsPageNumber(1);
      postsCursorStackRef.current = [null];
      postsCursorIndexRef.current = 0;
      nextPostsCursorRef.current = null;
      firestorePostsRef.current = null;
      postAnalysesRef.current = new Map();
      setLiveDailyStats([]);
      setLiveMonthlyStats([]);
      setPages([]);
      setLegacyPosts([]);
      return;
    }
    postsCursorStackRef.current = [null];
    postsCursorIndexRef.current = 0;
    nextPostsCursorRef.current = null;
    setPostsPageNumber(1);
    void loadFromFirestore(settings.enableMemoryCache);
  }, [firebaseConfigured, settings.enableMemoryCache, loadFromFirestore]);

  useEffect(() => {
    if (activeMenu === 'posts') void loadCategoriesFromApi();
    if (activeMenu !== 'posts') {
      invalidateLatestRequest(apiPostsRequestIdRef, apiPostsAbortRef);
      invalidateLatestRequest(apiCategoriesRequestIdRef, apiCategoriesAbortRef);
      setIsApiPostsLoading(false);
      setIsApiCategoriesLoading(false);
    }
  }, [activeMenu, loadCategoriesFromApi]);

  useEffect(() => {
    if (activeMenu !== 'dashboard') return;
    void loadDashboardFromApi(dashboardFilters.startDate, dashboardFilters.endDate);
    return () => {
      dashboardApiRequestIdRef.current += 1;
      dashboardApiAbortRef.current?.abort();
    };
  }, [activeMenu, dashboardFilters.startDate, dashboardFilters.endDate, loadDashboardFromApi]);

  useEffect(() => {
    if (activeMenu !== 'topics') return;
    void loadTopicsFromApi(topicsApiFiltersRef.current);
    return () => {
      topicsApiRequestIdRef.current += 1;
      topicsApiAbortRef.current?.abort();
    };
  }, [activeMenu, loadTopicsFromApi]);

  useEffect(() => {
    if (activeMenu === 'reports') return;
    reportsApiRequestIdRef.current += 1;
    reportsApiAbortRef.current?.abort();
  }, [activeMenu]);

  const uniquePostCount = useMemo(
    () => deduplicatePostsByPostId(legacyPosts).uniquePosts.length,
    [legacyPosts]
  );

  const dailyStats = useMemo(
    () => liveDailyStats,
    [liveDailyStats]
  );

  const monthlyStats = useMemo(
    () => liveMonthlyStats,
    [liveMonthlyStats]
  );

  const latestSyncAt = useMemo(() => {
    const timestamps = pages
      .map((p) => p.lastSyncAt)
      .filter((t): t is string => Boolean(t))
      .sort((a, b) => b.localeCompare(a));
    return timestamps[0] ?? null;
  }, [pages]);

  const handleOpenPostsWithFilter = (postType: PostType | 'all' = 'all') => {
    setPostsInitialTypeFilter(postType);
    apiPostsFiltersRef.current = postType === 'all' ? {} : { postType };
    apiPostsCursorStackRef.current = [null];
    apiPostsCursorIndexRef.current = 0;
    apiNextPostsCursorRef.current = null;
    setApiPostsPageNumber(1);
    setActiveMenu('posts');
  };

  const retryCurrentPosts = () => {
    const cursor = postsCursorStackRef.current[postsCursorIndexRef.current] ?? null;
    void loadPostsFromFirestore(false, cursor);
  };

  const handleSaveSettings = (next: SystemSettings) => {
    setSettings(next);
    if (!next.enableMemoryCache) {
      clearFirestoreMemoryCache();
      clearStatsMemoryCache();
    }
  };

  return (
    <div
      className="min-h-screen flex bg-[#F8FAFC] text-slate-900"
      data-source-mode={isUsingLiveFirestore ? 'firebase_firestore' : 'unavailable'}
    >
      <Sidebar
        activeMenu={activeMenu}
        onSelectMenu={(menu) => {
          if (menu === 'posts') {
            setPostsInitialTypeFilter('all');
          }
          setActiveMenu(menu);
        }}
        mobileOpen={mobileMenuOpen}
        onCloseMobile={() => setMobileMenuOpen(false)}
        totalPostsCount={activeMenu === 'posts' ? apiPosts.length : uniquePostCount}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <Topbar
          activeMenu={activeMenu}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigate={setActiveMenu}
          isUsingLiveFirestore={isUsingLiveFirestore}
          isPostsLoading={isPostsLoading}
          postsError={postsError}
        />

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1380px] w-full mx-auto">
          {activeMenu === 'dashboard' && (
            <div
              data-dashboard-api-state={isDashboardApiLoading ? 'loading' : dashboardApiError ? 'error' : dashboardApiData ? 'ready' : 'idle'}
              data-dashboard-api-start-date={dashboardApiData?.dateRange.startDate ?? ''}
            >
            <div className="sr-only" aria-live="polite" aria-atomic="true">
              {isDashboardApiLoading && 'กำลังเตรียมข้อมูล Dashboard API'}
              {dashboardApiError && `โหลด Dashboard API ไม่สำเร็จ: ${dashboardApiError}`}
            </div>
            {dashboardApiError && (
              <button
                type="button"
                onClick={retryDashboardApi}
                className="sr-only focus:not-sr-only focus:fixed focus:bottom-4 focus:right-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-blue-700 focus:shadow-lg"
              >
                ลองโหลด Dashboard API อีกครั้ง
              </button>
            )}
            <DashboardView
              posts={legacyPosts}
              dailyStats={dailyStats}
              monthlyStats={monthlyStats}
              categories={categories}
              filters={dashboardFilters}
              onChangeFilters={setDashboardFilters}
              onResetFilters={() => setDashboardFilters(DEFAULT_DASHBOARD_FILTERS)}
              onOpenPostsWithFilter={handleOpenPostsWithFilter}
              isStatsLoading={isStatsLoading}
              statsError={statsError}
              onRetryStats={retryDashboardStats}
              statsStartDate={DEFAULT_DASHBOARD_FILTERS.startDate}
              statsEndDate={DEFAULT_DASHBOARD_FILTERS.endDate}
            />
            </div>
          )}

          {activeMenu === 'posts' && (
            <PostsView
              key={`posts-${postsInitialTypeFilter}`}
              posts={apiPosts}
              pages={pages}
              categories={apiCategories}
              isCategoriesLoading={isApiCategoriesLoading}
              categoriesError={apiCategoriesError}
              onRetryCategories={() => void loadCategoriesFromApi(true)}
              isPostsLoading={isApiPostsLoading}
              postsError={apiPostsError}
              isUsingLiveApi={isUsingLiveApi}
              pageNumber={apiPostsPageNumber}
              hasMorePosts={hasMoreApiPosts}
              canGoPrevious={apiPostsPageNumber > 1}
              onFiltersChange={handleApiPostsFiltersChange}
              onNextPage={loadNextApiPostsPage}
              onPreviousPage={loadPreviousApiPostsPage}
              onRetryPosts={retryApiPosts}
              initialPostTypeFilter={postsInitialTypeFilter}
            />
          )}

          {activeMenu === 'topics' && (
            <div
              data-topics-api-state={isTopicsApiLoading ? 'loading' : topicsApiError ? 'error' : topicsApiData ? 'ready' : 'idle'}
            >
              <div className="sr-only" aria-live="polite" aria-atomic="true">
                {isTopicsApiLoading && 'กำลังเตรียมข้อมูล Topics API'}
                {topicsApiError && `โหลด Topics API ไม่สำเร็จ: ${topicsApiError}`}
              </div>
              {topicsApiError && (
                <button
                  type="button"
                  onClick={retryTopicsApi}
                  className="sr-only focus:not-sr-only focus:fixed focus:bottom-4 focus:right-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-blue-700 focus:shadow-lg"
                >
                  ลองโหลด Topics API อีกครั้ง
                </button>
              )}
              <TopicsView
                posts={legacyPosts}
                pages={pages}
                categories={categories}
                isAnalysisLoading={isAnalysisLoading}
                analysisError={analysisError}
                onRetryAnalyses={retryPostAnalyses}
                isPostsLoading={isPostsLoading}
                postsError={postsError}
                onRetryPosts={retryCurrentPosts}
              />
            </div>
          )}

          {activeMenu === 'reports' && (
            <div
              data-reports-api-state={isReportsApiLoading ? 'loading' : reportsApiError ? 'error' : reportsApiData ? 'ready' : 'idle'}
            >
              <div className="sr-only" aria-live="polite" aria-atomic="true">
                {isReportsApiLoading && 'กำลังเตรียมข้อมูล Reports API'}
                {reportsApiError && `โหลด Reports API ไม่สำเร็จ: ${reportsApiError}`}
              </div>
              {reportsApiError && (
                <button
                  type="button"
                  onClick={retryReportsApi}
                  className="sr-only focus:not-sr-only focus:fixed focus:bottom-4 focus:right-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-blue-700 focus:shadow-lg"
                >
                  ลองโหลด Reports API อีกครั้ง
                </button>
              )}
              <ReportsView
                posts={legacyPosts}
                pages={pages}
                reportsHistory={reportsHistory}
                dailyStats={dailyStats}
                monthlyStats={monthlyStats}
                statsError={statsError}
                isStatsLoading={isStatsLoading}
                onRetryStats={retryDashboardStats}
                statsStartDate={DEFAULT_DASHBOARD_FILTERS.startDate}
                statsEndDate={DEFAULT_DASHBOARD_FILTERS.endDate}
                onPreviewQueryChange={handleReportsPreviewQueryChange}
              />
            </div>
          )}

          {activeMenu === 'settings' && (
            <SettingsView
              settings={settings}
              onSaveSettings={handleSaveSettings}
              displayedPostsCount={uniquePostCount}
              lastSyncAt={latestSyncAt}
              isUsingLiveFirestore={isUsingLiveFirestore}
            />
          )}
        </main>
      </div>
    </div>
  );
}
