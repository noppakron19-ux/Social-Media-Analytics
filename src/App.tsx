import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Sidebar from './components/Sidebar';
import Topbar from './components/Topbar';
import DashboardView from './components/DashboardView';
import PostsView from './components/PostsView';
import TopicsView from './components/TopicsView';
import ReportsView from './components/ReportsView';
import PagesView from './components/PagesView';
import SettingsView from './components/SettingsView';
import {
  INITIAL_CATEGORIES,
  INITIAL_FACEBOOK_PAGES,
  INITIAL_POSTS,
  INITIAL_REPORTS,
  INITIAL_SETTINGS,
  INITIAL_SYNC_LOGS,
  MOCK_TODAY_DATE,
} from './data/mockData';
import {
  AnalysisReport,
  CategoryName,
  DailyStat,
  DashboardFilterState,
  FacebookPage,
  MenuSection,
  MonthlyStat,
  Post,
  PostAnalysis,
  PostType,
  SyncLog,
  SystemSettings,
} from './types/analytics';
import { FirestorePostAnalysisDoc, FirestorePostDoc } from './types/firestore';
import { hasFirebaseConfig, testFirestoreConnection } from './services/firebase';
import {
  clearFirestoreMemoryCache,
  deleteFacebookPageFromFirestore,
  fetchDailyStatsRange,
  fetchFacebookPages,
  fetchMonthlyStatsRange,
  fetchPostAnalyses,
  fetchPostsWithCursor,
  fetchSyncLogs,
  recordSyncLogToFirestore,
  seedAnalyticsDatasetToFirestore,
  upsertFacebookPage,
  upsertPostAnalysisBatch,
  upsertStatsBatch,
} from './services/firestoreService';
import {
  analyzeThaiPostContent,
  CATEGORY_NAME_TO_ID,
  deduplicatePostsByPostId,
  getPendingPostsForAnalysis,
} from './services/postAnalyzer';
import {
  buildDailyStatsCollection,
  buildMonthlyStatsCollection,
  clearStatsMemoryCache,
} from './services/statsAggregationService';

const DEFAULT_DASHBOARD_FILTERS: DashboardFilterState = {
  startDate: '2026-06-01',
  endDate: MOCK_TODAY_DATE,
  pageId: 'all',
  postType: 'all',
  granularity: 'monthly',
};

const CATEGORY_ID_TO_NAME = new Map<string, CategoryName>(
  INITIAL_CATEGORIES.map((c) => [c.categoryId, c.categoryName])
);

function mapFirestorePosts(
  docs: FirestorePostDoc[],
  analysesMap: Map<string, FirestorePostAnalysisDoc>
): Post[] {
  return docs.map((post) => {
    const analysis = analysesMap.get(post.postId);
    const category =
      CATEGORY_ID_TO_NAME.get(analysis?.categoryId ?? post.categoryId) ?? 'อื่น ๆ';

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
      categoryId: analysis?.categoryId ?? post.categoryId,
      category,
      aiSummary:
        analysis?.aiSummary ??
        (post.analyzed ? 'วิเคราะห์เรียบร้อยแล้ว' : 'รอการวิเคราะห์เนื้อหาด้วย AI'),
      keywords: analysis?.keywords ?? [],
      analyzed: post.analyzed,
      analysisStatus: post.analysisStatus,
      updatedAt: post.updatedAt,
    };
  });
}

export default function App() {
  const firebaseConfigured = hasFirebaseConfig();
  const [activeMenu, setActiveMenu] = useState<MenuSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [pages, setPages] = useState<FacebookPage[]>(INITIAL_FACEBOOK_PAGES);
  const [posts, setPosts] = useState<Post[]>(INITIAL_POSTS);
  const [categories] = useState(INITIAL_CATEGORIES);
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>(INITIAL_SYNC_LOGS);
  const [reportsHistory, setReportsHistory] =
    useState<AnalysisReport[]>(INITIAL_REPORTS);
  const [settings, setSettings] = useState<SystemSettings>(INITIAL_SETTINGS);

  const [liveDailyStats, setLiveDailyStats] = useState<DailyStat[] | null>(null);
  const [liveMonthlyStats, setLiveMonthlyStats] = useState<MonthlyStat[] | null>(
    null
  );
  const [isPostsLoading, setIsPostsLoading] = useState(firebaseConfigured);
  const [postsError, setPostsError] = useState<string | null>(null);
  const [isUsingLiveFirestore, setIsUsingLiveFirestore] = useState(false);
  const isMountedRef = useRef(false);
  const postsRequestIdRef = useRef(0);
  const supportingRequestIdRef = useRef(0);
  const firestorePostsRef = useRef<FirestorePostDoc[] | null>(null);
  const postAnalysesRef = useRef<Map<string, FirestorePostAnalysisDoc>>(new Map());

  const [dashboardFilters, setDashboardFilters] = useState<DashboardFilterState>(
    DEFAULT_DASHBOARD_FILTERS
  );
  const [postsInitialTypeFilter, setPostsInitialTypeFilter] = useState<
    PostType | 'all'
  >('all');

  useEffect(() => {
    void testFirestoreConnection();
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      postsRequestIdRef.current += 1;
      supportingRequestIdRef.current += 1;
    };
  }, []);

  const loadPostsFromFirestore = useCallback(async (useCache: boolean) => {
    const requestId = ++postsRequestIdRef.current;
    setIsPostsLoading(true);
    setPostsError(null);

    try {
      const postsPage = await fetchPostsWithCursor(
        { limit: 50, sortOrder: 'desc' },
        { useCache }
      );
      if (!isMountedRef.current || requestId !== postsRequestIdRef.current) {
        return { hasData: false };
      }

      firestorePostsRef.current = postsPage.items;
      setPosts(mapFirestorePosts(postsPage.items, postAnalysesRef.current));
      setIsUsingLiveFirestore(true);
      setPostsError(null);
      return { hasData: postsPage.items.length > 0 };
    } catch (error) {
      if (isMountedRef.current && requestId === postsRequestIdRef.current) {
        firestorePostsRef.current = null;
        setPosts([]);
        setIsUsingLiveFirestore(false);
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

  const loadSupportingFirestoreData = useCallback(async (useCache: boolean) => {
    const requestId = ++supportingRequestIdRef.current;
    const results = await Promise.allSettled([
      fetchFacebookPages(useCache),
      fetchPostAnalyses(useCache),
      fetchDailyStatsRange('2020-01-01', '2030-12-31', useCache),
      fetchMonthlyStatsRange('2020-01', '2030-12', useCache),
      fetchSyncLogs(20),
    ]);

    if (!isMountedRef.current || requestId !== supportingRequestIdRef.current) {
      return;
    }

    const [pagesResult, analysesResult, dailyResult, monthlyResult, logsResult] = results;

    if (pagesResult.status === 'fulfilled') {
      const mappedPages: FacebookPage[] = pagesResult.value.map((page) => ({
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
      setPages(mappedPages.length > 0 ? mappedPages : INITIAL_FACEBOOK_PAGES);
    } else {
      console.warn(
        'Firestore Pages load failed; retaining current Pages.',
        pagesResult.reason
      );
    }

    if (analysesResult.status === 'fulfilled') {
      postAnalysesRef.current = analysesResult.value;
      if (firestorePostsRef.current !== null) {
        setPosts(mapFirestorePosts(firestorePostsRef.current, analysesResult.value));
      }
    } else {
      console.warn(
        'Firestore post analyses load failed; Posts remain available.',
        analysesResult.reason
      );
    }

    if (dailyResult.status === 'fulfilled') {
      setLiveDailyStats(dailyResult.value.length > 0 ? dailyResult.value : null);
    } else {
      setLiveDailyStats(null);
      console.warn('Firestore daily stats load failed.', dailyResult.reason);
    }

    if (monthlyResult.status === 'fulfilled') {
      setLiveMonthlyStats(monthlyResult.value.length > 0 ? monthlyResult.value : null);
    } else {
      setLiveMonthlyStats(null);
      console.warn('Firestore monthly stats load failed.', monthlyResult.reason);
    }

    if (logsResult.status === 'fulfilled') {
      if (logsResult.value.length > 0) setSyncLogs(logsResult.value);
    } else {
      console.warn('Firestore sync logs load failed.', logsResult.reason);
    }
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
      setPostsError(null);
      firestorePostsRef.current = null;
      postAnalysesRef.current = new Map();
      setLiveDailyStats(null);
      setLiveMonthlyStats(null);
      setPages(INITIAL_FACEBOOK_PAGES);
      setPosts(INITIAL_POSTS);
      setSyncLogs(INITIAL_SYNC_LOGS);
      return;
    }
    void loadFromFirestore(settings.enableMemoryCache);
  }, [firebaseConfigured, settings.enableMemoryCache, loadFromFirestore]);

  const canWriteFirestore = firebaseConfigured;

  const uniquePostCount = useMemo(
    () => deduplicatePostsByPostId(posts).uniquePosts.length,
    [posts]
  );

  const postAnalyses = useMemo<PostAnalysis[]>(
    () =>
      posts
        .filter((p) => p.analyzed)
        .map((p) => ({
          postId: p.postId,
          categoryId: p.categoryId,
          aiSummary: p.aiSummary,
          keywords: p.keywords,
          analyzedAt: p.updatedAt,
        })),
    [posts]
  );

  const dailyStats = useMemo(
    () =>
      isUsingLiveFirestore && liveDailyStats
        ? liveDailyStats
        : buildDailyStatsCollection(posts),
    [isUsingLiveFirestore, liveDailyStats, posts]
  );

  const monthlyStats = useMemo(
    () =>
      isUsingLiveFirestore && liveMonthlyStats
        ? liveMonthlyStats
        : buildMonthlyStatsCollection(posts),
    [isUsingLiveFirestore, liveMonthlyStats, posts]
  );

  const latestMockSyncAt = useMemo(() => {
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

  const handleSaveSettings = (next: SystemSettings) => {
    setSettings(next);
    if (!next.enableMemoryCache) {
      clearFirestoreMemoryCache();
      clearStatsMemoryCache();
    }
  };

  const handleUpdatePostAnalysis = (
    postId: string,
    updates: Pick<
      Post,
      | 'category'
      | 'categoryId'
      | 'aiSummary'
      | 'keywords'
      | 'analyzed'
      | 'analysisStatus'
      | 'updatedAt'
    >
  ) => {
    const target = posts.find((p) => p.id === postId);
    const nextPosts = posts.map((p) =>
      p.id === postId ? { ...p, ...updates } : p
    );
    setPosts(nextPosts);
    clearStatsMemoryCache();

    if (canWriteFirestore && isUsingLiveFirestore && target) {
      const nextDaily = buildDailyStatsCollection(nextPosts);
      const nextMonthly = buildMonthlyStatsCollection(nextPosts);
      setLiveDailyStats(nextDaily);
      setLiveMonthlyStats(nextMonthly);

      void upsertPostAnalysisBatch([
        {
          postId: target.postId,
          categoryId: updates.categoryId,
          aiSummary: updates.aiSummary,
          keywords: updates.keywords,
          analyzedAt: updates.updatedAt,
        },
      ]).then(() => upsertStatsBatch(nextDaily, nextMonthly));
    }
  };

  /** Runs AI classification ONLY on unanalyzed posts (analyzed === false) */
  const handleAnalyzePendingPosts = (): number => {
    const pending = getPendingPostsForAnalysis(posts);
    if (pending.length === 0) return 0;

    const pendingIds = new Set(pending.map((p) => p.id));
    const nowIso = new Date().toISOString();
    const analysesToPersist: Array<{
      postId: string;
      categoryId: string;
      aiSummary: string;
      keywords: string[];
      analyzedAt: string;
    }> = [];

    const nextPosts = posts.map((post) => {
      if (!pendingIds.has(post.id)) return post;
      const result = analyzeThaiPostContent(post.message);
      const categoryId = CATEGORY_NAME_TO_ID[result.category] ?? 'cat-10';
      analysesToPersist.push({
        postId: post.postId,
        categoryId,
        aiSummary: result.summary,
        keywords: result.keywords,
        analyzedAt: nowIso,
      });
      return {
        ...post,
        category: result.category,
        categoryId,
        aiSummary: result.summary,
        keywords: result.keywords,
        analyzed: true,
        analysisStatus: 'completed' as const,
        updatedAt: nowIso,
      };
    });

    setPosts(nextPosts);
    clearStatsMemoryCache();

    if (canWriteFirestore && isUsingLiveFirestore && analysesToPersist.length > 0) {
      const nextDaily = buildDailyStatsCollection(nextPosts);
      const nextMonthly = buildMonthlyStatsCollection(nextPosts);
      setLiveDailyStats(nextDaily);
      setLiveMonthlyStats(nextMonthly);

      void upsertPostAnalysisBatch(analysesToPersist).then(() =>
        upsertStatsBatch(nextDaily, nextMonthly)
      );
    }

    return pending.length;
  };

  const handleAddPage = (page: Omit<FacebookPage, 'id'>) => {
    const newPage: FacebookPage = {
      ...page,
      id: isUsingLiveFirestore ? page.pageId : `pg-${Date.now()}`,
    };
    setPages((prev) => [newPage, ...prev]);
    if (canWriteFirestore && isUsingLiveFirestore) {
      void upsertFacebookPage(newPage);
    }
  };

  const handleUpdatePage = (id: string, updates: Partial<FacebookPage>) => {
    let updatedPage: FacebookPage | null = null;
    setPages((prev) =>
      prev.map((p) => {
        if (p.id !== id) return p;
        updatedPage = { ...p, ...updates };
        return updatedPage;
      })
    );
    if (canWriteFirestore && isUsingLiveFirestore && updatedPage) {
      void upsertFacebookPage(updatedPage);
    }
  };

  const handleDeletePage = (id: string) => {
    const target = pages.find((p) => p.id === id);
    setPages((prev) => prev.filter((p) => p.id !== id));
    if (canWriteFirestore && isUsingLiveFirestore && target) {
      void deleteFacebookPageFromFirestore(target.pageId);
    }
  };

  const handleRecordSyncLog = (log: Omit<SyncLog, 'id'>) => {
    setSyncLogs((prev) => [
      {
        ...log,
        id: `sync-${Date.now()}`,
      },
      ...prev,
    ]);
    if (canWriteFirestore && isUsingLiveFirestore) {
      void recordSyncLogToFirestore(log);
    }
  };

  const handleSaveReport = (report: AnalysisReport) => {
    setReportsHistory((prev) => [report, ...prev]);
  };

  const handleSeedFirestore = async () => {
    const dStats = buildDailyStatsCollection(INITIAL_POSTS);
    const mStats = buildMonthlyStatsCollection(INITIAL_POSTS);
    const res = await seedAnalyticsDatasetToFirestore({
      pages: INITIAL_FACEBOOK_PAGES,
      categories: INITIAL_CATEGORIES,
      posts: INITIAL_POSTS,
      dailyStats: dStats,
      monthlyStats: mStats,
      syncLogs: INITIAL_SYNC_LOGS,
    });
    await loadFromFirestore(false);
    return res;
  };

  return (
    <div
      className="min-h-screen flex bg-[#F8FAFC] text-slate-900"
      data-post-analyses-count={postAnalyses.length}
      data-source-mode={isUsingLiveFirestore ? 'firebase_firestore' : 'mock_data'}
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
        totalPagesCount={pages.length}
      />

      <div className="flex-1 flex flex-col min-w-0">
        <Topbar
          activeMenu={activeMenu}
          onOpenMobileMenu={() => setMobileMenuOpen(true)}
          onNavigate={setActiveMenu}
          isUsingLiveFirestore={isUsingLiveFirestore}
        />

        <main className="flex-1 px-4 sm:px-6 lg:px-8 py-6 max-w-[1380px] w-full mx-auto">
          {activeMenu === 'dashboard' && (
            <DashboardView
              posts={posts}
              dailyStats={dailyStats}
              monthlyStats={monthlyStats}
              pages={pages}
              categories={categories}
              filters={dashboardFilters}
              onChangeFilters={setDashboardFilters}
              onResetFilters={() => setDashboardFilters(DEFAULT_DASHBOARD_FILTERS)}
              onOpenPostsWithFilter={handleOpenPostsWithFilter}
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
              isMockPreview={!firebaseConfigured}
              onRetryPosts={() => {
                void loadPostsFromFirestore(false);
              }}
              initialPostTypeFilter={postsInitialTypeFilter}
              onUpdatePostAnalysis={handleUpdatePostAnalysis}
              onAnalyzePendingPosts={handleAnalyzePendingPosts}
            />
          )}

          {activeMenu === 'topics' && (
            <TopicsView
              posts={posts}
              pages={pages}
              categories={categories}
              ollamaModel={settings.ollamaModel}
            />
          )}

          {activeMenu === 'reports' && (
            <ReportsView
              posts={posts}
              pages={pages}
              reportsHistory={reportsHistory}
              onSaveReport={handleSaveReport}
            />
          )}

          {activeMenu === 'pages' && (
            <PagesView
              pages={pages}
              posts={posts}
              syncLogs={syncLogs}
              onAddPage={handleAddPage}
              onUpdatePage={handleUpdatePage}
              onDeletePage={handleDeletePage}
              onRecordSyncLog={handleRecordSyncLog}
            />
          )}

          {activeMenu === 'settings' && (
            <SettingsView
              settings={settings}
              onSaveSettings={handleSaveSettings}
              mockPostsCount={uniquePostCount}
              mockPagesCount={pages.length}
              mockLastSyncAt={latestMockSyncAt}
              isUsingLiveFirestore={isUsingLiveFirestore}
              onSeedFirestore={handleSeedFirestore}
              onRefreshFirestore={() =>
                loadFromFirestore(settings.enableMemoryCache)
              }
            />
          )}
        </main>
      </div>
    </div>
  );
}
