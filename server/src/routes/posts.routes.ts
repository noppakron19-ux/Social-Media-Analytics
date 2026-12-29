import { createHash } from 'node:crypto';
import { Router, Request, Response } from 'express';
import { PoolClient } from 'pg';
import { env } from '../config/env.js';
import { pool } from '../db/pool.js';

const POST_TYPES = new Set(['text', 'photo', 'video', 'reels', 'link', 'shared', 'unknown']);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_PATTERN = /^\d{4}-\d{2}-\d{2}$/;
const CURSOR_TIME_PATTERN = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/;
const MAX_LIMIT = 50;

type SortCursor = {
  v: 1;
  createdTime: string;
  id: string;
  filterHash: string;
};

type PostRow = {
  id: string;
  facebook_post_id: string;
  external_page_id: string;
  page_name: string;
  message: string | null;
  post_type: string | null;
  media_count: number;
  image_url: string | null;
  permalink_url: string | null;
  created_time: string;
  like_count: number | null;
  share_count: number | null;
  comment_count: number | null;
  category_id: string | null;
  category: string | null;
  ai_summary: string | null;
  keywords: unknown;
  analysis_status: string;
  analyzed: boolean;
  updated_at: Date | string;
};

type QueryFilters = {
  search: string | null;
  categoryId: string | null;
  postType: string | null;
  startDate: string | null;
  endDate: string | null;
};

export const postsRouter = Router();

function sendBadRequest(res: Response, message: string) {
  return res.status(400).json({
    success: false,
    error: { code: 'INVALID_QUERY', message },
  });
}

function singleQueryValue(req: Request, name: string): string | undefined | null {
  const value = req.query[name];
  if (value === undefined) return undefined;
  return typeof value === 'string' ? value : null;
}

function isValidDateOnly(value: string): boolean {
  if (!DATE_PATTERN.test(value)) return false;
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function isValidCursorTime(value: string): boolean {
  if (!CURSOR_TIME_PATTERN.test(value) || !Number.isFinite(Date.parse(value))) return false;
  const datePart = value.slice(0, 10);
  const [hour, minute, second] = value.slice(11, 19).split(':').map(Number);
  return isValidDateOnly(datePart) && hour <= 23 && minute <= 59 && second <= 59;
}

function parseFilters(req: Request, res: Response): QueryFilters | null {
  const allowed = new Set(['limit', 'cursor', 'search', 'categoryId', 'postType', 'startDate', 'endDate']);
  if (Object.keys(req.query).some((key) => !allowed.has(key))) {
    sendBadRequest(res, 'Unsupported query parameter.');
    return null;
  }

  const searchValue = singleQueryValue(req, 'search');
  const categoryId = singleQueryValue(req, 'categoryId');
  const postType = singleQueryValue(req, 'postType');
  const startDate = singleQueryValue(req, 'startDate');
  const endDate = singleQueryValue(req, 'endDate');
  if ([searchValue, categoryId, postType, startDate, endDate].some((value) => value === null)) {
    sendBadRequest(res, 'Query parameters must have a single value.');
    return null;
  }

  const search = searchValue?.trim() || null;
  if (search && search.length > 200) {
    sendBadRequest(res, 'search must be at most 200 characters.');
    return null;
  }
  if (categoryId && !UUID_PATTERN.test(categoryId)) {
    sendBadRequest(res, 'categoryId must be a valid UUID.');
    return null;
  }
  if (postType && !POST_TYPES.has(postType)) {
    sendBadRequest(res, 'postType is not supported.');
    return null;
  }
  if ((startDate && !isValidDateOnly(startDate)) || (endDate && !isValidDateOnly(endDate))) {
    sendBadRequest(res, 'Dates must be valid YYYY-MM-DD values.');
    return null;
  }
  if (startDate && endDate && startDate > endDate) {
    sendBadRequest(res, 'startDate must not be after endDate.');
    return null;
  }

  return { search, categoryId: categoryId ?? null, postType: postType ?? null, startDate: startDate ?? null, endDate: endDate ?? null };
}

function parseLimit(req: Request, res: Response): number | null {
  const raw = singleQueryValue(req, 'limit');
  if (raw === null) {
    sendBadRequest(res, 'limit must have a single value.');
    return null;
  }
  if (raw === undefined) return MAX_LIMIT;
  if (!/^\d+$/.test(raw)) {
    sendBadRequest(res, 'limit must be an integer between 1 and 50.');
    return null;
  }
  const limit = Number(raw);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > MAX_LIMIT) {
    sendBadRequest(res, 'limit must be an integer between 1 and 50.');
    return null;
  }
  return limit;
}

function filterHash(filters: QueryFilters): string {
  return createHash('sha256')
    .update(JSON.stringify({ page: env.trackedFacebookPageId, ...filters }))
    .digest('base64url');
}

function encodeCursor(cursor: SortCursor): string {
  return Buffer.from(JSON.stringify(cursor), 'utf8').toString('base64url');
}

function decodeCursor(raw: string | undefined, expectedFilterHash: string): SortCursor | null | false {
  if (raw === undefined) return null;
  if (raw.length > 512 || !/^[A-Za-z0-9_-]+$/.test(raw)) return false;

  try {
    const decoded = Buffer.from(raw, 'base64url').toString('utf8');
    if (Buffer.from(decoded, 'utf8').toString('base64url') !== raw) return false;
    const value: unknown = JSON.parse(decoded);
    if (!value || typeof value !== 'object') return false;
    const cursor = value as Partial<SortCursor>;
    if (
      cursor.v !== 1 ||
      typeof cursor.createdTime !== 'string' ||
      !isValidCursorTime(cursor.createdTime) ||
      typeof cursor.id !== 'string' ||
      !UUID_PATTERN.test(cursor.id) ||
      cursor.filterHash !== expectedFilterHash
    ) return false;
    return cursor as SortCursor;
  } catch {
    return false;
  }
}

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, '\\$&');
}

function keywordsArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string');
}

function serializePost(row: PostRow) {
  return {
    id: row.facebook_post_id,
    postId: row.facebook_post_id,
    pageId: row.external_page_id,
    pageName: row.page_name,
    message: row.message,
    postType: row.post_type,
    mediaCount: row.media_count,
    imageUrl: row.image_url,
    permalinkUrl: row.permalink_url,
    createdTime: row.created_time,
    likeCount: row.like_count,
    shareCount: row.share_count,
    commentCount: row.comment_count,
    categoryId: row.category_id,
    category: row.category,
    aiSummary: row.ai_summary,
    keywords: keywordsArray(row.keywords),
    analyzed: row.analyzed,
    analysisStatus: row.analysis_status,
    updatedAt: row.updated_at instanceof Date ? row.updated_at.toISOString() : row.updated_at,
  };
}

async function fetchPosts(client: PoolClient, pageId: string, limit: number, filters: QueryFilters, cursor: SortCursor | null) {
  const values: unknown[] = [pageId];
  const clauses = ['p.page_id = $1::uuid'];
  const addValue = (value: unknown) => {
    values.push(value);
    return `$${values.length}`;
  };

  if (filters.search) {
    const parameter = addValue(`%${escapeLike(filters.search)}%`);
    clauses.push(`(
      p.facebook_post_id ILIKE ${parameter} ESCAPE E'\\\\' OR
      p.message ILIKE ${parameter} ESCAPE E'\\\\' OR
      pa.summary ILIKE ${parameter} ESCAPE E'\\\\' OR
      pa.keywords::text ILIKE ${parameter} ESCAPE E'\\\\' OR
      fp.name ILIKE ${parameter} ESCAPE E'\\\\'
    )`);
  }
  if (filters.categoryId) clauses.push(`pa.category_id = ${addValue(filters.categoryId)}::uuid`);
  if (filters.postType) clauses.push(`p.post_type = ${addValue(filters.postType)}`);
  if (filters.startDate) clauses.push(`p.created_time >= (${addValue(filters.startDate)}::date::timestamp AT TIME ZONE 'Asia/Bangkok')`);
  if (filters.endDate) clauses.push(`p.created_time < ((${addValue(filters.endDate)}::date + 1)::timestamp AT TIME ZONE 'Asia/Bangkok')`);
  if (cursor) {
    const createdTime = addValue(cursor.createdTime);
    const id = addValue(cursor.id);
    clauses.push(`(p.created_time < ${createdTime}::timestamptz OR (p.created_time = ${createdTime}::timestamptz AND p.id < ${id}::uuid))`);
  }
  const fetchLimit = addValue(limit + 1);

  const result = await client.query<PostRow>(
    `SELECT
       p.id,
       p.facebook_post_id,
       fp.external_page_id,
       fp.name AS page_name,
       p.message,
       p.post_type,
       CASE WHEN p.media_url IS NULL OR p.media_url = '' THEN 0 ELSE 1 END AS media_count,
       p.media_url AS image_url,
       p.permalink_url,
       to_char(p.created_time AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS created_time,
       p.like_count,
       p.share_count,
       p.comment_count,
       pa.category_id,
       c.name AS category,
       pa.summary AS ai_summary,
       pa.keywords,
       COALESCE(pa.analysis_status, 'pending') AS analysis_status,
       COALESCE(pa.analysis_status = 'completed', false) AS analyzed,
       p.updated_at
     FROM public.posts p
     JOIN public.facebook_pages fp ON fp.id = p.page_id
     LEFT JOIN public.post_analysis pa ON pa.post_id = p.id
     LEFT JOIN public.categories c ON c.id = pa.category_id
     WHERE ${clauses.join(' AND ')}
     ORDER BY p.created_time DESC, p.id DESC
     LIMIT ${fetchLimit};`,
    values
  );

  return result.rows;
}

postsRouter.get('/', async (req, res) => {
  const filters = parseFilters(req, res);
  if (!filters) return;
  const limit = parseLimit(req, res);
  if (limit === null) return;

  const rawCursor = singleQueryValue(req, 'cursor');
  if (rawCursor === null) {
    sendBadRequest(res, 'cursor must have a single value.');
    return;
  }
  const cursor = decodeCursor(rawCursor, filterHash(filters));
  if (cursor === false) {
    sendBadRequest(res, 'cursor is invalid or does not match the active filters.');
    return;
  }

  const client = await pool.connect().catch(() => null);
  if (!client) {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Posts are temporarily unavailable.' } });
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

    const rows = await fetchPosts(client, page.id, limit, filters, cursor);
    const hasNextPage = rows.length > limit;
    const pageRows = hasNextPage ? rows.slice(0, limit) : rows;
    const lastRow = pageRows.at(-1);
    const nextCursor = hasNextPage && lastRow
      ? encodeCursor({ v: 1, createdTime: lastRow.created_time, id: lastRow.id, filterHash: filterHash(filters) })
      : null;

    res.status(200).json({
      success: true,
      data: pageRows.map(serializePost),
      pagination: { limit, hasNextPage, nextCursor },
    });
  } catch {
    res.status(503).json({ success: false, error: { code: 'DATABASE_UNAVAILABLE', message: 'Posts are temporarily unavailable.' } });
  } finally {
    client.release();
  }
});
