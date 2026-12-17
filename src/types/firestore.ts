import { AIAnalysisStatus, CategoryName, PostType } from './analytics';

/**
 * Exact 7 Firestore Collections required for Firebase BaaS on Spark Plan (Free Tier).
 * No Firebase Storage, no Firestore TTL, no redundant extra collections.
 */
export const FIRESTORE_COLLECTIONS = {
  FACEBOOK_PAGES: 'facebook_pages',
  POSTS: 'posts',
  CATEGORIES: 'categories',
  POST_ANALYSIS: 'post_analysis',
  DAILY_STATS: 'daily_stats',
  MONTHLY_STATS: 'monthly_stats',
  SYNC_LOGS: 'sync_logs',
} as const;

export const TRACKED_FACEBOOK_PAGE_ID = '472557406152242';

export interface FirestoreFacebookPageDoc {
  pageId: string;
  pageName: string;
  pageUrl: string;
  isActive: boolean;
  lastSyncAt: string | null;
  createdAt: string;
}

export interface FirestorePostDoc {
  postId: string; // Document ID = postId (deduplication)
  pageId: string;
  message: string;
  createdTime: string;
  postType: PostType;
  permalinkUrl: string;
  mediaUrl: string | null; // URL only (no blobs / no Firebase Storage)
  categoryId: string | null;
  likeCount: number | null;
  commentCount: number | null;
  shareCount: number | null;
  analyzed: boolean;
  analysisStatus: AIAnalysisStatus;
  updatedAt: string;
}

export interface FirestoreCategoryDoc {
  categoryId: string;
  categoryName: CategoryName;
  description: string;
}

export interface FirestorePostAnalysisDoc {
  postId: string; // Document ID = postId
  categoryId: string;
  aiSummary: string;
  keywords: string[];
  analyzedAt: string;
}

export interface FirestoreDailyStatsDoc {
  pageId: string;
  date: string; // YYYY-MM-DD (Document ID)
  totalPosts: number;
  postTypeSummary: Record<PostType, number>;
  categorySummary: Partial<Record<CategoryName, number>>;
}

export interface FirestoreMonthlyStatsDoc {
  pageId: string;
  month: string; // YYYY-MM (Document ID)
  totalPosts: number;
  postTypeSummary: Record<PostType, number>;
  categorySummary: Partial<Record<CategoryName, number>>;
}

export interface FirestoreSyncLogDoc {
  pageId: string;
  syncStatus: 'success' | 'partial' | 'failed' | 'mock_only';
  newPosts: number;
  updatedPosts: number;
  errorMessage: string | null;
  syncedAt: string;
}

export interface CursorPageRequest {
  limit: number; // default 20
  cursor?: string | null; // Firestore Document ID cursor
  pageId?: string;
  postType?: PostType | 'all';
  categoryId?: string;
  startDate?: string;
  endDate?: string;
  sortOrder?: 'desc' | 'asc';
}

export interface CursorPageResponse<T> {
  items: T[];
  nextCursor: string | null;
  hasMore: boolean;
  readCountEstimate: number;
  fromMemoryCache?: boolean;
}

export interface FirebaseUsageStatus {
  isConnected: boolean;
  isAuthConfigured: boolean;
  dataSourceMode: 'unavailable' | 'firebase_firestore';
  planTarget: 'Spark Plan (Free)';
  projectId: string | null;
  lastCheckedAt: string;
  /** Strictly null when not connected to real Firebase — never fabricate usage numbers */
  storedDocumentsCount: number | null;
  totalPostsInFirestore: number | null;
  connectedPagesInFirestore: number | null;
  lastFirestoreSyncAt: string | null;
  reasonIfUnavailable: string;
}

export interface CompositeIndexSpec {
  collection: string;
  fields: string[];
  queryScope: 'COLLECTION';
  reason: string;
}

export const REQUIRED_COMPOSITE_INDEXES: CompositeIndexSpec[] = [
  {
    collection: FIRESTORE_COLLECTIONS.DAILY_STATS,
    fields: ['pageId ASC', 'date ASC'],
    queryScope: 'COLLECTION',
    reason: 'Dashboard daily summary ของ Facebook Page ที่ติดตาม',
  },
  {
    collection: FIRESTORE_COLLECTIONS.MONTHLY_STATS,
    fields: ['pageId ASC', 'month ASC'],
    queryScope: 'COLLECTION',
    reason: 'Dashboard monthly summary ของ Facebook Page ที่ติดตาม',
  },
  {
    collection: FIRESTORE_COLLECTIONS.POSTS,
    fields: ['pageId ASC', 'createdTime DESC', '__name__ DESC'],
    queryScope: 'COLLECTION',
    reason: 'กรองตาม Facebook Page + เรียงวันที่ล่าสุด + Cursor Pagination',
  },
  {
    collection: FIRESTORE_COLLECTIONS.POSTS,
    fields: ['postType ASC', 'createdTime DESC', '__name__ DESC'],
    queryScope: 'COLLECTION',
    reason: 'กรองตามประเภทโพสต์ + เรียงวันที่ล่าสุด + Cursor Pagination',
  },
  {
    collection: FIRESTORE_COLLECTIONS.POSTS,
    fields: ['categoryId ASC', 'createdTime DESC', '__name__ DESC'],
    queryScope: 'COLLECTION',
    reason: 'กรองตามหมวดหมู่ + เรียงวันที่ล่าสุด + Cursor Pagination',
  },
  {
    collection: FIRESTORE_COLLECTIONS.POSTS,
    fields: ['pageId ASC', 'postType ASC', 'createdTime DESC', '__name__ DESC'],
    queryScope: 'COLLECTION',
    reason: 'กรอง Page + Post Type ร่วมกับช่วงวันที่และ Cursor Pagination',
  },
  {
    collection: FIRESTORE_COLLECTIONS.POSTS,
    fields: ['analyzed ASC', 'createdTime DESC'],
    queryScope: 'COLLECTION',
    reason: 'ดึงเฉพาะโพสต์ที่ยังไม่ได้วิเคราะห์ (analyzed == false)',
  },
];
