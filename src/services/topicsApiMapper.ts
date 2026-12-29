import type { TopicsApiResponse, TopicsContentPostDto, TopicsTrendBucketDto } from '../types/api';
import type { AIAnalysisStatus } from '../types/analytics';
import { CATEGORY_TAXONOMY } from '../config/categoryTaxonomy';

export interface TopicsCategoryViewModel {
  /** PostgreSQL Category UUID; null is retained for Unclassified. */
  id: string | null;
  categoryId: string | null;
  categoryName: string;
  description: string | null;
  count: number;
  percentage: number;
  avgLikes: number | null;
  topKeywords: string[];
  color: string;
}

export interface TopicsOverviewViewModel {
  totalPosts: number;
  analyzedPosts: number;
  pendingPosts: number;
  failedPosts: number;
  categoriesFound: number;
}

export interface TopicsDailyTrendViewModel extends TopicsTrendBucketDto {
  date: string;
}

export interface TopicsContentMonthTrendViewModel extends TopicsTrendBucketDto {
  month: string;
}

export interface TopicsContentPaginationViewModel {
  page: number;
  limit: number;
  totalItems: number;
  totalPages: number;
  hasNextPage: boolean;
  hasPreviousPage: boolean;
}

export interface TopicsContentPostViewModel extends Omit<TopicsContentPostDto, 'id'> {
  id: string;
}

export interface TopicsApiViewModel {
  filters: {
    startDate: string | null;
    endDate: string | null;
    categoryId: string | null;
    page: number;
    limit: number;
    timeZone: 'Asia/Bangkok';
  };
  totalPosts: number;
  analyzedPosts: number;
  overview: TopicsOverviewViewModel;
  categorySummary: TopicsCategoryViewModel[];
  keywordsSummary: Array<{ keyword: string; postCount: number }>;
  analysisStatus: Partial<Record<AIAnalysisStatus, number>> & Record<string, number>;
  monthlyTrend: Array<{
    month: string;
    categories: Array<{ id: string | null; categoryId: string | null; name: string; count: number; color: string }>;
  }>;
  dailyTrend: TopicsDailyTrendViewModel[];
  contentMonthlyTrend: TopicsContentMonthTrendViewModel[];
  contentPosts: {
    items: TopicsContentPostViewModel[];
    pagination: TopicsContentPaginationViewModel;
  };
  /** post_analysis has no AI-derived topic field; categories are never relabeled as AI topics. */
  aiTopics: null;
  /** Topics API has category average Likes, but no total Likes/Shares/Comments. */
  engagementSummary: null;
}

const DEFAULT_CATEGORY_COLOR = '#64748B';
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_ONLY = /^(\d{4})-(\d{2})$/;
const ANALYSIS_STATUSES = new Set<AIAnalysisStatus>(['pending', 'processing', 'completed', 'failed']);

function assertCount(value: unknown, field: string): asserts value is number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Topics API returned an invalid ${field}.`);
  }
}

function assertDateOnly(value: string, field: string): void {
  if (!DATE_ONLY.test(value)) throw new Error(`Topics API returned an invalid ${field}.`);
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`Topics API returned an invalid ${field}.`);
  }
}

function assertMonth(value: string, field: string): void {
  const match = MONTH_ONLY.exec(value);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
    throw new Error(`Topics API returned an invalid ${field}.`);
  }
}

function assertNullableString(value: unknown, field: string): asserts value is string | null {
  if (value !== null && typeof value !== 'string') {
    throw new Error(`Topics API returned an invalid ${field}.`);
  }
}

function categoryPresentation(name: string): { color: string } {
  const match = CATEGORY_TAXONOMY.find((category) => category.categoryName === name);
  return { color: match?.color ?? DEFAULT_CATEGORY_COLOR };
}

function mapTrendBucket(bucket: TopicsTrendBucketDto, field: string): TopicsTrendBucketDto {
  assertCount(bucket.totalPosts, `${field}.totalPosts`);
  assertCount(bucket.analyzedPosts, `${field}.analyzedPosts`);
  if (bucket.analyzedPosts > bucket.totalPosts) {
    throw new Error(`Topics API returned analyzedPosts greater than totalPosts in ${field}.`);
  }
  return { totalPosts: bucket.totalPosts, analyzedPosts: bucket.analyzedPosts };
}

/** Maps only data supplied by PostgreSQL; nullable IDs/averages remain null and no taxonomy ID replaces a UUID. */
export function mapTopicsApiToViewModel(response: TopicsApiResponse): TopicsApiViewModel {
  const { data, meta } = response;
  if (meta.timeZone !== 'Asia/Bangkok') throw new Error('Topics API returned an unsupported timezone.');
  if (meta.startDate !== null) assertDateOnly(meta.startDate, 'startDate');
  if (meta.endDate !== null) assertDateOnly(meta.endDate, 'endDate');
  if (meta.startDate && meta.endDate && meta.startDate > meta.endDate) {
    throw new Error('Topics API returned a reversed date range.');
  }
  assertCount(meta.page, 'meta.page');
  assertCount(meta.limit, 'meta.limit');
  if (meta.page < 1) throw new Error('Topics API returned an invalid meta.page.');
  if (meta.limit < 1) throw new Error('Topics API returned an invalid meta.limit.');

  assertCount(data.totalPosts, 'totalPosts');
  assertCount(data.analyzedPosts, 'analyzedPosts');

  const overview = data.overview;
  assertCount(overview.totalPosts, 'overview.totalPosts');
  assertCount(overview.analyzedPosts, 'overview.analyzedPosts');
  assertCount(overview.pendingPosts, 'overview.pendingPosts');
  assertCount(overview.failedPosts, 'overview.failedPosts');
  assertCount(overview.categoriesFound, 'overview.categoriesFound');
  if (overview.totalPosts !== data.totalPosts || overview.analyzedPosts !== data.analyzedPosts) {
    throw new Error('Topics API returned inconsistent overview totals.');
  }

  const categorySummary = data.categorySummary.map((category) => {
    if (!category.name) throw new Error('Topics API returned an invalid category name.');
    assertCount(category.count, 'categorySummary.count');
    if (typeof category.percentage !== 'number' || !Number.isFinite(category.percentage) || category.percentage < 0) {
      throw new Error('Topics API returned an invalid categorySummary.percentage.');
    }
    if (category.avgLikes !== null) assertCount(category.avgLikes, 'categorySummary.avgLikes');
    if (!Array.isArray(category.topKeywords) || category.topKeywords.some((keyword) => typeof keyword !== 'string')) {
      throw new Error('Topics API returned invalid category keywords.');
    }
    return {
      id: category.id,
      categoryId: category.id,
      categoryName: category.name,
      description: category.description,
      count: category.count,
      percentage: category.percentage,
      avgLikes: category.avgLikes,
      topKeywords: [...category.topKeywords],
      color: categoryPresentation(category.name).color,
    };
  });

  const keywordsSummary = data.keywordsSummary.map(({ keyword, postCount }) => {
    if (typeof keyword !== 'string' || keyword.trim() === '') {
      throw new Error('Topics API returned an invalid keyword.');
    }
    assertCount(postCount, 'keywordsSummary.postCount');
    return { keyword, postCount };
  });

  const analysisStatus: Record<string, number> = {};
  for (const [status, count] of Object.entries(data.analysisStatus)) {
    assertCount(count, `analysisStatus.${status}`);
    analysisStatus[status] = count;
  }

  const monthlyTrend = data.monthlyTrend.map((month) => {
    assertMonth(month.month, 'monthlyTrend.month');
    return {
      month: month.month,
      categories: month.categories.map((category) => {
        if (!category.name) throw new Error('Topics API returned an invalid monthly category name.');
        assertCount(category.count, 'monthlyTrend.category.count');
        return {
          id: category.id,
          categoryId: category.id,
          name: category.name,
          count: category.count,
          color: categoryPresentation(category.name).color,
        };
      }),
    };
  });

  const dailyTrend = data.dailyTrend.map((bucket) => {
    assertDateOnly(bucket.date, 'dailyTrend.date');
    return { date: bucket.date, ...mapTrendBucket(bucket, 'dailyTrend') };
  });
  const contentMonthlyTrend = data.contentMonthlyTrend.map((bucket) => {
    assertMonth(bucket.month, 'contentMonthlyTrend.month');
    return { month: bucket.month, ...mapTrendBucket(bucket, 'contentMonthlyTrend') };
  });

  const contentPosts = data.contentPosts;
  const pagination = contentPosts.pagination;
  assertCount(pagination.page, 'contentPosts.pagination.page');
  assertCount(pagination.limit, 'contentPosts.pagination.limit');
  assertCount(pagination.totalItems, 'contentPosts.pagination.totalItems');
  assertCount(pagination.totalPages, 'contentPosts.pagination.totalPages');
  if (pagination.page < 1 || pagination.limit < 1) {
    throw new Error('Topics API returned invalid content post pagination bounds.');
  }
  if (typeof pagination.hasNextPage !== 'boolean' || typeof pagination.hasPreviousPage !== 'boolean') {
    throw new Error('Topics API returned invalid content post pagination flags.');
  }
  if (pagination.totalItems !== data.totalPosts) {
    throw new Error('Topics API returned inconsistent content post pagination totals.');
  }

  const contentPostItems = contentPosts.items.map((post) => {
    if (!post.id || !post.postId) throw new Error('Topics API returned an invalid content post identifier.');
    if (typeof post.messageExcerpt !== 'string') {
      throw new Error('Topics API returned an invalid content post excerpt.');
    }
    assertCount(post.messageLength, 'contentPosts.messageLength');
    if (typeof post.createdTime !== 'string' || !Number.isFinite(Date.parse(post.createdTime))) {
      throw new Error('Topics API returned an invalid content post createdTime.');
    }
    assertNullableString(post.postType, 'contentPosts.postType');
    assertNullableString(post.permalinkUrl, 'contentPosts.permalinkUrl');
    assertNullableString(post.categoryId, 'contentPosts.categoryId');
    assertNullableString(post.categoryName, 'contentPosts.categoryName');
    if (!ANALYSIS_STATUSES.has(post.analysisStatus)) {
      throw new Error('Topics API returned an invalid content post analysisStatus.');
    }
    if (typeof post.analyzed !== 'boolean') {
      throw new Error('Topics API returned an invalid content post analyzed flag.');
    }
    return {
      id: post.id,
      postId: post.postId,
      messageExcerpt: post.messageExcerpt,
      messageLength: post.messageLength,
      createdTime: post.createdTime,
      postType: post.postType,
      permalinkUrl: post.permalinkUrl,
      categoryId: post.categoryId,
      categoryName: post.categoryName,
      analysisStatus: post.analysisStatus,
      analyzed: post.analyzed,
    };
  });

  return {
    filters: {
      startDate: meta.startDate,
      endDate: meta.endDate,
      categoryId: meta.categoryId,
      page: meta.page,
      limit: meta.limit,
      timeZone: meta.timeZone,
    },
    totalPosts: data.totalPosts,
    analyzedPosts: data.analyzedPosts,
    overview: {
      totalPosts: overview.totalPosts,
      analyzedPosts: overview.analyzedPosts,
      pendingPosts: overview.pendingPosts,
      failedPosts: overview.failedPosts,
      categoriesFound: overview.categoriesFound,
    },
    categorySummary,
    keywordsSummary,
    analysisStatus,
    monthlyTrend,
    dailyTrend,
    contentMonthlyTrend,
    contentPosts: {
      items: contentPostItems,
      pagination: {
        page: pagination.page,
        limit: pagination.limit,
        totalItems: pagination.totalItems,
        totalPages: pagination.totalPages,
        hasNextPage: pagination.hasNextPage,
        hasPreviousPage: pagination.hasPreviousPage,
      },
    },
    aiTopics: null,
    engagementSummary: null,
  };
}
