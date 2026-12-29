import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import type { BackendApiStatus } from './components/Topbar';
import DashboardView from './components/DashboardView';
import PostsView from './components/PostsView';
import TopicsView from './components/TopicsView';
import ReportsView from './components/ReportsView';
import SettingsView from './components/SettingsView';
import {
  DashboardFilterState,
  MenuSection,
  Post,
  PostType,
} from './types/analytics';
import { ApiClientError, getCategories, getDashboard, getPosts, getTopics, getReports, getSavedReports, getSavedReportDetail } from './services/apiClient';
import { beginLatestRequest, getCachedValue, invalidateLatestRequest, isLatestRequest } from './services/requestControl';
import type { PostsQueryParams, ReportsQueryParams, SavedReportsQueryParams, TopicsQueryParams } from './types/api';
import { mapCategoryApiToPostsOption, mapPostApiToPost } from './services/postsApiMapper';
import type { PostsCategoryOption } from './types/analytics';
import { mapDashboardApiToViewModel } from './services/dashboardApiMapper';
import type { DashboardApiViewModel } from './services/dashboardApiMapper';
import { mapTopicsApiToViewModel } from './services/topicsApiMapper';
import type { TopicsApiViewModel } from './services/topicsApiMapper';
import { mapReportsApiToViewModel, mapSavedReportsApiToViewModel, mapSavedReportDetailApiToViewModel } from './services/reportsApiMapper';
import type { ReportsApiViewModel, SavedReportsApiViewModel, SavedReportDetailApiViewModel } from './services/reportsApiMapper';

function todayDate(): string {
  const now = new Date();
  const local = new Date(now.getTime() - now.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 10);
}

const DEFAULT_DASHBOARD_FILTERS: DashboardFilterState = {
  startDate: `${Number(todayDate().slice(0, 4)) - 1}${todayDate().slice(4)}`,
  endDate: todayDate(),
  pageId: 'all',
  postType: 'all',
  granularity: 'monthly',
};

export default function App() {
  const [activeMenu, setActiveMenu] = useState<MenuSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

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
  const [savedReportsApiData, setSavedReportsApiData] = useState<SavedReportsApiViewModel | null>(null);
  const [isSavedReportsLoading, setIsSavedReportsLoading] = useState(false);
  const [savedReportsError, setSavedReportsError] = useState<string | null>(null);
  const [savedReportDetail, setSavedReportDetail] = useState<SavedReportDetailApiViewModel | null>(null);
  const [isSavedReportDetailLoading, setIsSavedReportDetailLoading] = useState(false);
  const [savedReportDetailError, setSavedReportDetailError] = useState<string | null>(null);
  const [savedReportDetailId, setSavedReportDetailId] = useState<string | null>(null);

  const isMountedRef = useRef(false);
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
  const savedReportsRequestIdRef = useRef(0);
  const savedReportsAbortRef = useRef<AbortController | null>(null);
  const savedReportsFiltersRef = useRef<SavedReportsQueryParams>({ page: 1, limit: 10 });
  const savedReportsCacheRef = useRef(new Map<string, SavedReportsApiViewModel>());
  const savedReportDetailRequestIdRef = useRef(0);
  const savedReportDetailAbortRef = useRef<AbortController | null>(null);
  const savedReportDetailCacheRef = useRef(new Map<string, SavedReportDetailApiViewModel>());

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
      savedReportsRequestIdRef.current += 1;
      savedReportsAbortRef.current?.abort();
      savedReportDetailRequestIdRef.current += 1;
      savedReportDetailAbortRef.current?.abort();
    };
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
    const normalizedFilters: TopicsQueryParams = {
      ...filters,
      page: filters.page ?? 1,
      limit: filters.limit ?? 10,
    };
    topicsApiFiltersRef.current = normalizedFilters;
    const requestId = beginLatestRequest(topicsApiRequestIdRef, topicsApiAbortRef);
    const cacheKey = JSON.stringify([
      normalizedFilters.startDate ?? null,
      normalizedFilters.endDate ?? null,
      normalizedFilters.categoryId ?? null,
      normalizedFilters.page,
      normalizedFilters.limit,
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
      const response = await getTopics(normalizedFilters, { signal: controller.signal });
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

  const handleTopicsPageChange = useCallback((page: number) => {
    if (!Number.isSafeInteger(page) || page < 1) return;
    void loadTopicsFromApi({ ...topicsApiFiltersRef.current, page });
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

  const loadSavedReportsFromApi = useCallback(async (filters: SavedReportsQueryParams, retry = false) => {
    const normalizedFilters: SavedReportsQueryParams = {
      ...filters,
      page: filters.page ?? 1,
      limit: filters.limit ?? 10,
    };
    savedReportsFiltersRef.current = normalizedFilters;
    const requestId = beginLatestRequest(savedReportsRequestIdRef, savedReportsAbortRef);
    const cacheKey = JSON.stringify([
      normalizedFilters.reportType ?? null,
      normalizedFilters.startDate ?? null,
      normalizedFilters.endDate ?? null,
      normalizedFilters.status ?? null,
      normalizedFilters.page,
      normalizedFilters.limit,
    ]);
    const cached = getCachedValue(savedReportsCacheRef.current, cacheKey, retry);
    if (cached) {
      setSavedReportsApiData(cached);
      setSavedReportsError(null);
      setIsSavedReportsLoading(false);
      return;
    }

    const controller = new AbortController();
    savedReportsAbortRef.current = controller;
    setSavedReportsApiData(null);
    setSavedReportsError(null);
    setIsSavedReportsLoading(true);

    try {
      const response = await getSavedReports(normalizedFilters, { signal: controller.signal });
      if (!isMountedRef.current || !isLatestRequest(savedReportsRequestIdRef, requestId)) return;
      const mapped = mapSavedReportsApiToViewModel(response);
      if (mapped.pagination.page !== normalizedFilters.page || mapped.pagination.limit !== normalizedFilters.limit) {
        throw new Error('Saved reports API returned pagination that does not match the request.');
      }
      if ((normalizedFilters.reportType ?? null) !== mapped.meta.filters.reportType ||
          (normalizedFilters.startDate ?? null) !== mapped.meta.filters.startDate ||
          (normalizedFilters.endDate ?? null) !== mapped.meta.filters.endDate ||
          (normalizedFilters.status ?? null) !== mapped.meta.filters.status) {
        throw new Error('Saved reports API returned filters that do not match the request.');
      }
      savedReportsCacheRef.current.set(cacheKey, mapped);
      if (savedReportsCacheRef.current.size > 12) {
        const oldestKey = savedReportsCacheRef.current.keys().next().value;
        if (oldestKey) savedReportsCacheRef.current.delete(oldestKey);
      }
      setSavedReportsApiData(mapped);
      setSavedReportsError(null);
    } catch (error) {
      if (!isMountedRef.current || !isLatestRequest(savedReportsRequestIdRef, requestId)) return;
      if (error instanceof ApiClientError && error.kind === 'aborted') return;
      setSavedReportsApiData(null);
      setSavedReportsError(error instanceof Error ? error.message : 'ไม่สามารถโหลดรายการรายงานจาก Backend API ได้');
    } finally {
      if (isMountedRef.current && isLatestRequest(savedReportsRequestIdRef, requestId)) {
        setIsSavedReportsLoading(false);
      }
    }
  }, []);

  const retrySavedReportsApi = useCallback(() => {
    void loadSavedReportsFromApi(savedReportsFiltersRef.current, true);
  }, [loadSavedReportsFromApi]);

  const handleSavedReportsFiltersChange = useCallback((filters: SavedReportsQueryParams) => {
    void loadSavedReportsFromApi(filters);
  }, [loadSavedReportsFromApi]);

  const loadSavedReportDetailFromApi = useCallback(async (id: string, retry = false) => {
    savedReportDetailRequestIdRef.current += 1;
    savedReportDetailAbortRef.current?.abort();
    const requestId = savedReportDetailRequestIdRef.current;
    const cached = retry ? undefined : savedReportDetailCacheRef.current.get(id);
    if (cached) {
      setSavedReportDetail(cached);
      setSavedReportDetailError(null);
      setIsSavedReportDetailLoading(false);
      return;
    }

    const controller = new AbortController();
    savedReportDetailAbortRef.current = controller;
    setSavedReportDetailId(id);
    setSavedReportDetail(null);
    setSavedReportDetailError(null);
    setIsSavedReportDetailLoading(true);

    try {
      const response = await getSavedReportDetail(id, { signal: controller.signal });
      if (!isMountedRef.current || requestId !== savedReportDetailRequestIdRef.current) return;
      const mapped = mapSavedReportDetailApiToViewModel(response);
      if (mapped.id !== id) throw new Error('Saved report detail API returned a different report id.');
      savedReportDetailCacheRef.current.set(id, mapped);
      setSavedReportDetail(mapped);
      setSavedReportDetailError(null);
    } catch (error) {
      if (!isMountedRef.current || requestId !== savedReportDetailRequestIdRef.current) return;
      if (error instanceof ApiClientError && error.kind === 'aborted') return;
      setSavedReportDetail(null);
      setSavedReportDetailError(error instanceof Error ? error.message : 'ไม่สามารถโหลดรายละเอียดรายงานจาก Backend API ได้');
    } finally {
      if (isMountedRef.current && requestId === savedReportDetailRequestIdRef.current) {
        setIsSavedReportDetailLoading(false);
      }
    }
  }, []);

  const handleViewSavedReport = useCallback((id: string) => {
    void loadSavedReportDetailFromApi(id);
  }, [loadSavedReportDetailFromApi]);

  const retrySavedReportDetail = useCallback(() => {
    if (savedReportDetailId) void loadSavedReportDetailFromApi(savedReportDetailId, true);
  }, [loadSavedReportDetailFromApi, savedReportDetailId]);

  const closeSavedReportDetail = useCallback(() => {
    savedReportDetailRequestIdRef.current += 1;
    savedReportDetailAbortRef.current?.abort();
    setSavedReportDetailId(null);
    setSavedReportDetail(null);
    setSavedReportDetailError(null);
    setIsSavedReportDetailLoading(false);
  }, []);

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
    savedReportsRequestIdRef.current += 1;
    savedReportsAbortRef.current?.abort();
    savedReportDetailRequestIdRef.current += 1;
    savedReportDetailAbortRef.current?.abort();
    setIsSavedReportsLoading(false);
    setIsSavedReportDetailLoading(false);
  }, [activeMenu]);

  const backendApiStatus = useMemo<BackendApiStatus>(() => {
    if (activeMenu === 'dashboard') {
      if (isDashboardApiLoading) return 'loading';
      if (dashboardApiError) return 'error';
      if (dashboardApiData) return 'ready';
      return 'idle';
    }
    if (activeMenu === 'posts') {
      if (isApiPostsLoading) return 'loading';
      if (apiPostsError) return 'error';
      if (isUsingLiveApi) return 'ready';
      return 'idle';
    }
    if (activeMenu === 'topics') {
      if (isTopicsApiLoading) return 'loading';
      if (topicsApiError) return 'error';
      if (topicsApiData) return 'ready';
      return 'idle';
    }
    if (activeMenu === 'reports') {
      if (isReportsApiLoading) return 'loading';
      if (reportsApiError) return 'error';
      if (reportsApiData) return 'ready';
      return 'idle';
    }
    return 'idle';
  }, [
    activeMenu,
    isDashboardApiLoading,
    dashboardApiError,
    dashboardApiData,
    isApiPostsLoading,
    apiPostsError,
    isUsingLiveApi,
    isTopicsApiLoading,
    topicsApiError,
    topicsApiData,
    isReportsApiLoading,
    reportsApiError,
    reportsApiData,
  ]);

  const dataSourceMode =
    dashboardApiData || topicsApiData || reportsApiData || savedReportsApiData || isUsingLiveApi
      ? 'postgresql_api'
      : 'unavailable';

  const totalPostsCount =
    activeMenu === 'posts'
      ? apiPosts.length
      : activeMenu === 'topics'
        ? topicsApiData?.totalPosts ?? 0
        : activeMenu === 'reports'
          ? reportsApiData?.preview.overview.totalPosts ?? 0
          : activeMenu === 'dashboard'
            ? dashboardApiData?.overview.totalPosts ?? 0
            : dashboardApiData?.overview.totalPosts ??
              topicsApiData?.totalPosts ??
              reportsApiData?.preview.overview.totalPosts ??
              0;

  const handleOpenPostsWithFilter = (postType: PostType | 'all' = 'all') => {
    setPostsInitialTypeFilter(postType);
    apiPostsFiltersRef.current = postType === 'all' ? {} : { postType };
    apiPostsCursorStackRef.current = [null];
    apiPostsCursorIndexRef.current = 0;
    apiNextPostsCursorRef.current = null;
    setApiPostsPageNumber(1);
    setActiveMenu('posts');
  };

  return (
    <div
      className="min-h-screen flex bg-[#F8FAFC] text-slate-900"
      data-source-mode={dataSourceMode}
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
        totalPostsCount={totalPostsCount}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <Topbar
          activeMenu={activeMenu}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigate={setActiveMenu}
          backendApiStatus={backendApiStatus}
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
              data={dashboardApiData}
              isLoading={isDashboardApiLoading}
              error={dashboardApiError}
              onRetry={retryDashboardApi}
              filters={dashboardFilters}
              onChangeFilters={setDashboardFilters}
              onResetFilters={() => setDashboardFilters(DEFAULT_DASHBOARD_FILTERS)}
              onOpenPostsWithFilter={handleOpenPostsWithFilter}
              minDate={DEFAULT_DASHBOARD_FILTERS.startDate}
              maxDate={DEFAULT_DASHBOARD_FILTERS.endDate}
            />
            </div>
          )}

          {activeMenu === 'posts' && (
            <PostsView
              key={`posts-${postsInitialTypeFilter}`}
              posts={apiPosts}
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
              <TopicsView
                data={topicsApiData}
                isLoading={isTopicsApiLoading}
                error={topicsApiError}
                onRetry={retryTopicsApi}
                onPageChange={handleTopicsPageChange}
              />
            </div>
          )}

          {activeMenu === 'reports' && (
            <div
              data-reports-api-state={
                isReportsApiLoading || isSavedReportsLoading
                  ? 'loading'
                  : reportsApiError || savedReportsError
                    ? 'error'
                    : reportsApiData || savedReportsApiData
                      ? 'ready'
                      : 'idle'
              }
            >
              <div className="sr-only" aria-live="polite" aria-atomic="true">
                {isReportsApiLoading && 'กำลังเตรียมข้อมูล Reports API'}
                {reportsApiError && `โหลด Reports API ไม่สำเร็จ: ${reportsApiError}`}
                {savedReportsError && `โหลดรายการรายงานไม่สำเร็จ: ${savedReportsError}`}
              </div>
              {(reportsApiError || savedReportsError) && (
                <button
                  type="button"
                  onClick={() => {
                    if (reportsApiError) retryReportsApi();
                    if (savedReportsError) retrySavedReportsApi();
                  }}
                  className="sr-only focus:not-sr-only focus:fixed focus:bottom-4 focus:right-4 focus:z-50 focus:rounded-lg focus:bg-white focus:px-4 focus:py-2 focus:text-sm focus:font-medium focus:text-blue-700 focus:shadow-lg"
                >
                  ลองโหลด Reports API อีกครั้ง
                </button>
              )}
              <ReportsView
                data={reportsApiData}
                isLoading={isReportsApiLoading}
                error={reportsApiError}
                onRetry={retryReportsApi}
                onPreviewQueryChange={handleReportsPreviewQueryChange}
                savedReports={savedReportsApiData}
                isSavedReportsLoading={isSavedReportsLoading}
                savedReportsError={savedReportsError}
                onRetrySavedReports={retrySavedReportsApi}
                onSavedReportsFiltersChange={handleSavedReportsFiltersChange}
                savedReportDetail={savedReportDetail}
                isSavedReportDetailLoading={isSavedReportDetailLoading}
                savedReportDetailError={savedReportDetailError}
                onViewSavedReport={handleViewSavedReport}
                onRetrySavedReportDetail={retrySavedReportDetail}
                onCloseSavedReportDetail={closeSavedReportDetail}
              />
            </div>
          )}

          {activeMenu === 'settings' && <SettingsView />}
        </main>
      </div>
    </div>
  );
}
