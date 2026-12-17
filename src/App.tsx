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
  const [posts, setPosts] = useState<Post[]>([]);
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
      setPosts(mapFirestorePosts(postsPage.items, postAnalysesRef.current, categoryNamesRef.current));
      setIsUsingLiveFirestore(true);
      setPostsError(null);
      setIsAnalysisLoading(true);
      setAnalysisError(null);
      void fetchPostAnalyses(postsPage.items.map((post) => post.postId), useCache)
        .then((analyses) => {
          if (!isMountedRef.current || requestId !== postsRequestIdRef.current) return;
          postAnalysesRef.current = analyses;
          setPosts(mapFirestorePosts(postsPage.items, analyses, categoryNamesRef.current));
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
        setPosts([]);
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
        setPosts(mapFirestorePosts(firestorePostsRef.current, analyses, categoryNamesRef.current));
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
      setPosts([]);
      return;
    }
    postsCursorStackRef.current = [null];
    postsCursorIndexRef.current = 0;
    nextPostsCursorRef.current = null;
    setPostsPageNumber(1);
    void loadFromFirestore(settings.enableMemoryCache);
  }, [firebaseConfigured, settings.enableMemoryCache, loadFromFirestore]);

  const uniquePostCount = useMemo(
    () => deduplicatePostsByPostId(posts).uniquePosts.length,
    [posts]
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
        totalPostsCount={uniquePostCount}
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
            <DashboardView
              posts={posts}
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
          )}

          {activeMenu === 'posts' && (
            <PostsView
              key={`posts-${postsInitialTypeFilter}-${isUsingLiveFirestore}`}
              posts={posts}
              pages={pages}
              categories={categories}
              isPostsLoading={isPostsLoading}
              postsError={postsError}
              isUsingLiveFirestore={isUsingLiveFirestore}
              pageNumber={postsPageNumber}
              hasMorePosts={hasMorePosts}
              canGoPrevious={postsPageNumber > 1}
              onNextPage={loadNextPostsPage}
              onPreviousPage={loadPreviousPostsPage}
              onRetryPosts={retryCurrentPosts}
              initialPostTypeFilter={postsInitialTypeFilter}
            />
          )}

          {activeMenu === 'topics' && (
            <TopicsView
              posts={posts}
              pages={pages}
              categories={categories}
              isAnalysisLoading={isAnalysisLoading}
              analysisError={analysisError}
              onRetryAnalyses={retryPostAnalyses}
              isPostsLoading={isPostsLoading}
              postsError={postsError}
              onRetryPosts={retryCurrentPosts}
            />
          )}

          {activeMenu === 'reports' && (
            <ReportsView
              posts={posts}
              pages={pages}
              reportsHistory={reportsHistory}
              dailyStats={dailyStats}
              monthlyStats={monthlyStats}
              statsError={statsError}
              isStatsLoading={isStatsLoading}
              onRetryStats={retryDashboardStats}
              statsStartDate={DEFAULT_DASHBOARD_FILTERS.startDate}
              statsEndDate={DEFAULT_DASHBOARD_FILTERS.endDate}
            />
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
