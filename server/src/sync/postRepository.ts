import { normalizeOptionalHttpsUrl, type IngestedPostType, type PostIngestionInput } from './postMapper.ts';

const MAX_BATCH_SIZE = 100;
const MAX_INTEGER = 2_147_483_647;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const POST_TYPES = new Set<IngestedPostType>(['text', 'photo', 'video', 'reels', 'link', 'shared', 'unknown']);

interface QueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number | null;
}

export interface PostRepositoryClient {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<QueryResult<Row>>;
  release(): void;
}

export interface PostRepositoryPool {
  connect(): Promise<PostRepositoryClient>;
}

export interface PostPersistenceResult {
  insertedCount: number;
  updatedCount: number;
  unchangedCount: number;
  failedCount: number;
  duplicateInputCount: number;
  notAttemptedCount: number;
  errors: Array<{ code: 'INVALID_POST_INPUT' | 'PAGE_INTEGRITY_ERROR' | 'BATCH_ROLLED_BACK'; count: number }>;
}

export class PostRepositoryError extends Error {
  readonly code: 'PAGE_INTEGRITY_ERROR' | 'BATCH_ROLLED_BACK';
  readonly failedCount: number;

  constructor(code: PostRepositoryError['code'], failedCount: number) {
    super(code);
    this.name = 'PostRepositoryError';
    this.code = code;
    this.failedCount = failedCount;
  }
}

type NormalizedPost = PostIngestionInput;

function isValidTimestamp(value: unknown): value is string {
  return typeof value === 'string' &&
    /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})$/i.test(value) &&
    Number.isFinite(Date.parse(value));
}

function optionalString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

function optionalCount(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 && value <= MAX_INTEGER
    ? value
    : null;
}

function normalizePost(post: PostIngestionInput): NormalizedPost | null {
  if (
    !post ||
    typeof post.facebook_post_id !== 'string' ||
    !post.facebook_post_id.trim() ||
    post.facebook_post_id !== post.facebook_post_id.trim() ||
    post.facebook_post_id.length > 150 ||
    typeof post.page_id !== 'string' ||
    !UUID_PATTERN.test(post.page_id) ||
    !isValidTimestamp(post.created_time)
  ) return null;

  const postType = typeof post.post_type === 'string' && POST_TYPES.has(post.post_type as IngestedPostType)
    ? post.post_type as IngestedPostType
    : null;
  return {
    facebook_post_id: post.facebook_post_id,
    page_id: post.page_id,
    message: optionalString(post.message),
    created_time: new Date(Date.parse(post.created_time)).toISOString(),
    post_type: postType,
    permalink_url: normalizeOptionalHttpsUrl(post.permalink_url),
    media_url: normalizeOptionalHttpsUrl(post.media_url),
    like_count: optionalCount(post.like_count),
    share_count: optionalCount(post.share_count),
    comment_count: optionalCount(post.comment_count),
  };
}

function deduplicate(posts: readonly PostIngestionInput[]): { posts: NormalizedPost[]; duplicates: number; invalid: number } {
  const byId = new Map<string, NormalizedPost>();
  let duplicates = 0;
  let invalid = 0;
  for (const candidate of posts) {
    const normalized = normalizePost(candidate);
    if (!normalized) {
      invalid += 1;
      continue;
    }
    if (byId.has(normalized.facebook_post_id)) duplicates += 1;
    byId.set(normalized.facebook_post_id, normalized);
  }
  return { posts: [...byId.values()], duplicates, invalid };
}

function chunks<T>(values: readonly T[], size: number): T[][] {
  const result: T[][] = [];
  for (let index = 0; index < values.length; index += size) result.push(values.slice(index, index + size));
  return result;
}

function placeholders(row: number, width: number): string {
  const start = row * width + 1;
  const casts = ['uuid', 'varchar(150)', 'text', 'timestamptz', 'varchar(50)', 'text', 'text', 'integer', 'integer', 'integer', 'timestamptz'];
  return `(${Array.from({ length: width }, (_, index) => `$${start + index}::${casts[index]}`).join(', ')})`;
}

function postValues(post: NormalizedPost, runTimestamp: string): unknown[] {
  return [
    post.page_id,
    post.facebook_post_id,
    post.message,
    post.created_time,
    post.post_type,
    post.permalink_url,
    post.media_url,
    post.like_count,
    post.share_count,
    post.comment_count,
    runTimestamp,
  ];
}

export class PostRepository {
  private readonly batchSize: number;
  private readonly database: PostRepositoryPool;

  constructor(database: PostRepositoryPool, batchSize = MAX_BATCH_SIZE) {
    if (!Number.isSafeInteger(batchSize) || batchSize < 1 || batchSize > MAX_BATCH_SIZE) {
      throw new Error(`batchSize must be between 1 and ${MAX_BATCH_SIZE}.`);
    }
    this.database = database;
    this.batchSize = batchSize;
  }

  async persistPosts(
    posts: readonly PostIngestionInput[],
    runTimestamp = new Date().toISOString(),
    transactionClient?: PostRepositoryClient
  ): Promise<PostPersistenceResult> {
    if (!isValidTimestamp(runTimestamp)) throw new Error('runTimestamp must be timezone-aware and valid.');
    const deduped = deduplicate(posts);
    const result: PostPersistenceResult = {
      insertedCount: 0,
      updatedCount: 0,
      unchangedCount: 0,
      failedCount: deduped.invalid,
      duplicateInputCount: deduped.duplicates,
      notAttemptedCount: 0,
      errors: deduped.invalid ? [{ code: 'INVALID_POST_INPUT', count: deduped.invalid }] : [],
    };

    const postBatches = chunks(deduped.posts, this.batchSize);
    for (let batchIndex = 0; batchIndex < postBatches.length; batchIndex += 1) {
      const batch = postBatches[batchIndex];
      try {
        const batchResult = await this.persistBatch(batch, runTimestamp, transactionClient);
        result.insertedCount += batchResult.inserted;
        result.updatedCount += batchResult.updated;
        result.unchangedCount += batchResult.unchanged;
      } catch (error) {
        const code = error instanceof PostRepositoryError ? error.code : 'BATCH_ROLLED_BACK';
        result.failedCount += batch.length;
        result.errors.push({ code, count: batch.length });
        result.notAttemptedCount += postBatches.slice(batchIndex + 1).reduce((count, remaining) => count + remaining.length, 0);
        break;
      }
    }
    return result;
  }

  private async persistBatch(
    posts: readonly NormalizedPost[],
    runTimestamp: string,
    transactionClient?: PostRepositoryClient
  ): Promise<{ inserted: number; updated: number; unchanged: number }> {
    const client = transactionClient ?? await this.database.connect();
    const ownsTransaction = transactionClient === undefined;
    let transactionStarted = false;
    try {
      if (ownsTransaction) {
        await client.query('BEGIN');
        transactionStarted = true;
      }

      const insertValues = posts.flatMap((post) => postValues(post, runTimestamp));
      const insertRows = posts.map((_, index) => {
        const base = index * 11;
        return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5}, $${base + 6}, $${base + 7}, $${base + 8}, $${base + 9}, $${base + 10}, $${base + 11}, $${base + 11})`;
      }).join(', ');
      const insertedResult = await client.query<{ facebook_post_id: string }>(
        `INSERT INTO public.posts (
           page_id, facebook_post_id, message, created_time, post_type,
           permalink_url, media_url, like_count, share_count, comment_count, synced_at, updated_at
         ) VALUES ${insertRows}
         ON CONFLICT (facebook_post_id) DO NOTHING
         RETURNING facebook_post_id;`,
        insertValues
      );
      const insertedIds = new Set(insertedResult.rows.map((row) => row.facebook_post_id));
      const remaining = posts.filter((post) => !insertedIds.has(post.facebook_post_id));

      let updatedIds = new Set<string>();
      if (remaining.length) {
        const updateValues = remaining.flatMap((post) => postValues(post, runTimestamp));
        const updateRows = remaining.map((_, index) => placeholders(index, 11)).join(', ');
        const updateResult = await client.query<{ facebook_post_id: string }>(
          `WITH incoming (
             page_id, facebook_post_id, message, created_time, post_type,
             permalink_url, media_url, like_count, share_count, comment_count, run_timestamp
           ) AS (VALUES ${updateRows})
           UPDATE public.posts AS p
           SET message = COALESCE(i.message, p.message),
               created_time = i.created_time,
               post_type = COALESCE(i.post_type, p.post_type),
               permalink_url = COALESCE(i.permalink_url, p.permalink_url),
               media_url = COALESCE(i.media_url, p.media_url),
               like_count = COALESCE(i.like_count, p.like_count),
               share_count = COALESCE(i.share_count, p.share_count),
               comment_count = COALESCE(i.comment_count, p.comment_count),
               synced_at = i.run_timestamp,
               updated_at = i.run_timestamp
           FROM incoming AS i
           WHERE p.facebook_post_id = i.facebook_post_id
             AND p.page_id = i.page_id
             AND (
               p.message IS DISTINCT FROM COALESCE(i.message, p.message) OR
               p.created_time IS DISTINCT FROM i.created_time OR
               p.post_type IS DISTINCT FROM COALESCE(i.post_type, p.post_type) OR
               p.permalink_url IS DISTINCT FROM COALESCE(i.permalink_url, p.permalink_url) OR
               p.media_url IS DISTINCT FROM COALESCE(i.media_url, p.media_url) OR
               p.like_count IS DISTINCT FROM COALESCE(i.like_count, p.like_count) OR
               p.share_count IS DISTINCT FROM COALESCE(i.share_count, p.share_count) OR
               p.comment_count IS DISTINCT FROM COALESCE(i.comment_count, p.comment_count)
             )
           RETURNING p.facebook_post_id;`,
          updateValues
        );
        updatedIds = new Set(updateResult.rows.map((row) => row.facebook_post_id));
      }

      const unresolved = remaining.filter((post) => !updatedIds.has(post.facebook_post_id));
      let unchanged = 0;
      if (unresolved.length) {
        const existingResult = await client.query<{ facebook_post_id: string; page_id: string }>(
          `SELECT facebook_post_id, page_id
           FROM public.posts
           WHERE facebook_post_id = ANY($1::varchar[]);`,
          [unresolved.map((post) => post.facebook_post_id)]
        );
        const existingById = new Map(existingResult.rows.map((row) => [row.facebook_post_id, row.page_id]));
        const hasMismatch = unresolved.some((post) => {
          const existingPageId = existingById.get(post.facebook_post_id);
          return existingPageId !== undefined && existingPageId !== post.page_id;
        });
        const hasMissing = unresolved.some((post) => !existingById.has(post.facebook_post_id));
        if (hasMismatch) throw new PostRepositoryError('PAGE_INTEGRITY_ERROR', posts.length);
        if (hasMissing) throw new PostRepositoryError('BATCH_ROLLED_BACK', posts.length);
        unchanged = unresolved.length;
      }

      if (ownsTransaction) {
        await client.query('COMMIT');
        transactionStarted = false;
      }
      return { inserted: insertedIds.size, updated: updatedIds.size, unchanged };
    } catch (error) {
      if (ownsTransaction && transactionStarted) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Preserve the safe, content-free failure classification below.
        }
      }
      if (error instanceof PostRepositoryError) throw error;
      throw new PostRepositoryError('BATCH_ROLLED_BACK', posts.length);
    } finally {
      if (ownsTransaction) client.release();
    }
  }
}

/** Lazily wires the repository to the shared application PostgreSQL pool. */
export async function createPostRepository(): Promise<PostRepository> {
  const { pool } = await import('../db/pool.js');
  return new PostRepository(pool);
}
