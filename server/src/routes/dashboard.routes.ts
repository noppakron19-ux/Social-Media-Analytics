import { Router, Request, Response } from 'express';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const POST_TYPES = new Set(['text', 'photo', 'video', 'reels', 'link', 'shared', 'unknown']);
const WORKLOAD_SLOTS = [
  { key: '06-09', label: '06:00-08:59' },
  { key: '09-12', label: '09:00-11:59' },
  { key: '12-15', label: '12:00-14:59' },
  { key: '15-18', label: '15:00-17:59' },
  { key: '18-21', label: '18:00-20:59' },
  { key: '21-06', label: '21:00-05:59' },
] as const;

type DashboardFilters = { startDate: string; endDate: string };
type DashboardQueryResult = {
  overview: Record<string, unknown>;
  daily_stats: Array<Record<string, unknown>>;
  monthly_stats: Array<Record<string, unknown>>;
  post_type_breakdown: Array<Record<string, unknown>>;
  category_breakdown: Array<Record<string, unknown>>;
  workload_stats: Array<Record<string, unknown>>;
};

export const dashboardRouter = Router();

function sendBadRequest(res: Response, message: string) {
  return res.status(400).json({ success: false, error: { code: 'INVALID_QUERY', message } });
}

function queryValue(req: Request, name: string): string | undefined | null {
  const value = req.query[name];
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : null;
}

function validDate(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const parsed = new Date(Date.UTC(year, month - 1, day));
  return parsed.getUTCFullYear() === year && parsed.getUTCMonth() === month - 1 && parsed.getUTCDate() === day;
}

function bangkokToday(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Bangkok',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date());
  const value = Object.fromEntries(parts.map(({ type, value }) => [type, value]));
  return `${value.year}-${value.month}-${value.day}`;
}

function addDays(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const result = new Date(Date.UTC(year, month - 1, day + days));
  return result.toISOString().slice(0, 10);
}

function defaultRange(): DashboardFilters {
  const endDate = bangkokToday();
  const [year, month, day] = endDate.split('-').map(Number);
  const startDate = new Date(Date.UTC(year - 1, month - 1, day)).toISOString().slice(0, 10);
  return { startDate, endDate };
}

function parseFilters(req: Request, res: Response): DashboardFilters | null {
  if (Object.keys(req.query).some((key) => key !== 'startDate' && key !== 'endDate')) {
    sendBadRequest(res, 'Only startDate and endDate query parameters are supported.');
    return null;
  }

  const startValue = queryValue(req, 'startDate');
  const endValue = queryValue(req, 'endDate');
  if (startValue === null || endValue === null) {
    sendBadRequest(res, 'Date parameters must have a single value.');
    return null;
  }

  const defaults = defaultRange();
  const startDate = startValue ?? defaults.startDate;
  const endDate = endValue ?? defaults.endDate;
  if (!validDate(startDate) || !validDate(endDate)) {
    sendBadRequest(res, 'Dates must be valid YYYY-MM-DD values.');
    return null;
  }
  if (startDate > endDate) {
    sendBadRequest(res, 'startDate must not be after endDate.');
    return null;
  }
  return { startDate, endDate };
}

function countAsNumber(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) {
    throw new Error('Invalid aggregate value');
  }
  const parsed = BigInt(value);
  if (parsed > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Aggregate exceeds JSON safe integer range');
  return Number(parsed);
}

function numericMap(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(
    Object.entries(value).map(([key, count]) => [key, countAsNumber(count)])
  );
}

function mapDaily(row: Record<string, unknown>, pageId: string) {
  return {
    pageId,
    date: row.reportDate,
    totalPosts: countAsNumber(row.totalPosts),
    outsideOfficePosts: countAsNumber(row.outsideOfficePosts),
    weekendPosts: countAsNumber(row.weekendPosts),
    holidayPosts: countAsNumber(row.holidayPosts),
    normalWorkdayPosts: countAsNumber(row.normalWorkdayPosts),
    postTypeSummary: numericMap(row.postTypeSummary),
    categorySummary: numericMap(row.categorySummary),
  };
}

function mapMonthly(row: Record<string, unknown>, pageId: string) {
  return {
    pageId,
    month: row.reportMonth,
    totalPosts: countAsNumber(row.totalPosts),
    outsideOfficePosts: countAsNumber(row.outsideOfficePosts),
    weekendPosts: countAsNumber(row.weekendPosts),
    holidayPosts: countAsNumber(row.holidayPosts),
    normalWorkdayPosts: countAsNumber(row.normalWorkdayPosts),
    postTypeSummary: numericMap(row.postTypeSummary),
    categorySummary: numericMap(row.categorySummary),
  };
}

const DASHBOARD_QUERY = `
WITH page_scope AS MATERIALIZED (
  SELECT
    w.id,
    w.local_post_date AS report_date,
    w.local_created_time,
    w.is_outside_office_hours,
    w.is_weekend,
    w.is_holiday,
    p.post_type,
    COALESCE(c.name, 'ยังไม่จัดหมวด') AS category_name
  FROM public.v_post_workload w
  JOIN public.posts p ON p.id = w.id
  LEFT JOIN public.post_analysis pa ON pa.post_id = p.id
  LEFT JOIN public.categories c ON c.id = pa.category_id
  WHERE p.page_id = $1::uuid
    AND p.created_time >= ($2::date::timestamp AT TIME ZONE 'Asia/Bangkok')
    AND p.created_time < ($3::date::timestamp AT TIME ZONE 'Asia/Bangkok')
),
selected_posts AS (
  SELECT * FROM page_scope WHERE report_date BETWEEN $4::date AND $5::date
),
daily AS (
  SELECT
    report_date,
    count(*)::text AS total_posts,
    count(*) FILTER (WHERE is_outside_office_hours)::text AS outside_office_posts,
    count(*) FILTER (WHERE is_weekend)::text AS weekend_posts,
    count(*) FILTER (WHERE is_holiday)::text AS holiday_posts,
    count(*) FILTER (WHERE NOT is_outside_office_hours AND NOT is_weekend AND NOT is_holiday)::text AS normal_workday_posts
  FROM selected_posts
  GROUP BY report_date
),
daily_types AS (
  SELECT report_date, post_type, count(*)::text AS post_count
  FROM selected_posts
  WHERE post_type IS NOT NULL
  GROUP BY report_date, post_type
),
daily_categories AS (
  SELECT report_date, category_name, count(*)::text AS post_count
  FROM selected_posts
  GROUP BY report_date, category_name
),
monthly AS (
  SELECT
    date_trunc('month', report_date::timestamp)::date AS report_month,
    count(*)::text AS total_posts,
    count(*) FILTER (WHERE is_outside_office_hours)::text AS outside_office_posts,
    count(*) FILTER (WHERE is_weekend)::text AS weekend_posts,
    count(*) FILTER (WHERE is_holiday)::text AS holiday_posts,
    count(*) FILTER (WHERE NOT is_outside_office_hours AND NOT is_weekend AND NOT is_holiday)::text AS normal_workday_posts
  FROM page_scope
  WHERE report_date >= $6::date AND report_date < $7::date
  GROUP BY date_trunc('month', report_date::timestamp)::date
),
monthly_types AS (
  SELECT date_trunc('month', report_date::timestamp)::date AS report_month, post_type, count(*)::text AS post_count
  FROM page_scope
  WHERE report_date >= $6::date AND report_date < $7::date AND post_type IS NOT NULL
  GROUP BY date_trunc('month', report_date::timestamp)::date, post_type
),
monthly_categories AS (
  SELECT date_trunc('month', report_date::timestamp)::date AS report_month, category_name, count(*)::text AS post_count
  FROM page_scope
  WHERE report_date >= $6::date AND report_date < $7::date
  GROUP BY date_trunc('month', report_date::timestamp)::date, category_name
),
recent_posts AS (
  SELECT w.local_post_date AS report_date, p.post_type
  FROM public.v_post_workload w
  JOIN public.posts p ON p.id = w.id
  WHERE p.page_id = $1::uuid
    AND p.created_time >= ($8::date::timestamp AT TIME ZONE 'Asia/Bangkok')
    AND p.created_time < ($9::date::timestamp AT TIME ZONE 'Asia/Bangkok')
),
post_types AS (
  SELECT post_type, count(*)::text AS post_count
  FROM selected_posts
  WHERE post_type IS NOT NULL
  GROUP BY post_type
),
categories AS (
  SELECT category_name, count(*)::text AS post_count
  FROM selected_posts
  GROUP BY category_name
),
workload AS (
  SELECT
    CASE
      WHEN extract(hour FROM local_created_time) >= 6 AND extract(hour FROM local_created_time) < 9 THEN '06-09'
      WHEN extract(hour FROM local_created_time) >= 9 AND extract(hour FROM local_created_time) < 12 THEN '09-12'
      WHEN extract(hour FROM local_created_time) >= 12 AND extract(hour FROM local_created_time) < 15 THEN '12-15'
      WHEN extract(hour FROM local_created_time) >= 15 AND extract(hour FROM local_created_time) < 18 THEN '15-18'
      WHEN extract(hour FROM local_created_time) >= 18 AND extract(hour FROM local_created_time) < 21 THEN '18-21'
      ELSE '21-06'
    END AS slot_key,
    count(*)::text AS post_count
  FROM selected_posts
  GROUP BY slot_key
)
SELECT
  (SELECT jsonb_build_object(
    'totalPosts', count(*) FILTER (WHERE report_date BETWEEN $4::date AND $5::date)::text,
    'outsideOfficePosts', count(*) FILTER (WHERE report_date BETWEEN $4::date AND $5::date AND is_outside_office_hours)::text,
    'weekendPosts', count(*) FILTER (WHERE report_date BETWEEN $4::date AND $5::date AND is_weekend)::text,
    'holidayPosts', count(*) FILTER (WHERE report_date BETWEEN $4::date AND $5::date AND is_holiday)::text,
    'normalWorkdayPosts', count(*) FILTER (WHERE report_date BETWEEN $4::date AND $5::date AND NOT is_outside_office_hours AND NOT is_weekend AND NOT is_holiday)::text
  ) FROM page_scope) AS overview,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'reportDate', d.report_date::text,
    'totalPosts', d.total_posts,
    'outsideOfficePosts', d.outside_office_posts,
    'weekendPosts', d.weekend_posts,
    'holidayPosts', d.holiday_posts,
    'normalWorkdayPosts', d.normal_workday_posts,
    'postTypeSummary', COALESCE((SELECT jsonb_object_agg(dt.post_type, dt.post_count) FROM daily_types dt WHERE dt.report_date = d.report_date), '{}'::jsonb),
    'categorySummary', COALESCE((SELECT jsonb_object_agg(dc.category_name, dc.post_count) FROM daily_categories dc WHERE dc.report_date = d.report_date), '{}'::jsonb)
  ) ORDER BY d.report_date) FROM daily d), '[]'::jsonb) AS daily_stats,
  COALESCE((SELECT jsonb_agg(jsonb_build_object(
    'reportMonth', to_char(m.report_month, 'YYYY-MM'),
    'totalPosts', m.total_posts,
    'outsideOfficePosts', m.outside_office_posts,
    'weekendPosts', m.weekend_posts,
    'holidayPosts', m.holiday_posts,
    'normalWorkdayPosts', m.normal_workday_posts,
    'postTypeSummary', COALESCE((SELECT jsonb_object_agg(mt.post_type, mt.post_count) FROM monthly_types mt WHERE mt.report_month = m.report_month), '{}'::jsonb),
    'categorySummary', COALESCE((SELECT jsonb_object_agg(mc.category_name, mc.post_count) FROM monthly_categories mc WHERE mc.report_month = m.report_month), '{}'::jsonb)
  ) ORDER BY m.report_month) FROM monthly m), '[]'::jsonb) AS monthly_stats,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('type', post_type, 'count', post_count) ORDER BY post_count::bigint DESC, post_type ASC) FROM post_types), '[]'::jsonb) AS post_type_breakdown,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('name', category_name, 'count', post_count) ORDER BY post_count::bigint DESC, category_name ASC) FROM categories), '[]'::jsonb) AS category_breakdown,
  COALESCE((SELECT jsonb_agg(jsonb_build_object('key', slot_key, 'count', post_count) ORDER BY CASE slot_key WHEN '06-09' THEN 1 WHEN '09-12' THEN 2 WHEN '12-15' THEN 3 WHEN '15-18' THEN 4 WHEN '18-21' THEN 5 ELSE 6 END) FROM workload), '[]'::jsonb) AS workload_stats,
  (SELECT count(*) FILTER (WHERE report_date = $10::date)::text FROM recent_posts) AS today_posts,
  (SELECT count(*) FILTER (WHERE report_date BETWEEN $11::date AND $10::date)::text FROM recent_posts) AS week_posts;
`;

function serializeDashboard(row: DashboardQueryResult & { today_posts: string; week_posts: string }, pageId: string, filters: DashboardFilters) {
  const totalPosts = countAsNumber(row.overview.totalPosts);
  const spanDays = Math.floor((Date.parse(`${filters.endDate}T00:00:00Z`) - Date.parse(`${filters.startDate}T00:00:00Z`)) / 86_400_000) + 1;
  return {
    overview: {
      ...Object.fromEntries(Object.entries(row.overview).map(([key, value]) => [key, countAsNumber(value)])),
      todayPosts: countAsNumber(row.today_posts),
      weekPosts: countAsNumber(row.week_posts),
      averagePostsPerDay: Number((totalPosts / spanDays).toFixed(2)),
      spanDays,
    },
    dailyStats: row.daily_stats.map((stat) => mapDaily(stat, pageId)),
    monthlyStats: row.monthly_stats.map((stat) => mapMonthly(stat, pageId)),
    postTypeBreakdown: row.post_type_breakdown.map((item) => ({ type: item.type, count: countAsNumber(item.count) })),
    categoryBreakdown: row.category_breakdown.map((item) => ({ name: item.name, count: countAsNumber(item.count) })),
    workloadStats: row.workload_stats.map((item) => {
      const slot = WORKLOAD_SLOTS.find(({ key }) => key === item.key);
      return { key: item.key, label: slot?.label ?? String(item.key), count: countAsNumber(item.count) };
    }),
  };
}

dashboardRouter.get('/', async (req, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;

  const pageClient = await pool.connect().catch(() => null);
  if (!pageClient) {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Dashboard data is temporarily unavailable.' } });
    return;
  }

  try {
    const pageResult = await pageClient.query<{ id: string; external_page_id: string; is_active: boolean }>(
      `SELECT id, external_page_id, is_active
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

    const today = bangkokToday();
    const weekStart = addDays(today, -6);
    const monthStart = `${filters.startDate.slice(0, 7)}-01`;
    const [endYear, endMonth] = filters.endDate.slice(0, 7).split('-').map(Number);
    const monthEndExclusive = new Date(Date.UTC(endYear, endMonth, 1)).toISOString().slice(0, 10);
    const lowerDate = [monthStart, weekStart].sort()[0];
    const upperDateExclusive = [monthEndExclusive, addDays(today, 1)].sort().at(-1)!;

    const queryResult = await pageClient.query<DashboardQueryResult & { today_posts: string; week_posts: string }>(
      DASHBOARD_QUERY,
      [
        page.id,
        lowerDate,
        upperDateExclusive,
        filters.startDate,
        filters.endDate,
        monthStart,
        monthEndExclusive,
        weekStart,
        addDays(today, 1),
        today,
        weekStart,
      ]
    );

    res.status(200).json({
      success: true,
      data: serializeDashboard(queryResult.rows[0], page.external_page_id, filters),
      meta: { startDate: filters.startDate, endDate: filters.endDate, timeZone: 'Asia/Bangkok' },
    });
  } catch {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Dashboard data is temporarily unavailable.' } });
  } finally {
    pageClient.release();
  }
});
