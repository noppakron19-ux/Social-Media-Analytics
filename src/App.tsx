import { useEffect, useMemo, useState } from 'react';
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
  DashboardFilterState,
  FacebookPage,
  MenuSection,
  Post,
  PostAnalysis,
  PostType,
  SyncLog,
  SystemSettings,
} from './types/analytics';
import {
  AuthSessionState,
  subscribeToAuthSession,
  UNAUTHENTICATED_SESSION,
} from './services/authService';
import {
  analyzeThaiPostContent,
  CATEGORY_NAME_TO_ID,
  deduplicatePostsByPostId,
  getPendingPostsForAnalysis,
} from './services/postAnalyzer';
import {
  buildDailyStatsCollection,
  buildMonthlyStatsCollection,
} from './services/statsAggregationService';

const DEFAULT_DASHBOARD_FILTERS: DashboardFilterState = {
  startDate: '2026-06-01',
  endDate: MOCK_TODAY_DATE,
  pageId: 'all',
  postType: 'all',
  granularity: 'monthly',
};

export default function App() {
  const [activeMenu, setActiveMenu] = useState<MenuSection>('dashboard');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  const [pages, setPages] = useState<FacebookPage[]>(INITIAL_FACEBOOK_PAGES);
  const [posts, setPosts] = useState<Post[]>(INITIAL_POSTS);
  const [categories] = useState(INITIAL_CATEGORIES);
  const [syncLogs, setSyncLogs] = useState<SyncLog[]>(INITIAL_SYNC_LOGS);
  const [reportsHistory, setReportsHistory] =
    useState<AnalysisReport[]>(INITIAL_REPORTS);
  const [settings, setSettings] = useState<SystemSettings>(INITIAL_SETTINGS);
  const [authSession, setAuthSession] = useState<AuthSessionState>(
    UNAUTHENTICATED_SESSION
  );

  const [dashboardFilters, setDashboardFilters] = useState<DashboardFilterState>(
    DEFAULT_DASHBOARD_FILTERS
  );
  const [postsInitialTypeFilter, setPostsInitialTypeFilter] = useState<
    PostType | 'all'
  >('all');

  useEffect(() => {
    const unsubscribe = subscribeToAuthSession((session) => {
      setAuthSession(session);
    });
    return unsubscribe;
  }, []);

  const uniquePostCount = useMemo(
    () => deduplicatePostsByPostId(posts).uniquePosts.length,
    [posts]
  );

  // Derived `post_analysis` records mirroring the 7th Firestore collection contract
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

  // Pre-aggregated summary collections (daily_stats & monthly_stats) for read-optimized Dashboard
  const dailyStats = useMemo(() => buildDailyStatsCollection(posts), [posts]);
  const monthlyStats = useMemo(
    () => buildMonthlyStatsCollection(posts),
    [posts]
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
    setPosts((prev) =>
      prev.map((p) => (p.id === postId ? { ...p, ...updates } : p))
    );
  };

  /** Runs AI classification ONLY on unanalyzed posts (analyzed === false) */
  const handleAnalyzePendingPosts = (): number => {
    const pending = getPendingPostsForAnalysis(posts);
    if (pending.length === 0) return 0;

    const pendingIds = new Set(pending.map((p) => p.id));
    const nowIso = new Date().toISOString();

    setPosts((prev) =>
      prev.map((post) => {
        if (!pendingIds.has(post.id)) return post;
        const result = analyzeThaiPostContent(post.message);
        return {
          ...post,
          category: result.category,
          categoryId: CATEGORY_NAME_TO_ID[result.category] ?? 'cat-10',
          aiSummary: result.summary,
          keywords: result.keywords,
          analyzed: true,
          analysisStatus: 'completed',
          updatedAt: nowIso,
        };
      })
    );

    return pending.length;
  };

  const handleAddPage = (page: Omit<FacebookPage, 'id'>) => {
    setPages((prev) => [
      {
        ...page,
        id: `pg-${Date.now()}`,
      },
      ...prev,
    ]);
  };

  const handleUpdatePage = (id: string, updates: Partial<FacebookPage>) => {
    setPages((prev) =>
      prev.map((p) => (p.id === id ? { ...p, ...updates } : p))
    );
  };

  const handleDeletePage = (id: string) => {
    setPages((prev) => prev.filter((p) => p.id !== id));
  };

  const handleRecordSyncLog = (log: Omit<SyncLog, 'id'>) => {
    setSyncLogs((prev) => [
      {
        ...log,
        id: `sync-${Date.now()}`,
      },
      ...prev,
    ]);
  };

  const handleSaveReport = (report: AnalysisReport) => {
    setReportsHistory((prev) => [report, ...prev]);
  };

  return (
    <div
      className="min-h-screen flex bg-[#F8FAFC] text-slate-900"
      data-post-analyses-count={postAnalyses.length}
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
          authSession={authSession}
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
              key={`posts-${postsInitialTypeFilter}`}
              posts={posts}
              pages={pages}
              categories={categories}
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
              onSaveSettings={setSettings}
              authSession={authSession}
              mockPostsCount={uniquePostCount}
              mockPagesCount={pages.length}
              mockLastSyncAt={latestMockSyncAt}
            />
          )}
        </main>
      </div>
    </div>
  );
}
