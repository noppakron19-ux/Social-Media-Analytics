export const TOPICS_DEFAULT_PAGE_LIMIT = 10;
export const TOPICS_MAX_PAGE_LIMIT = 50;

export type TopicsResponseFilters = {
  startDate: string | null;
  endDate: string | null;
  categoryId: string | null;
  page: number;
  limit: number;
};

export type TopicsQueryRow = {
  total_posts: string;
  analyzed_total: string;
  analysis_status: Record<string, string>;
  categories_found: string;
  category_summary: Array<Record<string, unknown>>;
  keywords_summary: Array<Record<string, unknown>>;
  monthly_trend: Array<Record<string, unknown>>;
  daily_trend: Array<Record<string, unknown>>;
  content_monthly_trend: Array<Record<string, unknown>>;
  content_posts: Array<Record<string, unknown>>;
};

type TopicsAnalysisStatus = 'pending' | 'completed' | 'failed';
const ANALYSIS_STATUSES = new Set<TopicsAnalysisStatus>(['pending', 'completed', 'failed']);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MONTH_PATTERN = /^(\d{4})-(\d{2})$/;

export function countAsNumber(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('Invalid aggregate value');
  const count = BigInt(value);
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Aggregate exceeds JSON safe integer range');
  return Number(count);
}

function mapCounts(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, count]) => [key, countAsNumber(count)]));
}

function assertDateOnly(value: unknown, field: string): string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) {
    throw new Error(`Topics API returned an invalid ${field}.`);
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`Topics API returned an invalid ${field}.`);
  }
  return value;
}

function assertMonth(value: unknown, field: string): string {
  if (typeof value !== 'string') throw new Error(`Topics API returned an invalid ${field}.`);
  const match = MONTH_PATTERN.exec(value);
  if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
    throw new Error(`Topics API returned an invalid ${field}.`);
  }
  return value;
}

function nullableString(value: unknown, field: string): string | null {
  if (value === null) return null;
  if (typeof value !== 'string') throw new Error(`Topics API returned an invalid ${field}.`);
  return value;
}

function mapTrendBucket(value: unknown, key: 'date' | 'month'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`Topics API returned an invalid ${key} trend bucket.`);
  }
  const bucket = value as Record<string, unknown>;
  const keyValue = key === 'date'
    ? assertDateOnly(bucket.date, 'dailyTrend.date')
    : assertMonth(bucket.month, 'contentMonthlyTrend.month');
  return {
    [key]: keyValue,
    totalPosts: countAsNumber(bucket.totalPosts),
    analyzedPosts: countAsNumber(bucket.analyzedPosts),
  };
}

function mapContentPost(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Topics API returned an invalid content post.');
  }
  const post = value as Record<string, unknown>;
  if (typeof post.id !== 'string' || post.id.length === 0 ||
      typeof post.postId !== 'string' || post.postId.length === 0) {
    throw new Error('Topics API returned an invalid content post identifier.');
  }
  if (typeof post.messageExcerpt !== 'string') {
    throw new Error('Topics API returned an invalid content post excerpt.');
  }
  const messageLength = typeof post.messageLength === 'number' && Number.isSafeInteger(post.messageLength) && post.messageLength >= 0
    ? post.messageLength
    : countAsNumber(post.messageLength);
  if (typeof post.createdTime !== 'string' || !Number.isFinite(Date.parse(post.createdTime))) {
    throw new Error('Topics API returned an invalid content post createdTime.');
  }
  const analysisStatus = post.analysisStatus;
  if (typeof analysisStatus !== 'string' || !ANALYSIS_STATUSES.has(analysisStatus as TopicsAnalysisStatus)) {
    throw new Error('Topics API returned an invalid content post analysisStatus.');
  }
  if (typeof post.analyzed !== 'boolean') {
    throw new Error('Topics API returned an invalid content post analyzed flag.');
  }
  return {
    id: post.id,
    postId: post.postId,
    messageExcerpt: post.messageExcerpt,
    messageLength,
    createdTime: post.createdTime,
    postType: nullableString(post.postType, 'contentPosts.postType'),
    permalinkUrl: nullableString(post.permalinkUrl, 'contentPosts.permalinkUrl'),
    categoryId: nullableString(post.categoryId, 'contentPosts.categoryId'),
    categoryName: nullableString(post.categoryName, 'contentPosts.categoryName'),
    analysisStatus: analysisStatus as TopicsAnalysisStatus,
    analyzed: post.analyzed,
  };
}

export function formatTopicsResponse(row: TopicsQueryRow, filters: TopicsResponseFilters) {
  const totalPosts = countAsNumber(row.total_posts);
  const analyzedPosts = countAsNumber(row.analyzed_total);
  const analysisStatus = mapCounts(row.analysis_status);
  const categoriesFound = countAsNumber(row.categories_found);

  const categorySummary = row.category_summary.map((category) => {
    const count = countAsNumber(category.count);
    const avgLikes = category.avgLikes === null ? null : Number(category.avgLikes);
    return {
      id: category.id,
      name: category.name,
      description: category.description,
      count,
      percentage: totalPosts > 0 ? Number(((count / totalPosts) * 100).toFixed(1)) : 0,
      avgLikes: avgLikes !== null && Number.isFinite(avgLikes) ? avgLikes : null,
      topKeywords: Array.isArray(category.topKeywords) ? category.topKeywords : [],
    };
  });

  const keywordsSummary = row.keywords_summary.map((keyword) => ({
    keyword: keyword.keyword,
    postCount: countAsNumber(keyword.postCount),
  }));

  const monthlyTrend = row.monthly_trend.map((month) => ({
    month: month.month,
    categories: Array.isArray(month.categories)
      ? month.categories.map((category) => {
          if (!category || typeof category !== 'object' || Array.isArray(category)) {
            throw new Error('Topics API returned an invalid monthly trend category.');
          }
          const entry = category as Record<string, unknown>;
          return {
            id: entry.id,
            name: entry.name,
            count: countAsNumber(entry.count),
          };
        })
      : [],
  }));

  const dailyTrend = row.daily_trend.map((bucket) => mapTrendBucket(bucket, 'date'));
  const contentMonthlyTrend = row.content_monthly_trend.map((bucket) => mapTrendBucket(bucket, 'month'));
  const contentPostItems = row.content_posts.map(mapContentPost);
  const totalPages = totalPosts > 0 ? Math.ceil(totalPosts / filters.limit) : 0;

  return {
    data: {
      totalPosts,
      analyzedPosts,
      overview: {
        totalPosts,
        analyzedPosts,
        pendingPosts: analysisStatus.pending ?? 0,
        failedPosts: analysisStatus.failed ?? 0,
        categoriesFound,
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
          page: filters.page,
          limit: filters.limit,
          totalItems: totalPosts,
          totalPages,
          hasNextPage: filters.page < totalPages,
          hasPreviousPage: filters.page > 1 && totalPages > 0,
        },
      },
    },
    meta: {
      startDate: filters.startDate,
      endDate: filters.endDate,
      categoryId: filters.categoryId,
      page: filters.page,
      limit: filters.limit,
      timeZone: 'Asia/Bangkok' as const,
    },
  };
}
