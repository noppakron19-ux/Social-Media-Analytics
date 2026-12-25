import { Router, Request, Response } from 'express';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';

const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type TopicsQueryResult = {
  total_posts: string;
  analyzed_total: string;
  analysis_status: Record<string, string>;
  category_summary: Array<Record<string, unknown>>;
  keywords_summary: Array<Record<string, unknown>>;
  monthly_trend: Array<Record<string, unknown>>;
};

export const topicsRouter = Router();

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
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function countAsNumber(value: unknown): number {
  if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error('Invalid aggregate value');
  const count = BigInt(value);
  if (count > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('Aggregate exceeds JSON safe integer range');
  return Number(count);
}

function mapCounts(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value).map(([key, count]) => [key, countAsNumber(count)]));
}

const TOPICS_QUERY = `
WITH scoped_posts AS MATERIALIZED (
  SELECT
    p.id,
    p.created_time,
    p.like_count,
    pa.analysis_status,
    pa.keywords,
    CASE WHEN c.is_active THEN c.id END AS active_category_id,
    CASE WHEN c.is_active THEN c.name END AS active_category_name,
    CASE WHEN c.is_active THEN c.description END AS active_category_description
  FROM public.posts p
  JOIN public.facebook_pages fp ON fp.id = p.page_id
  LEFT JOIN public.post_analysis pa ON pa.post_id = p.id
  LEFT JOIN public.categories c ON c.id = pa.category_id
  WHERE p.page_id = $1::uuid
    AND ($2::date IS NULL OR p.created_time >= ($2::date::timestamp AT TIME ZONE 'Asia/Bangkok'))
    AND ($3::date IS NULL OR p.created_time < (($3::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok'))
    AND ($4::uuid IS NULL OR (pa.category_id = $4::uuid AND c.is_active = true))
),
completed_posts AS (
  SELECT * FROM scoped_posts WHERE analysis_status = 'completed'
),
analysis_totals AS (
  SELECT
    count(*) FILTER (WHERE COALESCE(analysis_status, 'pending') = 'pending')::text AS pending,
    count(*) FILTER (WHERE analysis_status = 'completed')::text AS completed,
    count(*) FILTER (WHERE analysis_status = 'failed')::text AS failed,
    count(*) FILTER (WHERE analysis_status = 'completed')::text AS analyzed_total
  FROM scoped_posts
),
active_categories AS (
  SELECT id, name, description
  FROM public.categories
  WHERE is_active = true
    AND ($4::uuid IS NULL OR id = $4::uuid)
),
category_totals AS (
  SELECT
    active_category_id AS id,
    count(*)::text AS post_count,
    round(avg(like_count))::text AS avg_likes
  FROM scoped_posts
  WHERE active_category_id IS NOT NULL
  GROUP BY active_category_id
),
completed_category_totals AS (
  SELECT active_category_id AS id, count(*)::text AS post_count
  FROM completed_posts
  WHERE active_category_id IS NOT NULL
  GROUP BY active_category_id
),
unclassified_total AS (
  SELECT count(*)::text AS post_count, round(avg(like_count))::text AS avg_likes
  FROM scoped_posts
  WHERE active_category_id IS NULL
),
keyword_per_post AS (
  SELECT DISTINCT
    cp.id AS post_id,
    cp.active_category_id,
    lower(regexp_replace(item.value #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g')) AS keyword
  FROM completed_posts cp
  CROSS JOIN LATERAL jsonb_array_elements(
    CASE WHEN jsonb_typeof(cp.keywords) = 'array' THEN cp.keywords ELSE '[]'::jsonb END
  ) AS item(value)
  WHERE jsonb_typeof(item.value) = 'string'
    AND regexp_replace(item.value #>> '{}', '^[[:space:]]+|[[:space:]]+$', '', 'g') <> ''
),
keyword_totals AS (
  SELECT active_category_id, keyword, count(*)::text AS post_count
  FROM keyword_per_post
  GROUP BY active_category_id, keyword
),
top_category_keywords AS (
  SELECT active_category_id, keyword, post_count,
    row_number() OVER (PARTITION BY active_category_id ORDER BY post_count::bigint DESC, keyword ASC) AS position
  FROM keyword_totals
),
category_summary AS (
  SELECT
    ac.id,
    ac.name,
    ac.description,
    COALESCE(ct.post_count, '0') AS post_count,
    ct.avg_likes,
    COALESCE((
      SELECT jsonb_agg(tck.keyword ORDER BY tck.post_count::bigint DESC, tck.keyword ASC)
      FROM top_category_keywords tck
      WHERE tck.active_category_id = ac.id AND tck.position <= 3
    ), '[]'::jsonb) AS top_keywords
  FROM active_categories ac
  LEFT JOIN category_totals ct ON ct.id = ac.id
  UNION ALL
  SELECT
    NULL::uuid AS id,
    'ยังไม่จัดหมวด'::text AS name,
    NULL::text AS description,
    ut.post_count,
    ut.avg_likes,
    COALESCE((
      SELECT jsonb_agg(tck.keyword ORDER BY tck.post_count::bigint DESC, tck.keyword ASC)
      FROM top_category_keywords tck
      WHERE tck.active_category_id IS NULL AND tck.position <= 3
    ), '[]'::jsonb) AS top_keywords
  FROM unclassified_total ut
  WHERE ut.post_count::bigint > 0 AND $4::uuid IS NULL
),
global_keywords AS (
  SELECT keyword, count(*)::text AS post_count
  FROM keyword_per_post
  GROUP BY keyword
  ORDER BY count(*) DESC, keyword ASC
  LIMIT 20
),
top_categories AS (
  SELECT ac.id, ac.name
  FROM active_categories ac
  LEFT JOIN completed_category_totals cct ON cct.id = ac.id
  ORDER BY COALESCE(cct.post_count, '0')::bigint DESC, ac.name ASC
  LIMIT 5
),
trend_months AS (
  SELECT DISTINCT to_char(created_time AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM') AS month
  FROM completed_posts
),
trend_counts AS (
  SELECT
    to_char(cp.created_time AT TIME ZONE 'Asia/Bangkok', 'YYYY-MM') AS month,
    cp.active_category_id AS category_id,
    count(*)::text AS post_count
  FROM completed_posts cp
  WHERE cp.active_category_id IS NOT NULL
  GROUP BY month, cp.active_category_id
),
trend_series AS (
  SELECT tm.month, tc.id AS category_id, tc.name, COALESCE(cnt.post_count, '0') AS post_count
  FROM trend_months tm
  CROSS JOIN top_categories tc
  LEFT JOIN trend_counts cnt ON cnt.month = tm.month AND cnt.category_id = tc.id
)
SELECT
  (SELECT count(*)::text FROM scoped_posts) AS total_posts,
  at.analyzed_total,
  jsonb_build_object('pending', at.pending, 'completed', at.completed, 'failed', at.failed) AS analysis_status,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object('id', cs.id, 'name', cs.name, 'description', cs.description,
      'count', cs.post_count, 'avgLikes', cs.avg_likes, 'topKeywords', cs.top_keywords)
      ORDER BY cs.post_count::bigint DESC, cs.name ASC)
    FROM category_summary cs
  ), '[]'::jsonb) AS category_summary,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object('keyword', keyword, 'postCount', post_count)
      ORDER BY post_count::bigint DESC, keyword ASC)
    FROM global_keywords
  ), '[]'::jsonb) AS keywords_summary,
  COALESCE((
    SELECT jsonb_agg(jsonb_build_object('month', months.month, 'categories', (
      SELECT COALESCE(jsonb_agg(jsonb_build_object('id', series.category_id, 'name', series.name, 'count', series.post_count)
        ORDER BY series.post_count::bigint DESC, series.name ASC), '[]'::jsonb)
      FROM trend_series series WHERE series.month = months.month
    )) ORDER BY months.month ASC)
    FROM trend_months months
  ), '[]'::jsonb) AS monthly_trend
FROM analysis_totals at;
`;

topicsRouter.get('/', async (req, res) => {
  if (Object.keys(req.query).some((key) => !['startDate', 'endDate', 'categoryId'].includes(key))) {
    sendBadRequest(res, 'Unsupported query parameter.');
    return;
  }

  const startDate = queryValue(req, 'startDate');
  const endDate = queryValue(req, 'endDate');
  const categoryId = queryValue(req, 'categoryId');
  if (startDate === null || endDate === null || categoryId === null) {
    sendBadRequest(res, 'Query parameters must have a single value.');
    return;
  }
  if ((startDate && !validDate(startDate)) || (endDate && !validDate(endDate))) {
    sendBadRequest(res, 'Dates must be valid YYYY-MM-DD values.');
    return;
  }
  if (startDate && endDate && startDate > endDate) {
    sendBadRequest(res, 'startDate must not be after endDate.');
    return;
  }
  if (categoryId && !UUID_PATTERN.test(categoryId)) {
    sendBadRequest(res, 'categoryId must be a valid UUID.');
    return;
  }

  const client = await pool.connect().catch(() => null);
  if (!client) {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Topics data is temporarily unavailable.' } });
    return;
  }

  try {
    const pageResult = await client.query<{ id: string; external_page_id: string; is_active: boolean }>(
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

    const result = await client.query<TopicsQueryResult>(TOPICS_QUERY, [page.id, startDate ?? null, endDate ?? null, categoryId ?? null]);
    const row = result.rows[0];
    const totalPosts = countAsNumber(row.total_posts);
    const analyzedTotal = countAsNumber(row.analyzed_total);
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

    res.status(200).json({
      success: true,
      data: {
        totalPosts,
        analyzedPosts: analyzedTotal,
        categorySummary,
        keywordsSummary: row.keywords_summary.map((keyword) => ({
          keyword: keyword.keyword,
          postCount: countAsNumber(keyword.postCount),
        })),
        analysisStatus: mapCounts(row.analysis_status),
        monthlyTrend: row.monthly_trend.map((month) => ({
          month: month.month,
          categories: Array.isArray(month.categories)
            ? month.categories.map((category) => ({ ...category, count: countAsNumber(category.count) }))
            : [],
        })),
      },
      meta: {
        startDate: startDate ?? null,
        endDate: endDate ?? null,
        categoryId: categoryId ?? null,
        timeZone: 'Asia/Bangkok',
      },
    });
  } catch {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Topics data is temporarily unavailable.' } });
  } finally {
    client.release();
  }
});
