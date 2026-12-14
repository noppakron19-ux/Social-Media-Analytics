import {
  CategoryName,
  DailyStat,
  MonthlyStat,
  Post,
  PostType,
} from '../types/analytics';
import { deduplicatePostsByPostId } from './postAnalyzer';

/**
 * Aggregates raw posts into compact `daily_stats` documents (1 doc per day).
 * On Firestore Spark Plan, Dashboard reads these summary docs instead of scanning all raw posts.
 */
export function buildDailyStatsCollection(posts: Post[]): DailyStat[] {
  const { uniquePosts } = deduplicatePostsByPostId(posts);
  const map = new Map<string, DailyStat>();

  for (const post of uniquePosts) {
    const date = post.createdTime.slice(0, 10);
    let entry = map.get(date);
    if (!entry) {
      entry = {
        date,
        totalPosts: 0,
        textPosts: 0,
        photoPosts: 0,
        videoPosts: 0,
        reelsPosts: 0,
        linkPosts: 0,
        sharedPosts: 0,
        unknownPosts: 0,
        categorySummary: {},
      };
      map.set(date, entry);
    }

    entry.totalPosts += 1;
    if (post.postType === 'text') entry.textPosts += 1;
    else if (post.postType === 'photo') entry.photoPosts += 1;
    else if (post.postType === 'video') entry.videoPosts += 1;
    else if (post.postType === 'reels') entry.reelsPosts += 1;
    else if (post.postType === 'link') entry.linkPosts += 1;
    else if (post.postType === 'shared') entry.sharedPosts += 1;
    else entry.unknownPosts += 1;

    entry.categorySummary[post.category] =
      (entry.categorySummary[post.category] ?? 0) + 1;
  }

  return Array.from(map.values()).sort((a, b) => a.date.localeCompare(b.date));
}

/**
 * Aggregates raw posts into compact `monthly_stats` documents (1 doc per month).
 */
export function buildMonthlyStatsCollection(posts: Post[]): MonthlyStat[] {
  const { uniquePosts } = deduplicatePostsByPostId(posts);
  const map = new Map<string, MonthlyStat>();

  const emptyTypeSummary = (): Record<PostType, number> => ({
    text: 0,
    photo: 0,
    video: 0,
    reels: 0,
    link: 0,
    shared: 0,
    unknown: 0,
  });

  for (const post of uniquePosts) {
    const month = post.createdTime.slice(0, 7);
    let entry = map.get(month);
    if (!entry) {
      entry = {
        month,
        totalPosts: 0,
        postTypeSummary: emptyTypeSummary(),
        categorySummary: {},
      };
      map.set(month, entry);
    }

    entry.totalPosts += 1;
    entry.postTypeSummary[post.postType] += 1;
    entry.categorySummary[post.category] =
      (entry.categorySummary[post.category] ?? 0) + 1;
  }

  return Array.from(map.values()).sort((a, b) => a.month.localeCompare(b.month));
}

/**
 * Queries pre-aggregated `daily_stats` documents for a date range,
 * avoiding full-collection reads on the `posts` collection.
 */
export function queryDailyStatsRange(
  dailyStats: DailyStat[],
  startDate: string,
  endDate: string
): DailyStat[] {
  return dailyStats.filter((d) => {
    if (startDate && d.date < startDate) return false;
    if (endDate && d.date > endDate) return false;
    return true;
  });
}

/**
 * Queries pre-aggregated `monthly_stats` documents for a month range.
 */
export function queryMonthlyStatsRange(
  monthlyStats: MonthlyStat[],
  startDate: string,
  endDate: string
): MonthlyStat[] {
  const startMonth = startDate ? startDate.slice(0, 7) : '';
  const endMonth = endDate ? endDate.slice(0, 7) : '';
  return monthlyStats.filter((m) => {
    if (startMonth && m.month < startMonth) return false;
    if (endMonth && m.month > endMonth) return false;
    return true;
  });
}

export function sumPostTypeCountFromDailyStat(
  stat: DailyStat,
  postType: PostType | 'all'
): number {
  if (postType === 'all') return stat.totalPosts;
  if (postType === 'text') return stat.textPosts;
  if (postType === 'photo') return stat.photoPosts;
  if (postType === 'video') return stat.videoPosts;
  if (postType === 'reels') return stat.reelsPosts;
  if (postType === 'link') return stat.linkPosts;
  if (postType === 'shared') return stat.sharedPosts;
  return stat.unknownPosts;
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
