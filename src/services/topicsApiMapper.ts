import type { TopicsApiResponse } from '../types/api';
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

export interface TopicsApiViewModel {
  filters: {
    startDate: string | null;
    endDate: string | null;
    categoryId: string | null;
    timeZone: 'Asia/Bangkok';
  };
  totalPosts: number;
  analyzedPosts: number;
  categorySummary: TopicsCategoryViewModel[];
  keywordsSummary: Array<{ keyword: string; postCount: number }>;
  analysisStatus: Partial<Record<AIAnalysisStatus, number>> & Record<string, number>;
  monthlyTrend: Array<{
    month: string;
    categories: Array<{ id: string | null; categoryId: string | null; name: string; count: number; color: string }>;
  }>;
  /** Topics API has category average Likes, but no total Likes/Shares/Comments. */
  engagementSummary: null;
}

const DEFAULT_CATEGORY_COLOR = '#64748B';
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function assertCount(value: number, field: string): void {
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

function categoryPresentation(name: string): { color: string } {
  const match = CATEGORY_TAXONOMY.find((category) => category.categoryName === name);
  return { color: match?.color ?? DEFAULT_CATEGORY_COLOR };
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

  assertCount(data.totalPosts, 'totalPosts');
  assertCount(data.analyzedPosts, 'analyzedPosts');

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
    if (typeof keyword !== 'string') throw new Error('Topics API returned an invalid keyword.');
    assertCount(postCount, 'keywordsSummary.postCount');
    return { keyword, postCount };
  });

  const analysisStatus: Record<string, number> = {};
  for (const [status, count] of Object.entries(data.analysisStatus)) {
    assertCount(count, `analysisStatus.${status}`);
    analysisStatus[status] = count;
  }

  const monthlyTrend = data.monthlyTrend.map((month) => {
    const match = /^(\d{4})-(\d{2})$/.exec(month.month);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
      throw new Error('Topics API returned an invalid monthlyTrend.month.');
    }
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

  return {
    filters: {
      startDate: meta.startDate,
      endDate: meta.endDate,
      categoryId: meta.categoryId,
      timeZone: meta.timeZone,
    },
    totalPosts: data.totalPosts,
    analyzedPosts: data.analyzedPosts,
    categorySummary,
    keywordsSummary,
    analysisStatus,
    monthlyTrend,
    engagementSummary: null,
  };
}
