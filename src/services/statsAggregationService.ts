import {
  CategoryName,
  DailyStat,
  MonthlyStat,
  Post,
  PostType,
} from '../types/analytics';
import { deduplicatePostsByPostId } from './postAnalyzer';
import { TRACKED_FACEBOOK_PAGE_ID } from '../types/firestore';
import { CATEGORY_ID_TO_NAME } from '../config/categoryTaxonomy';

const statsQueryCache = new Map<string, unknown>();

export function emptyPostTypeSummary(): Record<PostType, number> {
  return {
    text: 0,
    photo: 0,
    video: 0,
    reels: 0,
    link: 0,
    shared: 0,
    unknown: 0,
  };
}

export function clearStatsMemoryCache(): void {
  statsQueryCache.clear();
}

function buildDailyStatsSignature(dailyStats: DailyStat[]): string {
  let totalPostsSum = 0;
  let categorySumTotal = 0;
  for (const d of dailyStats) {
    totalPostsSum += d.totalPosts;
    for (const val of Object.values(d.categorySummary)) {
      if (val) categorySumTotal += val * (d.date.charCodeAt(8) + d.date.charCodeAt(9));
    }
  }
  return `${dailyStats.length}:${totalPostsSum}:${categorySumTotal}:${
    dailyStats[0]?.date ?? ''
  }:${dailyStats[dailyStats.length - 1]?.date ?? ''}`;
}

function buildMonthlyStatsSignature(monthlyStats: MonthlyStat[]): string {
  let totalPostsSum = 0;
  let categorySumTotal = 0;
  for (const m of monthlyStats) {
    totalPostsSum += m.totalPosts;
    for (const val of Object.values(m.categorySummary)) {
      if (val) categorySumTotal += val * (m.month.charCodeAt(5) + m.month.charCodeAt(6));
    }
  }
  return `${monthlyStats.length}:${totalPostsSum}:${categorySumTotal}:${
    monthlyStats[0]?.month ?? ''
  }:${monthlyStats[monthlyStats.length - 1]?.month ?? ''}`;
}

/**
 * Aggregates raw posts into compact `daily_stats` documents (1 doc per day).
 * Always deduplicates by `postId` first (idempotent) so counts never double-count.
 * On Firestore Spark Plan, Dashboard reads these summary docs instead of scanning all raw posts.
 */
export function buildDailyStatsCollection(posts: Post[]): DailyStat[] {
  const { uniquePosts } = deduplicatePostsByPostId(posts);
  const map = new Map<string, DailyStat>();

  for (const post of uniquePosts.filter((item) => item.pageId === TRACKED_FACEBOOK_PAGE_ID)) {
    const date = post.createdTime.slice(0, 10);
    let entry = map.get(date);
    if (!entry) {
      entry = {
        pageId: TRACKED_FACEBOOK_PAGE_ID,
        date,
        totalPosts: 0,
        postTypeSummary: emptyPostTypeSummary(),
        categorySummary: {},
      };
      map.set(date, entry);
    }

    entry.totalPosts += 1;
    entry.postTypeSummary[post.postType] =
      (entry.postTypeSummary[post.postType] ?? 0) + 1;
    const category = CATEGORY_ID_TO_NAME.get(post.categoryId);
    if (category) {
      entry.categorySummary[category] = (entry.categorySummary[category] ?? 0) + 1;
    }
  }

  return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Aggregates raw posts into compact `monthly_stats` documents (1 doc per month).
 * Always deduplicates by `postId` first (idempotent).
 */
export function buildMonthlyStatsCollection(posts: Post[]): MonthlyStat[] {
  const { uniquePosts } = deduplicatePostsByPostId(posts);
  const map = new Map<string, MonthlyStat>();

  for (const post of uniquePosts.filter((item) => item.pageId === TRACKED_FACEBOOK_PAGE_ID)) {
    const month = post.createdTime.slice(0, 7);
    let entry = map.get(month);
    if (!entry) {
      entry = {
        pageId: TRACKED_FACEBOOK_PAGE_ID,
        month,
        totalPosts: 0,
        postTypeSummary: emptyPostTypeSummary(),
        categorySummary: {},
      };
      map.set(month, entry);
    }

    entry.totalPosts += 1;
    entry.postTypeSummary[post.postType] =
      (entry.postTypeSummary[post.postType] ?? 0) + 1;
    const category = CATEGORY_ID_TO_NAME.get(post.categoryId);
    if (category) {
      entry.categorySummary[category] = (entry.categorySummary[category] ?? 0) + 1;
    }
  }

  return Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * Queries pre-aggregated `daily_stats` documents for a date range with content-hashed caching,
 * avoiding stale results when post counts or categories change within the same dates.
 */
export function queryDailyStatsRange(
  dailyStats: DailyStat[],
  startDate: string,
  endDate: string,
  useMemoryCache = true
): DailyStat[] {
  const sig = buildDailyStatsSignature(dailyStats);
  const cacheKey = `daily:${sig}:${startDate}:${endDate}`;

  if (useMemoryCache && statsQueryCache.has(cacheKey)) {
    return statsQueryCache.get(cacheKey) as DailyStat[];
  }

  const result = dailyStats.filter((d) => {
    if (startDate && d.date < startDate) return false;
    if (endDate && d.date > endDate) return false;
    return true;
  });

  if (useMemoryCache) {
    if (statsQueryCache.size > 100) statsQueryCache.clear();
    statsQueryCache.set(cacheKey, result);
  }

  return result;
}

/**
 * Queries pre-aggregated `monthly_stats` documents for a month range with content-hashed caching.
 */
export function queryMonthlyStatsRange(
  monthlyStats: MonthlyStat[],
  startDate: string,
  endDate: string,
  useMemoryCache = true
): MonthlyStat[] {
  const startMonth = startDate ? startDate.slice(0, 7) : '';
  const endMonth = endDate ? endDate.slice(0, 7) : '';
  const sig = buildMonthlyStatsSignature(monthlyStats);
  const cacheKey = `monthly:${sig}:${startMonth}:${endMonth}`;

  if (useMemoryCache && statsQueryCache.has(cacheKey)) {
    return statsQueryCache.get(cacheKey) as MonthlyStat[];
  }

  const result = monthlyStats.filter((m) => {
    if (startMonth && m.month < startMonth) return false;
    if (endMonth && m.month > endMonth) return false;
    return true;
  });

  if (useMemoryCache) {
    if (statsQueryCache.size > 100) statsQueryCache.clear();
    statsQueryCache.set(cacheKey, result);
  }

  return result;
}

export function sumPostTypeCountFromDailyStat(
  stat: DailyStat,
  postType: PostType | 'all'
): number {
  if (postType === 'all') return stat.totalPosts;
  return stat.postTypeSummary[postType] ?? 0;
}

export function mergeCategorySummariesFromDailyStats(
  stats: DailyStat[]
): Array<{ name: CategoryName; value: number }> {
  const counts = new Map<CategoryName, number>();
  for (const s of stats) {
    for (const [cat, val] of Object.entries(s.categorySummary)) {
      if (!val) continue;
      const key = cat as CategoryName;
      counts.set(key, (counts.get(key) ?? 0) + val);
    }
  }
  return Array.from(counts.entries()).map(([name, value]) => ({ name, value }));
}
