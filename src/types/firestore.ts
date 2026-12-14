import { AIAnalysisStatus, CategoryName, PostType } from './analytics';

/**
 * Exact Firestore Collection names designed for Firebase Spark Plan (Free Tier).
 * No Firebase Storage, no Firestore TTL, no unbounded reads.
 */
export const FIRESTORE_COLLECTIONS = {
  FACEBOOK_PAGES: 'facebook_pages',
  POSTS: 'posts',
  CATEGORIES: 'categories',
  DAILY_STATS: 'daily_stats',
  MONTHLY_STATS: 'monthly_stats',
  SYNC_LOGS: 'sync_logs',
} as const;

export interface FirestoreFacebookPageDoc {
  pageId: string;
  pageName: string;
  pageUrl: string;
  isActive: boolean;
  lastSyncAt: string | null;
  createdAt: string;
}

export interface FirestorePostDoc {
  postId: string;
  pageId: string;
  message: string;
  createdTime: string;
  postType: PostType;
  permalinkUrl: string;
  mediaUrl: string | null; // URL only (no blobs)
  categoryId: string;
  aiSummary: string;
  analyzed: boolean;
  analysisStatus: AIAnalysisStatus;
  updatedAt: string;
}

export interface FirestoreCategoryDoc {
  categoryId: string;
  categoryName: CategoryName;
  description: string;
}

export interface FirestoreDailyStatsDoc {
  date: string; // YYYY-MM-DD
  totalPosts: number;
  textPosts: number;
  photoPosts: number;
  videoPosts: number;
  reelsPosts: number;
  linkPosts: number;
  sharedPosts: number;
  unknownPosts: number;
}

export interface FirestoreMonthlyStatsDoc {
  month: string; // YYYY-MM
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
  limit: number;
  cursor?: string | null; // documentId or ISO timestamp cursor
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
}

export interface FirebaseUsageStatus {
  isConnected: boolean;
  dataSourceMode: 'mock_data' | 'spring_boot_firestore';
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
