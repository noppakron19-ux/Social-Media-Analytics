import { Router, Request, Response } from 'express';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';
import {
  REPORT_TYPES,
  SAVED_REPORT_STATUSES,
  SAVED_REPORTS_DEFAULT_LIMIT,
  SAVED_REPORTS_MAX_LIMIT,
  formatSavedReportDetail,
  formatSavedReportsResponse,
  serializeReportPreview,
  type DateRange,
  type ReportPreviewQueryRow,
  type ReportType,
  type SavedReportDetailQueryRow,
  type SavedReportsFilters,
  type SavedReportsQueryRow,
  type SavedReportStatus,
} from './reportsPayload.js';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const MAX_PAGE_NUMBER = 1_000_000;
const REPORT_LIST_LIMIT = 50;
const TIME_ZONE = 'Asia/Bangkok';

export const reportsRouter = Router();

function badRequest(res: Response, message: string) {
  return res.status(400).json({ success: false, error: { code: 'INVALID_QUERY', message } });
}

function queryValue(req: Request, name: string): string | undefined | null {
  const value = req.query[name];
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : null;
}

function isValidDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function bangkokToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: TIME_ZONE,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function addDays(value: string, days: number): string {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day + days)).toISOString().slice(0, 10);
}

function monthBounds(value: string): DateRange {
  const startDate = `${value.slice(0, 7)}-01`;
  const [year, month] = value.slice(0, 7).split('-').map(Number);
  const endDate = new Date(Date.UTC(year, month, 0)).toISOString().slice(0, 10);
  return { startDate, endDate };
}

function previousMonthStart(value: string): string {
  const [year, month] = value.slice(0, 7).split('-').map(Number);
  return new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 10);
}

function parseReportFilters(req: Request, res: Response): { reportType: ReportType; range: DateRange } | null {
  if (Object.keys(req.query).some((key) => !['startDate', 'endDate', 'reportType'].includes(key))) {
    badRequest(res, 'Only startDate, endDate, and reportType query parameters are supported.');
    return null;
  }

  const startValue = queryValue(req, 'startDate');
  const endValue = queryValue(req, 'endDate');
  const typeValue = queryValue(req, 'reportType');
  if (startValue === null || endValue === null || typeValue === null) {
    badRequest(res, 'Query parameters must have a single value.');
    return null;
  }

  const reportTypeValue = typeValue ?? 'weekly';
  if (!REPORT_TYPES.has(reportTypeValue)) {
    badRequest(res, 'reportType must be daily, weekly, or monthly.');
    return null;
  }
  const reportType = reportTypeValue as ReportType;

  const rawDates = [startValue, endValue].filter((value): value is string => value !== undefined);
  if (rawDates.some((value) => !isValidDate(value))) {
    badRequest(res, 'Dates must be valid YYYY-MM-DD values.');
    return null;
  }

  const today = bangkokToday();
  if (reportType === 'daily') {
    const date = startValue ?? endValue ?? today;
    if (startValue && endValue && startValue !== endValue) {
      badRequest(res, 'Daily reports require startDate and endDate to be the same date.');
      return null;
    }
    return { reportType, range: { startDate: date, endDate: date } };
  }

  if (reportType === 'weekly') {
    const endDate = endValue ?? startValue ?? today;
    const startDate = addDays(endDate, -6);
    if (startValue && startValue !== startDate) {
      badRequest(res, 'Weekly reports must cover seven inclusive dates ending on endDate.');
      return null;
    }
    return { reportType, range: { startDate, endDate } };
  }

  const selectedDate = startValue ?? endValue ?? today;
  const range = monthBounds(selectedDate);
  if ((startValue && startValue.slice(0, 7) !== selectedDate.slice(0, 7)) ||
      (endValue && endValue.slice(0, 7) !== selectedDate.slice(0, 7)) ||
      (startValue && endValue && (startValue !== range.startDate || endValue !== range.endDate))) {
    badRequest(res, 'Monthly reports require dates within one calendar month and, when supplied, its first and last day.');
    return null;
  }
  return { reportType, range };
}

function parsePositiveInteger(raw: string, field: string, max: number): number | null {
  if (!/^\d+$/.test(raw)) return null;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) return null;
  return value;
}

const SAVED_REPORTS_ALLOWED_QUERY_KEYS = ['reportType', 'startDate', 'endDate', 'status', 'page', 'limit'];

function parseSavedReportsFilters(req: Request, res: Response): SavedReportsFilters | null {
  if (Object.keys(req.query).some((key) => !SAVED_REPORTS_ALLOWED_QUERY_KEYS.includes(key))) {
    badRequest(res, 'Only reportType, startDate, endDate, status, page, and limit query parameters are supported.');
    return null;
  }

  const typeValue = queryValue(req, 'reportType');
  const startDate = queryValue(req, 'startDate');
  const endDate = queryValue(req, 'endDate');
  const statusValue = queryValue(req, 'status');
  const pageValue = queryValue(req, 'page');
  const limitValue = queryValue(req, 'limit');
  if (
    typeValue === null ||
    startDate === null ||
    endDate === null ||
    statusValue === null ||
    pageValue === null ||
    limitValue === null
  ) {
    badRequest(res, 'Query parameters must have a single value.');
    return null;
  }

  let reportType: ReportType | null = null;
  if (typeValue !== undefined) {
    if (!REPORT_TYPES.has(typeValue)) {
      badRequest(res, 'reportType must be daily, weekly, or monthly.');
      return null;
    }
    reportType = typeValue as ReportType;
  }

  if ((startDate !== undefined && !isValidDate(startDate)) || (endDate !== undefined && !isValidDate(endDate))) {
    badRequest(res, 'Dates must be valid YYYY-MM-DD values.');
    return null;
  }
  if (startDate !== undefined && endDate !== undefined && startDate > endDate) {
    badRequest(res, 'startDate must not be after endDate.');
    return null;
  }

  let status: SavedReportStatus | null = null;
  if (statusValue !== undefined) {
    if (!SAVED_REPORT_STATUSES.has(statusValue)) {
      badRequest(res, 'status must be snapshot_available or snapshot_missing.');
      return null;
    }
    status = statusValue as SavedReportStatus;
  }

  let page = 1;
  if (pageValue !== undefined) {
    const parsed = parsePositiveInteger(pageValue, 'page', MAX_PAGE_NUMBER);
    if (parsed === null) {
      badRequest(res, `page must be an integer between 1 and ${MAX_PAGE_NUMBER}.`);
      return null;
    }
    page = parsed;
  }

  let limit = SAVED_REPORTS_DEFAULT_LIMIT;
  if (limitValue !== undefined) {
    const parsed = parsePositiveInteger(limitValue, 'limit', SAVED_REPORTS_MAX_LIMIT);
    if (parsed === null) {
      badRequest(res, `limit must be an integer between 1 and ${SAVED_REPORTS_MAX_LIMIT}.`);
      return null;
    }
    limit = parsed;
  }

  return {
    reportType,
    startDate: startDate ?? null,
    endDate: endDate ?? null,
    status,
    page,
    limit,
  };
}

const REPORT_QUERY = `
WITH scoped_posts AS MATERIALIZED (
  SELECT
    p.id,
    p.facebook_post_id,
    p.message,
    p.created_time,
    p.post_type,
    p.permalink_url,
    p.media_url,
    CASE WHEN p.media_url IS NULL OR p.media_url = '' THEN 0 ELSE 1 END AS media_count,
    p.like_count,
    p.share_count,
    p.comment_count,
    w.local_post_date AS report_date,
    w.is_outside_office_hours,
    w.is_weekend,
    w.is_holiday,
    pa.category_id,
    pa.summary,
    pa.keywords,
    pa.analysis_status,
    COALESCE(c.name, 'ยังไม่จัดหมวด') AS category_name
  FROM public.v_post_workload w
  JOIN public.posts p ON p.id = w.id
  LEFT JOIN public.post_analysis pa ON pa.post_id = p.id
  LEFT JOIN public.categories c ON c.id = pa.category_id
  WHERE p.page_id = $1::uuid
    AND p.created_time >= ($2::date::timestamp AT TIME ZONE 'Asia/Bangkok')
    AND p.created_time < ($3::date::timestamp AT TIME ZONE 'Asia/Bangkok')
),
selected_posts AS MATERIALIZED (
  SELECT * FROM scoped_posts WHERE report_date BETWEEN $4::date AND $5::date
),
daily AS (
  SELECT report_date,
    count(*)::text AS total_posts,
    count(*) FILTER (WHERE is_outside_office_hours)::text AS outside_office_posts,
    count(*) FILTER (WHERE is_weekend)::text AS weekend_posts,
    count(*) FILTER (WHERE is_holiday)::text AS holiday_posts,
    count(*) FILTER (WHERE NOT is_outside_office_hours AND NOT is_weekend AND NOT is_holiday)::text AS normal_workday_posts
  FROM selected_posts GROUP BY report_date
),
daily_types AS (
  SELECT report_date, post_type, count(*)::text AS post_count
  FROM selected_posts WHERE post_type IS NOT NULL GROUP BY report_date, post_type
),
daily_categories AS (
  SELECT report_date, category_name, count(*)::text AS post_count
  FROM selected_posts GROUP BY report_date, category_name
),
post_types AS (
  SELECT post_type, count(*)::text AS post_count
  FROM selected_posts WHERE post_type IS NOT NULL GROUP BY post_type
),
categories AS (
  SELECT category_id, category_name, count(*)::text AS post_count
  FROM selected_posts GROUP BY category_id, category_name
),
monthly AS (
  SELECT date_trunc('month', report_date::timestamp)::date AS report_month,
    count(*)::text AS total_posts,
    count(*) FILTER (WHERE is_outside_office_hours)::text AS outside_office_posts,
    count(*) FILTER (WHERE is_weekend)::text AS weekend_posts,
    count(*) FILTER (WHERE is_holiday)::text AS holiday_posts,
    count(*) FILTER (WHERE NOT is_outside_office_hours AND NOT is_weekend AND NOT is_holiday)::text AS normal_workday_posts
  FROM selected_posts GROUP BY date_trunc('month', report_date::timestamp)::date
),
monthly_types AS (
  SELECT date_trunc('month', report_date::timestamp)::date AS report_month, post_type, count(*)::text AS post_count
  FROM selected_posts WHERE post_type IS NOT NULL
  GROUP BY date_trunc('month', report_date::timestamp)::date, post_type
),
monthly_categories AS (
  SELECT date_trunc('month', report_date::timestamp)::date AS report_month, category_name, count(*)::text AS post_count
  FROM selected_posts GROUP BY date_trunc('month', report_date::timestamp)::date, category_name
),
workload AS (
  SELECT
    count(*) FILTER (WHERE is_outside_office_hours)::text AS outside_office_posts,
    count(*) FILTER (WHERE is_weekend)::text AS weekend_posts,
    count(*) FILTER (WHERE is_holiday)::text AS holiday_posts,
    count(*) FILTER (WHERE NOT is_outside_office_hours AND NOT is_weekend AND NOT is_holiday)::text AS normal_workday_posts
  FROM selected_posts
),
numbered_posts AS (
  SELECT selected_posts.*, row_number() OVER (ORDER BY created_time DESC, id DESC) AS row_num
  FROM selected_posts
)
SELECT
  (SELECT count(*)::text FROM selected_posts) AS total_posts,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'date', d.report_date::text,
    'totalPosts', d.total_posts,
    'outsideOfficePosts', d.outside_office_posts,
    'weekendPosts', d.weekend_posts,
    'holidayPosts', d.holiday_posts,
    'normalWorkdayPosts', d.normal_workday_posts,
    'postTypeSummary', COALESCE((SELECT jsonb_object_agg(dt.post_type, dt.post_count) FROM daily_types dt WHERE dt.report_date=d.report_date), '{}'::jsonb),
    'categorySummary', COALESCE((SELECT jsonb_object_agg(dc.category_name, dc.post_count) FROM daily_categories dc WHERE dc.report_date=d.report_date), '{}'::jsonb)
  ) ORDER BY d.report_date) FROM daily d), '[]'::jsonb) AS daily_stats,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'month', to_char(m.report_month, 'YYYY-MM'),
    'totalPosts', m.total_posts,
    'outsideOfficePosts', m.outside_office_posts,
    'weekendPosts', m.weekend_posts,
    'holidayPosts', m.holiday_posts,
    'normalWorkdayPosts', m.normal_workday_posts,
    'postTypeSummary', COALESCE((SELECT jsonb_object_agg(mt.post_type, mt.post_count) FROM monthly_types mt WHERE mt.report_month=m.report_month), '{}'::jsonb),
    'categorySummary', COALESCE((SELECT jsonb_object_agg(mc.category_name, mc.post_count) FROM monthly_categories mc WHERE mc.report_month=m.report_month), '{}'::jsonb)
  ) ORDER BY m.report_month) FROM monthly m), '[]'::jsonb) AS monthly_stats,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('type', post_type, 'count', post_count) ORDER BY post_count::bigint DESC, post_type ASC) FROM post_types), '[]'::jsonb) AS post_type_breakdown,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('categoryId', category_id, 'name', category_name, 'count', post_count) ORDER BY post_count::bigint DESC, category_name ASC) FROM categories), '[]'::jsonb) AS category_breakdown,
  (SELECT to_jsonb(workload) FROM workload) AS workload,
  CASE WHEN $6::boolean THEN (SELECT count(*)::text FROM scoped_posts WHERE report_date BETWEEN $7::date AND ($4::date - 1)) ELSE NULL END AS previous_month_posts,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'id', id::text,
    'postId', facebook_post_id,
    'message', message,
    'postType', post_type,
    'mediaCount', media_count,
    'imageUrl', media_url,
    'permalinkUrl', permalink_url,
    'createdTime', created_time,
    'likeCount', like_count,
    'shareCount', share_count,
    'commentCount', comment_count,
    'categoryId', category_id,
    'category', category_name,
    'aiSummary', summary,
    'keywords', keywords,
    'analysisStatus', analysis_status
  ) ORDER BY created_time DESC, id DESC) FROM numbered_posts WHERE row_num <= $8::int), '[]'::jsonb) AS preview_posts;
`;

const SAVED_REPORTS_QUERY = `
WITH filtered AS (
  SELECT
    r.id,
    r.title,
    r.report_type,
    r.start_date,
    r.end_date,
    r.generated_at,
    (r.result_snapshot IS NOT NULL) AS has_snapshot
  FROM public.reports r
  WHERE ($1::text IS NULL OR r.report_type = $1::text)
    AND ($2::date IS NULL OR r.end_date >= $2::date)
    AND ($3::date IS NULL OR r.start_date <= $3::date)
    AND (
      $4::text IS NULL
      OR ($4::text = 'snapshot_available' AND r.result_snapshot IS NOT NULL)
      OR ($4::text = 'snapshot_missing' AND r.result_snapshot IS NULL)
    )
)
SELECT
  (SELECT count(*)::text FROM public.reports) AS total_reports,
  (SELECT count(*)::text FROM public.reports WHERE result_snapshot IS NOT NULL) AS with_snapshot,
  (SELECT count(*)::text FROM public.reports WHERE result_snapshot IS NULL) AS without_snapshot,
  (SELECT count(*)::text FROM filtered) AS filtered_total,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object(
      'id', p.id::text,
      'title', p.title,
      'reportType', p.report_type,
      'startDate', p.start_date::text,
      'endDate', p.end_date::text,
      'generatedAt', to_char(p.generated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
      'hasSnapshot', p.has_snapshot,
      'status', CASE WHEN p.has_snapshot THEN 'snapshot_available' ELSE 'snapshot_missing' END
    ) ORDER BY p.generated_at DESC, p.id DESC)
    FROM (
      SELECT f.*
      FROM filtered f
      ORDER BY f.generated_at DESC, f.id DESC
      LIMIT $6::int OFFSET $5::int
    ) p
  ), '[]'::jsonb) AS items;
`;

const SAVED_REPORT_DETAIL_QUERY = `
SELECT
  r.id::text AS id,
  r.title,
  r.report_type,
  r.start_date::text AS start_date,
  r.end_date::text AS end_date,
  r.filters,
  r.result_snapshot AS snapshot,
  (r.result_snapshot IS NOT NULL) AS has_snapshot,
  to_char(r.generated_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS generated_at
FROM public.reports r
WHERE r.id::text = $1
LIMIT 1;
`;

reportsRouter.get('/', async (req, res) => {
  const filters = parseReportFilters(req, res);
  if (!filters) return;

  const client = await pool.connect().catch(() => null);
  if (!client) {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Report data is temporarily unavailable.' } });
    return;
  }

  try {
    const pageResult = await client.query<{ id: string; external_page_id: string; name: string; is_active: boolean }>(
      `SELECT id, external_page_id, name, is_active
       FROM public.facebook_pages
       WHERE external_page_id = $1
       LIMIT 1;`,
      [env.trackedFacebookPageId]
    );
    const page = pageResult.rows[0];
    if (!page) {
      res.status(404).json({ success: false, error: { code: 'PAGE_NOT_FOUND', message: 'Tracked Facebook Page was not found.' } });
      return;
    }
    if (!page.is_active) {
      res.status(409).json({ success: false, error: { code: 'PAGE_INACTIVE', message: 'Tracked Facebook Page is inactive.' } });
      return;
    }

    const previousStart = filters.reportType === 'monthly' ? previousMonthStart(filters.range.startDate) : filters.range.startDate;
    const queryResult = await client.query<ReportPreviewQueryRow>(REPORT_QUERY, [
      page.id,
      previousStart,
      addDays(filters.range.endDate, 1),
      filters.range.startDate,
      filters.range.endDate,
      filters.reportType === 'monthly',
      previousStart,
      REPORT_LIST_LIMIT,
    ]);

    res.status(200).json({
      success: true,
      data: serializeReportPreview(queryResult.rows[0], filters.reportType, filters.range, page),
    });
  } catch {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Report data is temporarily unavailable.' } });
  } finally {
    client.release();
  }
});

reportsRouter.get('/saved', async (req, res) => {
  const filters = parseSavedReportsFilters(req, res);
  if (!filters) return;

  try {
    const offset = (filters.page - 1) * filters.limit;
    const queryResult = await pool.query<SavedReportsQueryRow>(SAVED_REPORTS_QUERY, [
      filters.reportType,
      filters.startDate,
      filters.endDate,
      filters.status,
      offset,
      filters.limit,
    ]);
    res.status(200).json({
      success: true,
      ...formatSavedReportsResponse(queryResult.rows[0], filters),
    });
  } catch {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Saved report data is temporarily unavailable.' } });
  }
});

reportsRouter.get('/saved/:id', async (req, res) => {
  const rawId = req.params.id;
  if (typeof rawId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(rawId)) {
    badRequest(res, 'Report id must be a valid identifier.');
    return;
  }

  try {
    const queryResult = await pool.query<SavedReportDetailQueryRow>(SAVED_REPORT_DETAIL_QUERY, [rawId]);
    const row = queryResult.rows[0];
    if (!row) {
      res.status(404).json({ success: false, error: { code: 'REPORT_NOT_FOUND', message: 'Saved report was not found.' } });
      return;
    }
    res.status(200).json({ success: true, data: formatSavedReportDetail(row) });
  } catch {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Saved report data is temporarily unavailable.' } });
  }
});
