export type ReportType = 'daily' | 'weekly' | 'monthly';
export type DateRange = { startDate: string; endDate: string };
export type SavedReportStatus = 'snapshot_available' | 'snapshot_missing';

export const REPORT_TYPES: ReadonlySet<string> = new Set(['daily', 'weekly', 'monthly']);
export const SAVED_REPORT_STATUSES: ReadonlySet<string> = new Set([
  'snapshot_available',
  'snapshot_missing',
]);
export const SAVED_REPORTS_DEFAULT_LIMIT = 10;
export const SAVED_REPORTS_MAX_LIMIT = 50;

const POST_TYPES: ReadonlySet<string> = new Set([
  'text',
  'photo',
  'video',
  'reels',
  'link',
  'shared',
  'unknown',
]);
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const TIME_ZONE = 'Asia/Bangkok';

export type ReportPreviewQueryRow = {
  total_posts: unknown;
  daily_stats: unknown;
  monthly_stats: unknown;
  post_type_breakdown: unknown;
  category_breakdown: unknown;
  workload: unknown;
  previous_month_posts: unknown;
  preview_posts: unknown;
};

export type SavedReportsQueryRow = {
  total_reports: unknown;
  with_snapshot: unknown;
  without_snapshot: unknown;
  filtered_total: unknown;
  items: unknown;
};

export type SavedReportDetailQueryRow = {
  id: unknown;
  title: unknown;
  report_type: unknown;
  start_date: unknown;
  end_date: unknown;
  filters: unknown;
  snapshot: unknown;
  has_snapshot: unknown;
  generated_at: unknown;
};

export type ReportPreviewPage = {
  id: string;
  external_page_id: string;
  name: string;
  is_active: boolean;
};

export type SavedReportsFilters = {
  reportType: ReportType | null;
  startDate: string | null;
  endDate: string | null;
  status: SavedReportStatus | null;
  page: number;
  limit: number;
};

export type SavedReportSummary = {
  id: string;
  title: string | null;
  reportType: ReportType;
  startDate: string;
  endDate: string;
  generatedAt: string;
  hasSnapshot: boolean;
  status: SavedReportStatus;
};

export type SavedReportsPayload = {
  data: {
    items: SavedReportSummary[];
    pagination: {
      page: number;
      limit: number;
      totalItems: number;
      totalPages: number;
      hasNextPage: boolean;
      hasPreviousPage: boolean;
    };
    overview: {
      totalReports: number;
      withSnapshot: number;
      withoutSnapshot: number;
    };
  };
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
};

export type SavedReportDetailPayload = {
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
};

export function countAsNumber(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new Error('Invalid aggregate value');
  }
  const parsed = BigInt(value);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error('Aggregate exceeds JSON safe integer range');
  }
  return Number(parsed);
}

function countMap(value: unknown): Record<string, number> {
  if (value === null || value === undefined) return {};
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Invalid aggregate map');
  }
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).map(([key, count]) => {
      if (!key) throw new Error('Invalid aggregate map key');
      return [key, countAsNumber(count)];
    })
  );
}

export function normalizePostType(value: unknown): string {
  return typeof value === 'string' && POST_TYPES.has(value) ? value : 'unknown';
}

function asRecordArray(value: unknown, field: string): Array<Record<string, unknown>> {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'object' || item === null || Array.isArray(item))) {
    throw new Error(`Invalid ${field}`);
  }
  return value as Array<Record<string, unknown>>;
}

function asRecord(value: unknown, field: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw new Error(`Invalid ${field}`);
  }
  return value as Record<string, unknown>;
}

function isDateOnly(value: unknown): value is string {
  if (typeof value !== 'string' || !DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function assertDateRange(startDate: unknown, endDate: unknown, field: string): { startDate: string; endDate: string } {
  if (!isDateOnly(startDate) || !isDateOnly(endDate) || startDate > endDate) {
    throw new Error(`Invalid ${field}`);
  }
  return { startDate, endDate };
}

function assertGeneratedAt(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '' || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Invalid ${field}`);
  }
  return value;
}

function assertReportType(value: unknown, field: string): ReportType {
  if (typeof value !== 'string' || !REPORT_TYPES.has(value)) {
    throw new Error(`Invalid ${field}`);
  }
  return value as ReportType;
}

function assertSavedReportStatus(value: unknown, hasSnapshot: boolean, field: string): SavedReportStatus {
  const expected: SavedReportStatus = hasSnapshot ? 'snapshot_available' : 'snapshot_missing';
  if (value !== expected) throw new Error(`Invalid ${field}`);
  return expected;
}

function nullableNumber(value: unknown, field: string): number | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  throw new Error(`Invalid ${field}`);
}

/** Serializes the preview-only PostgreSQL report contract without changing existing fields. */
export function serializeReportPreview(
  row: ReportPreviewQueryRow,
  reportType: ReportType,
  range: DateRange,
  page: ReportPreviewPage
) {
  const totalPosts = countAsNumber(row.total_posts);
  const spanDays = Math.floor(
    (Date.parse(`${range.endDate}T00:00:00Z`) - Date.parse(`${range.startDate}T00:00:00Z`)) / 86_400_000
  ) + 1;

  const dailyStats = asRecordArray(row.daily_stats, 'daily_stats').map((stat) => ({
    date: String(stat.date),
    pageId: page.external_page_id,
    totalPosts: countAsNumber(stat.totalPosts),
    outsideOfficePosts: countAsNumber(stat.outsideOfficePosts),
    weekendPosts: countAsNumber(stat.weekendPosts),
    holidayPosts: countAsNumber(stat.holidayPosts),
    normalWorkdayPosts: countAsNumber(stat.normalWorkdayPosts),
    postTypeSummary: countMap(stat.postTypeSummary),
    categorySummary: countMap(stat.categorySummary),
  }));

  const monthlyStats = asRecordArray(row.monthly_stats, 'monthly_stats').map((stat) => ({
    month: String(stat.month),
    pageId: page.external_page_id,
    totalPosts: countAsNumber(stat.totalPosts),
    outsideOfficePosts: countAsNumber(stat.outsideOfficePosts),
    weekendPosts: countAsNumber(stat.weekendPosts),
    holidayPosts: countAsNumber(stat.holidayPosts),
    normalWorkdayPosts: countAsNumber(stat.normalWorkdayPosts),
    postTypeSummary: countMap(stat.postTypeSummary),
    categorySummary: countMap(stat.categorySummary),
  }));

  const previousMonthPosts = row.previous_month_posts === null || row.previous_month_posts === undefined
    ? null
    : countAsNumber(row.previous_month_posts);
  const workload = asRecord(row.workload, 'workload');
  const previewPosts = asRecordArray(row.preview_posts, 'preview_posts');

  return {
    preview: {
      reportType,
      page: { pageId: page.external_page_id, name: page.name },
      dateRange: { ...range, timeZone: TIME_ZONE, interval: '[startDate, endDate + 1 day)' },
      overview: { totalPosts, averagePostsPerDay: Number((totalPosts / spanDays).toFixed(2)), spanDays },
      dailyStats,
      monthlyStats,
      postTypeBreakdown: asRecordArray(row.post_type_breakdown, 'post_type_breakdown').map((item) => ({
        type: normalizePostType(item.type),
        count: countAsNumber(item.count),
      })),
      categoryBreakdown: asRecordArray(row.category_breakdown, 'category_breakdown').map((item) => ({
        categoryId: typeof item.categoryId === 'string' ? item.categoryId : null,
        name: item.name,
        count: countAsNumber(item.count),
      })),
      workload: {
        outsideOfficePosts: countAsNumber(workload.outside_office_posts),
        weekendPosts: countAsNumber(workload.weekend_posts),
        holidayPosts: countAsNumber(workload.holiday_posts),
        normalWorkdayPosts: countAsNumber(workload.normal_workday_posts),
      },
      peakDay: dailyStats.reduce<{ date: string; totalPosts: number } | null>((peak, stat) => {
        const current = { date: String(stat.date), totalPosts: Number(stat.totalPosts) };
        return !peak || current.totalPosts > peak.totalPosts ? current : peak;
      }, null),
      previousMonthComparison: reportType === 'monthly'
        ? (() => {
            const [year, month] = range.startDate.slice(0, 7).split('-').map(Number);
            const previousMonth = new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7);
            const previousCount = previousMonthPosts ?? 0;
            return {
              month: previousMonth,
              totalPosts: previousCount,
              difference: totalPosts - previousCount,
              percentageChange: previousCount > 0
                ? Number((((totalPosts - previousCount) / previousCount) * 100).toFixed(1))
                : null,
            };
          })()
        : null,
      posts: previewPosts.map((post) => ({
        ...post,
        pageId: page.external_page_id,
        postType: normalizePostType(post.postType),
        mediaCount: nullableNumber(post.mediaCount, 'preview_posts.mediaCount'),
        likeCount: nullableNumber(post.likeCount, 'preview_posts.likeCount'),
        shareCount: nullableNumber(post.shareCount, 'preview_posts.shareCount'),
        commentCount: nullableNumber(post.commentCount, 'preview_posts.commentCount'),
        keywords: Array.isArray(post.keywords) ? post.keywords : [],
      })),
    },
    meta: {
      source: 'postgresql' as const,
      previewOnly: true as const,
      snapshotSaved: false as const,
      historyIncluded: false as const,
      postListLimit: 50,
      postListCount: previewPosts.length,
      postListTruncated: totalPosts > 50,
    },
  };
}

/** Formats saved report metadata from public.reports; status is derived from result_snapshot presence. */
export function formatSavedReportsResponse(
  row: SavedReportsQueryRow,
  filters: SavedReportsFilters
): SavedReportsPayload {
  if (!Number.isSafeInteger(filters.page) || filters.page < 1 ||
      !Number.isSafeInteger(filters.limit) || filters.limit < 1 || filters.limit > SAVED_REPORTS_MAX_LIMIT) {
    throw new Error('Invalid saved reports pagination filters');
  }
  const totalReports = countAsNumber(row.total_reports);
  const withSnapshot = countAsNumber(row.with_snapshot);
  const withoutSnapshot = countAsNumber(row.without_snapshot);
  if (withSnapshot + withoutSnapshot !== totalReports) {
    throw new Error('Inconsistent saved reports overview counts');
  }
  const filteredTotal = countAsNumber(row.filtered_total);
  if (filteredTotal > totalReports) {
    throw new Error('Filtered saved reports exceed total reports');
  }

  const items = asRecordArray(row.items, 'saved_reports.items').map((item): SavedReportSummary => {
    if (typeof item.id !== 'string' || item.id.trim() === '') {
      throw new Error('Invalid saved report id');
    }
    if (item.title !== null && typeof item.title !== 'string') {
      throw new Error('Invalid saved report title');
    }
    const reportType = assertReportType(item.reportType, 'saved report type');
    const { startDate, endDate } = assertDateRange(item.startDate, item.endDate, 'saved report date range');
    const generatedAt = assertGeneratedAt(item.generatedAt, 'saved report generatedAt');
    if (typeof item.hasSnapshot !== 'boolean') {
      throw new Error('Invalid saved report hasSnapshot');
    }
    const status = assertSavedReportStatus(item.status, item.hasSnapshot, 'saved report status');
    return {
      id: item.id,
      title: item.title,
      reportType,
      startDate,
      endDate,
      generatedAt,
      hasSnapshot: item.hasSnapshot,
      status,
    };
  });
  if (items.length > filters.limit) throw new Error('Saved reports page exceeds limit');
  if (items.length > filteredTotal) throw new Error('Saved reports page exceeds filtered total');

  const totalPages = filteredTotal > 0 ? Math.ceil(filteredTotal / filters.limit) : 0;
  return {
    data: {
      items,
      pagination: {
        page: filters.page,
        limit: filters.limit,
        totalItems: filteredTotal,
        totalPages,
        hasNextPage: filters.page < totalPages,
        hasPreviousPage: filters.page > 1 && totalPages > 0,
      },
      overview: {
        totalReports,
        withSnapshot,
        withoutSnapshot,
      },
    },
    meta: {
      source: 'postgresql',
      timeZone: TIME_ZONE,
      filters: {
        reportType: filters.reportType,
        startDate: filters.startDate,
        endDate: filters.endDate,
        status: filters.status,
      },
    },
  };
}

/** Formats one saved report, including its stored filters and JSON snapshot when present. */
export function formatSavedReportDetail(row: SavedReportDetailQueryRow | undefined | null): SavedReportDetailPayload {
  if (!row) throw new Error('Saved report not found');
  if (typeof row.id !== 'string' || row.id.trim() === '') {
    throw new Error('Invalid saved report id');
  }
  if (row.title !== null && typeof row.title !== 'string') {
    throw new Error('Invalid saved report title');
  }
  const reportType = assertReportType(row.report_type, 'saved report type');
  const { startDate, endDate } = assertDateRange(row.start_date, row.end_date, 'saved report date range');
  const generatedAt = assertGeneratedAt(row.generated_at, 'saved report generatedAt');
  if (typeof row.has_snapshot !== 'boolean') {
    throw new Error('Invalid saved report hasSnapshot');
  }
  const status: SavedReportStatus = row.has_snapshot ? 'snapshot_available' : 'snapshot_missing';
  return {
    id: row.id,
    title: row.title,
    reportType,
    startDate,
    endDate,
    generatedAt,
    hasSnapshot: row.has_snapshot,
    status,
    filters: row.filters ?? null,
    snapshot: row.snapshot ?? null,
  };
}
