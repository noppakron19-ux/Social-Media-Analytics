import type { AIAnalysisStatus, PostType } from './analytics';

/** PostgreSQL UUIDs remain strings at the JSON boundary. */
export type PostgreSqlUuid = string;

export interface ApiSuccessEnvelope<T> {
  success: true;
  data: T;
  meta?: Record<string, unknown>;
}

export interface ApiErrorEnvelope {
  success: false;
  error: {
    code: string;
    message: string;
  };
}

export interface HealthApiData {
  api: 'ok';
  database: 'connected';
}

export interface CategoryApiDto {
  id: PostgreSqlUuid;
  name: string;
  isActive: boolean;
}

export interface CategoriesApiResponse extends ApiSuccessEnvelope<CategoryApiDto[]> {}

/** Mirrors the nullable fields returned by the PostgreSQL Posts route. */
export interface PostApiDto {
  id: string;
  postId: string;
  pageId: string;
  pageName: string;
  message: string | null;
  postType: string | null;
  mediaCount: number;
  imageUrl: string | null;
  permalinkUrl: string | null;
  createdTime: string;
  likeCount: number | null;
  shareCount: number | null;
  commentCount: number | null;
  categoryId: PostgreSqlUuid | null;
  category: string | null;
  aiSummary: string | null;
  keywords: string[];
  analyzed: boolean;
  analysisStatus: AIAnalysisStatus;
  updatedAt: string;
}

export interface PostsPaginationDto {
  limit: number;
  hasNextPage: boolean;
  /** Opaque cursor; the client must pass it back without decoding or editing. */
  nextCursor: string | null;
}

export interface PostsQueryParams {
  limit?: number;
  cursor?: string;
  search?: string;
  categoryId?: PostgreSqlUuid;
  postType?: PostType;
  startDate?: string;
  endDate?: string;
}

export interface PostsApiResponse extends ApiSuccessEnvelope<PostApiDto[]> {
  pagination: PostsPaginationDto;
}

export interface DashboardDailyStatDto {
  pageId: string;
  date: string;
  totalPosts: number;
  outsideOfficePosts: number;
  weekendPosts: number;
  holidayPosts: number;
  normalWorkdayPosts: number;
  postTypeSummary: Record<string, number>;
  categorySummary: Record<string, number>;
}

export interface DashboardMonthlyStatDto {
  pageId: string;
  month: string;
  totalPosts: number;
  outsideOfficePosts: number;
  weekendPosts: number;
  holidayPosts: number;
  normalWorkdayPosts: number;
  postTypeSummary: Record<string, number>;
  categorySummary: Record<string, number>;
}

export interface DashboardApiData {
  overview: {
    totalPosts: number;
    outsideOfficePosts: number;
    weekendPosts: number;
    holidayPosts: number;
    normalWorkdayPosts: number;
    todayPosts: number;
    weekPosts: number;
    averagePostsPerDay: number;
    spanDays: number;
  };
  dailyStats: DashboardDailyStatDto[];
  monthlyStats: DashboardMonthlyStatDto[];
  postTypeBreakdown: Array<{ type: string; count: number }>;
  categoryBreakdown: Array<{ name: string; count: number }>;
  workloadStats: Array<{ key: string; label: string; count: number }>;
}

export interface DashboardApiResponse extends ApiSuccessEnvelope<DashboardApiData> {
  meta: {
    startDate: string;
    endDate: string;
    timeZone: 'Asia/Bangkok';
  };
}

export interface TopicsCategorySummaryDto {
  id: PostgreSqlUuid | null;
  name: string;
  description: string | null;
  count: number;
  percentage: number;
  avgLikes: number | null;
  topKeywords: string[];
}

export interface TopicsOverviewDto {
  totalPosts: number;
  analyzedPosts: number;
  pendingPosts: number;
  failedPosts: number;
  categoriesFound: number;
}

export interface TopicsTrendBucketDto {
  totalPosts: number;
  analyzedPosts: number;
}

export interface TopicsDailyTrendDto extends TopicsTrendBucketDto {
  date: string;
}

export interface TopicsMonthTrendDto extends TopicsTrendBucketDto {
  month: string;
}

export interface TopicsContentPostDto {
  id: string;
  postId: string;
  messageExcerpt: string;
  messageLength: number;
  createdTime: string;
  postType: string | null;
  permalinkUrl: string | null;
  categoryId: PostgreSqlUuid | null;
  categoryName: string | null;
  analysisStatus: AIAnalysisStatus;
  analyzed: boolean;
}

export interface TopicsContentPaginationDto {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface TopicsApiData {
  totalPosts: number;
  analyzedPosts: number;
  overview: TopicsOverviewDto;
  categorySummary: TopicsCategorySummaryDto[];
  keywordsSummary: Array<{ keyword: string; postCount: number }>;
  analysisStatus: Record<string, number>;
  monthlyTrend: Array<{
    month: string;
    categories: Array<{ id: PostgreSqlUuid | null; name: string; count: number }>;
  }>;
  dailyTrend: TopicsDailyTrendDto[];
  contentMonthlyTrend: TopicsMonthTrendDto[];
  contentPosts: {
    items: TopicsContentPostDto[];
    pagination: TopicsContentPaginationDto;
  };
}

export interface TopicsQueryParams {
  startDate?: string;
  endDate?: string;
  categoryId?: PostgreSqlUuid;
  page?: number;
  limit?: number;
}

export interface TopicsApiResponse extends ApiSuccessEnvelope<TopicsApiData> {
  meta: {
    startDate: string | null;
    endDate: string | null;
    categoryId: PostgreSqlUuid | null;
    page: number;
    limit: number;
    timeZone: 'Asia/Bangkok';
  };
}

export type ReportType = 'daily' | 'weekly' | 'monthly';

export interface ReportsQueryParams {
  reportType?: ReportType;
  startDate?: string;
  endDate?: string;
}

export interface ReportStatDto {
  pageId: string;
  totalPosts: number;
  outsideOfficePosts: number;
  weekendPosts: number;
  holidayPosts: number;
  normalWorkdayPosts: number;
  postTypeSummary: Record<string, number>;
  categorySummary: Record<string, number>;
}

export interface ReportPreviewPostDto {
  id: string;
  postId: string;
  pageId: string;
  message: string | null;
  postType: PostType;
  mediaCount: number;
  imageUrl: string | null;
  permalinkUrl: string | null;
  createdTime: string;
  likeCount: number | null;
  shareCount: number | null;
  commentCount: number | null;
  categoryId: PostgreSqlUuid | null;
  category: string;
  aiSummary: string | null;
  keywords: string[];
  analysisStatus: AIAnalysisStatus | null;
}

export interface ReportsApiData {
  preview: {
    reportType: ReportType;
    page: { pageId: string; name: string };
    dateRange: {
      startDate: string;
      endDate: string;
      timeZone: 'Asia/Bangkok';
      interval: '[startDate, endDate + 1 day)';
    };
    overview: { totalPosts: number; averagePostsPerDay: number; spanDays: number };
    dailyStats: Array<ReportStatDto & { date: string }>;
    monthlyStats: Array<ReportStatDto & { month: string }>;
    postTypeBreakdown: Array<{ type: PostType; count: number }>;
    categoryBreakdown: Array<{ categoryId: PostgreSqlUuid | null; name: string; count: number }>;
    workload: {
      outsideOfficePosts: number;
      weekendPosts: number;
      holidayPosts: number;
      normalWorkdayPosts: number;
    };
    peakDay: { date: string; totalPosts: number } | null;
    previousMonthComparison: {
      month: string;
      totalPosts: number;
      difference: number;
      percentageChange: number | null;
    } | null;
    posts: ReportPreviewPostDto[];
  };
  meta: {
    source: 'postgresql';
    previewOnly: true;
    snapshotSaved: false;
    historyIncluded: false;
    postListLimit: 50;
    postListCount: number;
    postListTruncated: boolean;
  };
}

export type ReportsApiResponse = ApiSuccessEnvelope<ReportsApiData>;

export type SavedReportStatus = 'snapshot_available' | 'snapshot_missing';

export interface SavedReportsQueryParams {
  reportType?: ReportType;
  startDate?: string;
  endDate?: string;
  status?: SavedReportStatus;
  page?: number;
  limit?: number;
}

export interface SavedReportSummaryDto {
  id: string;
  title: string | null;
  reportType: ReportType;
  startDate: string;
  endDate: string;
  generatedAt: string;
  hasSnapshot: boolean;
  status: SavedReportStatus;
}

export interface SavedReportsPaginationDto {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface SavedReportsApiData {
  items: SavedReportSummaryDto[];
  pagination: SavedReportsPaginationDto;
  overview: {
    totalReports: number;
    withSnapshot: number;
    withoutSnapshot: number;
  };
}

export interface SavedReportsApiResponse extends ApiSuccessEnvelope<SavedReportsApiData> {
  meta: {
    source: 'postgresql';
    timeZone: 'Asia/Bangkok';
    filters: {
      reportType: ReportType | null;
      startDate: string | null;
      endDate: string | null;
      status: SavedReportStatus | null;
    };
  };
}

export interface SavedReportDetailApiData {
  id: string;
  title: string | null;
  reportType: ReportType;
  startDate: string;
  endDate: string;
  generatedAt: string;
  hasSnapshot: boolean;
  status: SavedReportStatus;
  filters: unknown;
  snapshot: unknown;
}

export type SavedReportDetailApiResponse = ApiSuccessEnvelope<SavedReportDetailApiData>;

export type ManualSyncJobStatus = 'running' | 'paused' | 'completed' | 'failed' | 'cancelled';
export type ManualSyncStatus = 'idle' | ManualSyncJobStatus;
export type ManualSyncBatchStatus = 'success' | 'partial' | 'failed' | 'already_running';

export interface ManualSyncJobDto {
  jobId: string;
  status: ManualSyncJobStatus;
  startedAt: string;
  finishedAt: string | null;
  updatedAt: string;
  batchesCompleted: number;
  maxBatches: number;
  pagesFetched: number;
  fetchedCount: number;
  insertedCount: number;
  updatedCount: number;
  failedCount: number;
  lastSyncLogId: string | null;
  lastBatchStatus: ManualSyncBatchStatus | null;
  pauseRequested: boolean;
  cancelRequested: boolean;
  stopReason: string | null;
  errorCode: string | null;
  blockers: string[];
  maxPagesPerBatch: number;
  batchDelayMs: number;
}

export interface ManualSyncStatusData {
  status: ManualSyncStatus;
  job: ManualSyncJobDto | null;
}

export type ManualSyncStatusResponse = ApiSuccessEnvelope<ManualSyncStatusData>;
