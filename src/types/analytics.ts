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
  /** External Facebook Post ID used to identify and deduplicate the post in the UI. */
  postId: string;
  pageId: string;
  message: string;
  postType: PostType;
  /** Media count supplied by the active data source; Posts API currently reports URL presence (0 or 1). */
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

/** Category option for the PostgreSQL-backed Posts page. `id` is presentation-only; `categoryId` is the database UUID. */
export interface PostsCategoryOption {
  id: string;
  categoryId: string;
  categoryName: string;
  description: string;
  color: string;
}

export interface DailyStat {
  pageId: string;
  date: string; // YYYY-MM-DD in the source system's reporting timezone
  totalPosts: number;
  postTypeSummary: Record<PostType, number>;
  categorySummary: Record<string, number>;
  outsideOfficePosts?: number;
  weekendPosts?: number;
  holidayPosts?: number;
  normalWorkdayPosts?: number;
}

export interface MonthlyStat {
  pageId: string;
  month: string; // YYYY-MM in the source system's reporting timezone
  totalPosts: number;
  postTypeSummary: Record<PostType, number>;
  categorySummary: Record<string, number>;
  outsideOfficePosts?: number;
  weekendPosts?: number;
  holidayPosts?: number;
  normalWorkdayPosts?: number;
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
