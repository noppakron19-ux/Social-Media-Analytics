import type { ReportsApiResponse } from '../types/api';
import { CATEGORY_TAXONOMY } from '../config/categoryTaxonomy';

export interface ReportsApiViewModel {
  preview: ReportsApiResponse['data']['preview'] & {
    categoryBreakdown: Array<ReportsApiResponse['data']['preview']['categoryBreakdown'][number] & { color: string }>;
    posts: ReportsApiResponse['data']['preview']['posts'];
  };
  meta: ReportsApiResponse['data']['meta'];
  /** API preview posts omit mediaCount and a full FacebookPage model required by exportService. */
  exportCompatibility: {
    canUseExistingExportPayload: false;
    missingPostFields: ['mediaCount'];
    pageModelAvailable: false;
  };
}

const DEFAULT_CATEGORY_COLOR = '#64748B';
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function assertDateOnly(value: string, field: string): void {
  if (!DATE_ONLY.test(value)) throw new Error(`Reports API returned an invalid ${field}.`);
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new Error(`Reports API returned an invalid ${field}.`);
  }
}

function assertCount(value: number, field: string): void {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Reports API returned an invalid ${field}.`);
  }
}

function assertSummaryMap(value: Record<string, number>, field: string): Record<string, number> {
  for (const [key, count] of Object.entries(value)) {
    if (!key) throw new Error(`Reports API returned an invalid ${field} key.`);
    assertCount(count, `${field}.${key}`);
  }
  return { ...value };
}

/** Maps the preview contract without rebuilding aggregates from its limited post list. */
export function mapReportsApiToViewModel(response: ReportsApiResponse): ReportsApiViewModel {
  const { preview, meta } = response.data;
  const { dateRange, overview } = preview;

  assertDateOnly(dateRange.startDate, 'dateRange.startDate');
  assertDateOnly(dateRange.endDate, 'dateRange.endDate');
  if (dateRange.startDate > dateRange.endDate || dateRange.timeZone !== 'Asia/Bangkok') {
    throw new Error('Reports API returned an unsupported date range or timezone.');
  }
  if (dateRange.interval !== '[startDate, endDate + 1 day)') {
    throw new Error('Reports API returned an unsupported date interval.');
  }
  assertCount(overview.totalPosts, 'overview.totalPosts');
  assertCount(overview.spanDays, 'overview.spanDays');
  if (overview.spanDays === 0) throw new Error('Reports API returned an empty overview date range.');
  if (typeof overview.averagePostsPerDay !== 'number' || !Number.isFinite(overview.averagePostsPerDay) || overview.averagePostsPerDay < 0) {
    throw new Error('Reports API returned an invalid overview.averagePostsPerDay.');
  }

  const dailyStats = preview.dailyStats.map((stat) => {
    assertDateOnly(stat.date, 'dailyStats.date');
    for (const key of ['totalPosts', 'outsideOfficePosts', 'weekendPosts', 'holidayPosts', 'normalWorkdayPosts'] as const) {
      assertCount(stat[key], `dailyStats.${key}`);
    }
    return {
      ...stat,
      postTypeSummary: assertSummaryMap(stat.postTypeSummary, 'dailyStats.postTypeSummary'),
      categorySummary: assertSummaryMap(stat.categorySummary, 'dailyStats.categorySummary'),
    };
  });

  const monthlyStats = preview.monthlyStats.map((stat) => {
    const match = /^(\d{4})-(\d{2})$/.exec(stat.month);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) {
      throw new Error('Reports API returned an invalid monthlyStats.month.');
    }
    for (const key of ['totalPosts', 'outsideOfficePosts', 'weekendPosts', 'holidayPosts', 'normalWorkdayPosts'] as const) {
      assertCount(stat[key], `monthlyStats.${key}`);
    }
    return {
      ...stat,
      postTypeSummary: assertSummaryMap(stat.postTypeSummary, 'monthlyStats.postTypeSummary'),
      categorySummary: assertSummaryMap(stat.categorySummary, 'monthlyStats.categorySummary'),
    };
  });

  const categoryBreakdown = preview.categoryBreakdown.map((item) => {
    if (!item.name) throw new Error('Reports API returned an invalid category name.');
    assertCount(item.count, 'categoryBreakdown.count');
    const match = CATEGORY_TAXONOMY.find((category) => category.categoryName === item.name);
    return { ...item, color: match?.color ?? DEFAULT_CATEGORY_COLOR };
  });

  const postTypeBreakdown = preview.postTypeBreakdown.map((item) => {
    assertCount(item.count, 'postTypeBreakdown.count');
    return { ...item };
  });

  const workload = {
    outsideOfficePosts: preview.workload.outsideOfficePosts,
    weekendPosts: preview.workload.weekendPosts,
    holidayPosts: preview.workload.holidayPosts,
    normalWorkdayPosts: preview.workload.normalWorkdayPosts,
  };
  for (const [key, count] of Object.entries(workload)) assertCount(count, `workload.${key}`);

  const peakDay = preview.peakDay === null ? null : { ...preview.peakDay };
  if (peakDay) {
    assertDateOnly(peakDay.date, 'peakDay.date');
    assertCount(peakDay.totalPosts, 'peakDay.totalPosts');
  }

  const previousMonthComparison = preview.previousMonthComparison === null
    ? null
    : { ...preview.previousMonthComparison };
  if (previousMonthComparison) {
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(previousMonthComparison.month)) {
      throw new Error('Reports API returned an invalid previousMonthComparison.month.');
    }
    assertCount(previousMonthComparison.totalPosts, 'previousMonthComparison.totalPosts');
    if (!Number.isSafeInteger(previousMonthComparison.difference)) {
      throw new Error('Reports API returned an invalid previousMonthComparison.difference.');
    }
    if (previousMonthComparison.percentageChange !== null &&
        (typeof previousMonthComparison.percentageChange !== 'number' || !Number.isFinite(previousMonthComparison.percentageChange))) {
      throw new Error('Reports API returned an invalid previousMonthComparison.percentageChange.');
    }
  }

  assertCount(meta.postListLimit, 'meta.postListLimit');
  assertCount(meta.postListCount, 'meta.postListCount');
  if (meta.postListCount !== preview.posts.length || meta.postListCount > meta.postListLimit) {
    throw new Error('Reports API preview metadata does not match the preview post list.');
  }
  const posts = preview.posts.map((post) => ({ ...post, keywords: [...post.keywords] }));

  return {
    preview: {
      ...preview,
      dateRange: { ...dateRange },
      overview: { ...overview },
      dailyStats,
      monthlyStats,
      postTypeBreakdown,
      categoryBreakdown,
      workload,
      peakDay,
      previousMonthComparison,
      posts,
    },
    meta: { ...meta },
    exportCompatibility: {
      canUseExistingExportPayload: false,
      missingPostFields: ['mediaCount'],
      pageModelAvailable: false,
    },
  };
}
