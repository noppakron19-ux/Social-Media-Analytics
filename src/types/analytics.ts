export type MenuSection =
  | 'dashboard'
  | 'posts'
  | 'topics'
  | 'reports'
  | 'settings';

export type PostType =
  | 'text'
  | 'photo'
  | 'video'
  | 'reels'
  | 'link'
  | 'shared'
  | 'unknown';

export type CategoryName =
  | 'ข่าวประชาสัมพันธ์'
  | 'กิจกรรมและโครงการ'
  | 'การประชุม'
  | 'การก่อสร้างและโครงสร้างพื้นฐาน'
  | 'การช่วยเหลือประชาชน'
  | 'ข่าวสารราชการ'
  | 'ประกาศแจ้งเตือน'
  | 'การศึกษา'
  | 'สาธารณสุข'
  | 'อื่น ๆ';

export type TimeGranularity = 'daily' | 'weekly' | 'monthly' | 'yearly';

export type PageConnectionStatus = 'mock_demo' | 'awaiting_api' | 'paused';

export type AIAnalysisStatus = 'pending' | 'processing' | 'completed' | 'failed';

export type UserRole = 'admin' | 'analyst' | 'viewer';

export interface FacebookPage {
  id: string;
  pageId: string;
  pageName: string;
  pageUrl: string;
  isActive: boolean;
  /** Note: Real accessToken / App Secret must NEVER be stored in Frontend. Managed by future Backend only. */
  accessTokenConfiguredOnBackend: boolean;
  lastSyncAt: string | null;
  createdAt: string;
  status: PageConnectionStatus;
  categoryLabel: string;
  followersCount: number;
}

export interface Post {
  id: string;
  /** Unique Facebook Post ID used as Firestore Document ID for strict 1 Post ID = 1 Post deduplication */
  postId: string;
  pageId: string;
  message: string;
  postType: PostType;
  /** Number of attached photos/videos in this single post (still counts as 1 post) */
  mediaCount: number;
  /** URL only — never store binary media blobs in Firestore or Firebase Storage */
  imageUrl?: string;
  permalinkUrl: string;
  createdTime: string;
  likeCount: number | null;
  shareCount: number | null;
  commentCount: number | null;
  categoryId: string;
  category: string;
  aiSummary: string;
  keywords: string[];
  analyzed: boolean;
  analysisStatus: AIAnalysisStatus;
  updatedAt: string;
}

export interface PostAnalysis {
  postId: string;
  categoryId: string;
  aiSummary: string;
  keywords: string[];
  analyzedAt: string;
}

export interface Category {
  id: string;
  categoryId: string;
  categoryName: CategoryName;
  description: string;
  color: string;
}

export interface DailyStat {
  pageId: string;
  date: string; // YYYY-MM-DD (Firestore document ID)
  totalPosts: number;
  postTypeSummary: Record<PostType, number>;
  categorySummary: Partial<Record<CategoryName, number>>;
}

export interface MonthlyStat {
  pageId: string;
  month: string; // YYYY-MM (Firestore document ID)
  totalPosts: number;
  postTypeSummary: Record<PostType, number>;
  categorySummary: Partial<Record<CategoryName, number>>;
}

export interface SyncLog {
  id: string;
  pageId: string;
  syncStatus: 'success' | 'partial' | 'failed' | 'mock_only';
  newPosts: number;
  updatedPosts: number;
  errorMessage: string | null;
  syncedAt: string;
}

export interface AnalysisReport {
  id: string;
  reportType: 'daily' | 'weekly' | 'monthly';
  startDate: string;
  endDate: string;
  pageFilterId: string;
  totalPosts: number;
  averagePostsPerDay: number;
  topCategory: CategoryName | '-';
  summary: string;
  createdAt: string;
}

export interface DashboardFilterState {
  startDate: string;
  endDate: string;
  pageId: string; // 'all' or specific pageId
  postType: PostType | 'all';
  granularity: TimeGranularity;
}

export interface AIAnalysisResult {
  category: CategoryName;
  summary: string;
  keywords: string[];
  engine: 'local-heuristic' | 'ollama-ready';
}

export interface SystemSettings {
  metaGraphApiVersion: string;
  metaApiBaseUrl: string;
  syncIntervalMinutes: number;
  autoDeduplicateByPostId: boolean;
  ollamaEndpoint: string;
  ollamaModel: string;
  ollamaEnabled: boolean;
  /** Optional future self-hosted Backend URL (Meta Graph API + Ollama runner) */
  futureBackendApiBaseUrl: string;
  /** Spark Plan cost-control & retention settings */
  postRetentionMonths: number; // default 12
  syncLogRetentionDays: number; // default 90
  useSummaryCollectionsForDashboard: boolean; // daily_stats + monthly_stats
  enableMemoryCache: boolean;
}
