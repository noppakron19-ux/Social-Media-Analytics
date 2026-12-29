import type {
  ReportType,
  ReportsApiResponse,
  SavedReportDetailApiResponse,
  SavedReportStatus,
  SavedReportSummaryDto,
  SavedReportsApiResponse,
} from '../types/api';
import { CATEGORY_TAXONOMY } from '../config/categoryTaxonomy';

export interface ReportsApiViewModel {
  preview: Omit<ReportsApiResponse['data']['preview'], 'categoryBreakdown'> & {
    categoryBreakdown: Array<ReportsApiResponse['data']['preview']['categoryBreakdown'][number] & { color: string }>;
  };
  meta: ReportsApiResponse['data']['meta'];
  /**
   * The legacy exportService payload still requires a full FacebookPage model and computed Post fields.
   * Reports use the API-native preview exporters from exportService instead.
   */
  exportCompatibility: {
    canUseExistingExportPayload: false;
    missingPostFields: [];
    pageModelAvailable: false;
    apiPreviewExporterAvailable: true;
  };
}

export interface SavedReportsApiViewModel {
  items: SavedReportSummaryDto[];
  pagination: SavedReportsApiResponse['data']['pagination'];
  overview: SavedReportsApiResponse['data']['overview'];
  meta: SavedReportsApiResponse['meta'];
}

export interface SavedReportDetailApiViewModel {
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

const DEFAULT_CATEGORY_COLOR = '#64748B';
const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const REPORT_TYPES = new Set<ReportType>(['daily', 'weekly', 'monthly']);
const SAVED_REPORT_STATUSES = new Set<SavedReportStatus>(['snapshot_available', 'snapshot_missing']);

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
  const posts = preview.posts.map((post) => {
    assertCount(post.mediaCount, 'posts.mediaCount');
    if (!Array.isArray(post.keywords)) {
      throw new Error('Reports API returned invalid posts.keywords.');
    }
    return { ...post, keywords: [...post.keywords] };
  });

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
      missingPostFields: [],
      pageModelAvailable: false,
      apiPreviewExporterAvailable: true,
    },
  };
}

function assertReportType(value: unknown, field: string): ReportType {
  if (typeof value !== 'string' || !REPORT_TYPES.has(value as ReportType)) {
    throw new Error(`Saved reports API returned an invalid ${field}.`);
  }
  return value as ReportType;
}

function assertSavedReportStatus(value: unknown, hasSnapshot: boolean, field: string): SavedReportStatus {
  const expected: SavedReportStatus = hasSnapshot ? 'snapshot_available' : 'snapshot_missing';
  if (typeof value !== 'string' || !SAVED_REPORT_STATUSES.has(value as SavedReportStatus) || value !== expected) {
    throw new Error(`Saved reports API returned an invalid ${field}.`);
  }
  return value as SavedReportStatus;
}

function assertNonEmptyString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new Error(`Saved reports API returned an invalid ${field}.`);
  }
  return value;
}

function assertGeneratedAt(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim() === '' || !Number.isFinite(Date.parse(value))) {
    throw new Error(`Saved reports API returned an invalid ${field}.`);
  }
  return value;
}

function assertNullableTitle(value: unknown): string | null {
  if (value !== null && typeof value !== 'string') {
    throw new Error('Saved reports API returned an invalid title.');
  }
  return value;
}

function assertPagination(value: SavedReportsApiResponse['data']['pagination'], itemCount: number): SavedReportsApiResponse['data']['pagination'] {
  assertCount(value.page, 'pagination.page');
  assertCount(value.limit, 'pagination.limit');
  assertCount(value.totalItems, 'pagination.totalItems');
  assertCount(value.totalPages, 'pagination.totalPages');
  if (value.page < 1 || value.limit < 1 || value.totalItems < itemCount) {
    throw new Error('Saved reports API returned inconsistent pagination.');
  }
  const expectedTotalPages = value.totalItems === 0 ? 0 : Math.ceil(value.totalItems / value.limit);
  if (value.totalPages !== expectedTotalPages) {
    throw new Error('Saved reports API returned inconsistent pagination totals.');
  }
  if (value.hasNextPage !== (value.page < value.totalPages)) {
    throw new Error('Saved reports API returned inconsistent pagination.hasNextPage.');
  }
  if (value.hasPreviousPage !== (value.page > 1 && value.totalPages > 0)) {
    throw new Error('Saved reports API returned inconsistent pagination.hasPreviousPage.');
  }
  return { ...value };
}

/** Maps the read-only saved report list from public.reports without fabricating rows. */
export function mapSavedReportsApiToViewModel(response: SavedReportsApiResponse): SavedReportsApiViewModel {
  const { data, meta } = response;
  if (!Array.isArray(data.items)) throw new Error('Saved reports API returned an invalid items list.');
  if (!meta || meta.source !== 'postgresql' || meta.timeZone !== 'Asia/Bangkok') {
    throw new Error('Saved reports API returned an unsupported metadata source or timezone.');
  }

  assertCount(data.overview.totalReports, 'overview.totalReports');
  assertCount(data.overview.withSnapshot, 'overview.withSnapshot');
  assertCount(data.overview.withoutSnapshot, 'overview.withoutSnapshot');
  if (data.overview.withSnapshot + data.overview.withoutSnapshot !== data.overview.totalReports) {
    throw new Error('Saved reports API returned inconsistent overview counts.');
  }

  const items = data.items.map((item) => {
    const id = assertNonEmptyString(item.id, 'item.id');
    const title = assertNullableTitle(item.title);
    const reportType = assertReportType(item.reportType, 'item.reportType');
    assertDateOnly(item.startDate, 'item.startDate');
    assertDateOnly(item.endDate, 'item.endDate');
    if (item.startDate > item.endDate) {
      throw new Error('Saved reports API returned a reversed item date range.');
    }
    const generatedAt = assertGeneratedAt(item.generatedAt, 'item.generatedAt');
    if (typeof item.hasSnapshot !== 'boolean') {
      throw new Error('Saved reports API returned an invalid item.hasSnapshot.');
    }
    const status = assertSavedReportStatus(item.status, item.hasSnapshot, 'item.status');
    return { id, title, reportType, startDate: item.startDate, endDate: item.endDate, generatedAt, hasSnapshot: item.hasSnapshot, status };
  });

  const pagination = assertPagination(data.pagination, items.length);
  if (items.length > pagination.limit) {
    throw new Error('Saved reports API returned more items than the page limit.');
  }

  const filters = meta.filters;
  const metaReportType = filters.reportType === null ? null : assertReportType(filters.reportType, 'meta.filters.reportType');
  const metaStatus = filters.status === null ? null : assertSavedReportStatus(filters.status, filters.status === 'snapshot_available', 'meta.filters.status');
  for (const field of ['startDate', 'endDate'] as const) {
    if (filters[field] !== null) assertDateOnly(filters[field], `meta.filters.${field}`);
  }
  if (filters.startDate !== null && filters.endDate !== null && filters.startDate > filters.endDate) {
    throw new Error('Saved reports API returned a reversed filter date range.');
  }

  return {
    items,
    pagination,
    overview: { ...data.overview },
    meta: {
      source: 'postgresql',
      timeZone: 'Asia/Bangkok',
      filters: {
        reportType: metaReportType,
        startDate: filters.startDate,
        endDate: filters.endDate,
        status: metaStatus,
      },
    },
  };
}

/** Maps one saved report detail, preserving stored filters/snapshot exactly as returned. */
export function mapSavedReportDetailApiToViewModel(response: SavedReportDetailApiResponse): SavedReportDetailApiViewModel {
  const data = response.data;
  const id = assertNonEmptyString(data.id, 'detail.id');
  const title = assertNullableTitle(data.title);
  const reportType = assertReportType(data.reportType, 'detail.reportType');
  assertDateOnly(data.startDate, 'detail.startDate');
  assertDateOnly(data.endDate, 'detail.endDate');
  if (data.startDate > data.endDate) {
    throw new Error('Saved report detail API returned a reversed date range.');
  }
  const generatedAt = assertGeneratedAt(data.generatedAt, 'detail.generatedAt');
  if (typeof data.hasSnapshot !== 'boolean') {
    throw new Error('Saved report detail API returned an invalid hasSnapshot.');
  }
  const status = assertSavedReportStatus(data.status, data.hasSnapshot, 'detail.status');
  if (data.hasSnapshot !== (data.snapshot !== null && data.snapshot !== undefined)) {
    throw new Error('Saved report detail API returned an inconsistent snapshot state.');
  }
  return {
    id,
    title,
    reportType,
    startDate: data.startDate,
    endDate: data.endDate,
    generatedAt,
    hasSnapshot: data.hasSnapshot,
    status,
    filters: data.filters ?? null,
    snapshot: data.snapshot ?? null,
  };
}
