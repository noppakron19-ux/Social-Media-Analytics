import type { DashboardApiResponse } from '../types/api';
import type { DailyStat, MonthlyStat, PostType } from '../types/analytics';
import { CATEGORY_TAXONOMY } from '../config/categoryTaxonomy';
import { POST_TYPE_ORDER } from './postAnalyzer';

export interface DashboardApiViewModel {
  dateRange: {
    startDate: string;
    endDate: string;
    timeZone: 'Asia/Bangkok';
  };
  overview: DashboardApiResponse['data']['overview'];
  dailyStats: DailyStat[];
  monthlyStats: MonthlyStat[];
  postTypeBreakdown: Array<{ type: PostType; count: number }>;
  categoryBreakdown: Array<{ name: string; count: number; color: string }>;
  workloadStats: DashboardApiResponse['data']['workloadStats'];
}

const POST_TYPE_SET = new Set<string>(POST_TYPE_ORDER);
const DEFAULT_CATEGORY_COLOR = '#64748B';
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

function assertDateOnly(value: string, field: string): void {
  if (!DATE_ONLY.test(value)) throw new Error(`Dashboard API returned an invalid ${field}.`);
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  if (parsed.getUTCFullYear() !== year || parsed.getUTCMonth() !== month - 1 || parsed.getUTCDate() !== day) {
    throw new Error(`Dashboard API returned an invalid ${field}.`);
  }
}

function assertCount(value: number, field: string): void {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new Error(`Dashboard API returned an invalid ${field}.`);
  }
}

function assertAverage(value: number, field: string): void {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
    throw new Error(`Dashboard API returned an invalid ${field}.`);
  }
}

function mapPostTypeSummary(summary: Record<string, number>, field: string): Record<PostType, number> {
  const result = Object.fromEntries(POST_TYPE_ORDER.map((type) => [type, 0])) as Record<PostType, number>;
  for (const [type, count] of Object.entries(summary)) {
    if (!POST_TYPE_SET.has(type)) throw new Error(`Dashboard API returned an unsupported ${field} key.`);
    assertCount(count, field);
    result[type as PostType] = count;
  }
  return result;
}

function mapCategorySummary(summary: Record<string, number>, field: string): Record<string, number> {
  for (const [name, count] of Object.entries(summary)) {
    if (!name) throw new Error(`Dashboard API returned an invalid ${field} key.`);
    assertCount(count, field);
  }
  return { ...summary };
}

/** Maps the API contract without recomputing aggregates or converting Bangkok-local date keys. */
export function mapDashboardApiToViewModel(response: DashboardApiResponse): DashboardApiViewModel {
  const { data, meta } = response;
  assertDateOnly(meta.startDate, 'startDate');
  assertDateOnly(meta.endDate, 'endDate');
  if (meta.startDate > meta.endDate || meta.timeZone !== 'Asia/Bangkok') {
    throw new Error('Dashboard API returned an unsupported date range or timezone.');
  }

  for (const key of [
    'totalPosts', 'outsideOfficePosts', 'weekendPosts', 'holidayPosts',
    'normalWorkdayPosts', 'todayPosts', 'weekPosts', 'spanDays',
  ] as const) assertCount(data.overview[key], `overview.${key}`);
  assertAverage(data.overview.averagePostsPerDay, 'overview.averagePostsPerDay');

  const dailyStats: DailyStat[] = data.dailyStats.map((stat) => {
    assertDateOnly(stat.date, 'dailyStats.date');
    for (const key of ['totalPosts', 'outsideOfficePosts', 'weekendPosts', 'holidayPosts', 'normalWorkdayPosts'] as const) {
      assertCount(stat[key], `dailyStats.${key}`);
    }
    return {
      pageId: stat.pageId,
      date: stat.date,
      totalPosts: stat.totalPosts,
      postTypeSummary: mapPostTypeSummary(stat.postTypeSummary, 'dailyStats.postTypeSummary'),
      categorySummary: mapCategorySummary(stat.categorySummary, 'dailyStats.categorySummary'),
      outsideOfficePosts: stat.outsideOfficePosts,
      weekendPosts: stat.weekendPosts,
      holidayPosts: stat.holidayPosts,
      normalWorkdayPosts: stat.normalWorkdayPosts,
    };
  });

  const monthlyStats: MonthlyStat[] = data.monthlyStats.map((stat) => {
    const match = /^(\d{4})-(\d{2})$/.exec(stat.month);
    if (!match || Number(match[2]) < 1 || Number(match[2]) > 12) throw new Error('Dashboard API returned an invalid monthlyStats.month.');
    for (const key of ['totalPosts', 'outsideOfficePosts', 'weekendPosts', 'holidayPosts', 'normalWorkdayPosts'] as const) {
      assertCount(stat[key], `monthlyStats.${key}`);
    }
    return {
      pageId: stat.pageId,
      month: stat.month,
      totalPosts: stat.totalPosts,
      postTypeSummary: mapPostTypeSummary(stat.postTypeSummary, 'monthlyStats.postTypeSummary'),
      categorySummary: mapCategorySummary(stat.categorySummary, 'monthlyStats.categorySummary'),
      outsideOfficePosts: stat.outsideOfficePosts,
      weekendPosts: stat.weekendPosts,
      holidayPosts: stat.holidayPosts,
      normalWorkdayPosts: stat.normalWorkdayPosts,
    };
  });

  return {
    dateRange: { startDate: meta.startDate, endDate: meta.endDate, timeZone: meta.timeZone },
    overview: { ...data.overview },
    dailyStats,
    monthlyStats,
    postTypeBreakdown: data.postTypeBreakdown.map(({ type, count }) => {
      if (!POST_TYPE_SET.has(type)) throw new Error('Dashboard API returned an unsupported post type.');
      assertCount(count, 'postTypeBreakdown.count');
      return { type: type as PostType, count };
    }),
    categoryBreakdown: data.categoryBreakdown.map(({ name, count }) => {
      if (!name) throw new Error('Dashboard API returned an invalid category name.');
      assertCount(count, 'categoryBreakdown.count');
      const category = CATEGORY_TAXONOMY.find((item) => item.categoryName === name);
      return { name, count, color: category?.color ?? DEFAULT_CATEGORY_COLOR };
    }),
    workloadStats: data.workloadStats.map((item) => {
      assertCount(item.count, 'workloadStats.count');
      return { ...item };
    }),
  };
}
