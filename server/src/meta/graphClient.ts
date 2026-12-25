import type { MetaPostDto } from '../sync/postMapper.js';
import type { SyncConfig } from '../sync/syncConfig.js';

const GRAPH_HOST = 'graph.facebook.com';
export const READ_ONLY_PROBE_FIELDS = 'id,created_time';
export const READ_ONLY_PROBE_LIMIT = 1;
const POST_FIELDS = [
  'id',
  'message',
  'created_time',
  'permalink_url',
  'full_picture',
  'attachments{media_type,type,media,subattachments{media}}',
  'shares',
  'likes.limit(0).summary(true)',
  'comments.limit(0).summary(true)',
].join(',');
const THROTTLING_CODES = new Set([4, 17, 32, 613]);
const MAX_BACKOFF_MS = 2_000;

export type GraphClientConfig = Pick<
  SyncConfig,
  'pageId' | 'graphApiVersion' | 'pageAccessToken' | 'pageSize' | 'maxPages' | 'retryCount'
>;

export interface GraphPageResult {
  posts: MetaPostDto[];
  pagesFetched: number;
  hasMore: boolean;
}

export interface GraphSinglePageResult {
  posts: MetaPostDto[];
  nextContinuationUrl: string | null;
}

export interface GraphReadOnlyProbeResult {
  httpStatus: number;
  posts: MetaPostDto[];
}

export interface GraphClientOptions {
  fetchImpl?: typeof fetch;
  sleep?: (milliseconds: number) => Promise<void>;
  random?: () => number;
  baseBackoffMs?: number;
}

export interface GraphErrorDetails {
  httpStatus: number | null;
  metaCode: number | null;
  metaSubcode: number | null;
  metaType: string | null;
  fbTraceId: string | null;
}

export class GraphClientError extends Error {
  readonly details: GraphErrorDetails;

  constructor(message: string, details: GraphErrorDetails) {
    super(message);
    this.name = 'GraphClientError';
    this.details = details;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeString(value: unknown, maxLength = 240): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  return value.replace(/[\r\n\t]+/g, ' ').slice(0, maxLength);
}

function tokenRedacted(value: string, token: string): string {
  return [token, encodeURIComponent(token), token.replaceAll('%20', '+')]
    .filter(Boolean)
    .reduce((safe, variant) => safe.split(variant).join('[REDACTED]'), value);
}

function sanitizeMetaMessage(value: unknown, token: string): string {
  const message = safeString(value, 240) ?? 'Meta Graph API request failed.';
  return tokenRedacted(message, token);
}

function safeDetails(
  httpStatus: number | null,
  metaError: Record<string, unknown> | null,
  token: string,
  traceId: unknown
): GraphErrorDetails {
  const code = typeof metaError?.code === 'number' && Number.isInteger(metaError.code) ? metaError.code : null;
  const subcode = typeof metaError?.error_subcode === 'number' && Number.isInteger(metaError.error_subcode)
    ? metaError.error_subcode
    : null;
  const rawType = safeString(metaError?.type, 80);
  return {
    httpStatus,
    metaCode: code,
    metaSubcode: subcode,
    metaType: rawType ? tokenRedacted(rawType, token) : null,
    fbTraceId: safeString(traceId, 120)
      ? tokenRedacted(safeString(traceId, 120) as string, token)
      : null,
  };
}

function metaErrorFrom(payload: unknown): Record<string, unknown> | null {
  return isRecord(payload) && isRecord(payload.error) ? payload.error : null;
}

function isRetryableMetaError(error: Record<string, unknown> | null): boolean {
  if (!error) return false;
  if (error.is_transient === true) return true;
  return typeof error.code === 'number' && THROTTLING_CODES.has(error.code);
}

function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === 'AbortError';
}

function graphEndpoint(config: GraphClientConfig): string {
  const url = new URL(`https://${GRAPH_HOST}/${config.graphApiVersion}/${config.pageId}/published_posts`);
  url.searchParams.set('fields', POST_FIELDS);
  url.searchParams.set('limit', String(config.pageSize));
  return url.toString();
}

/** Validate and sanitize a continuation URL before fetching it with the server-only Bearer header. */
function validatedContinuationUrl(raw: unknown, config: GraphClientConfig): URL {
  if (typeof raw !== 'string' || !raw) throw new Error('Meta paging.next is not a valid URL.');
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error('Meta paging.next is not a valid URL.');
  }

  const expectedPath = `/${config.graphApiVersion}/${config.pageId}/published_posts`;
  if (
    url.protocol !== 'https:' ||
    url.hostname !== GRAPH_HOST ||
    url.port !== '' ||
    url.username !== '' ||
    url.password !== '' ||
    url.pathname !== expectedPath ||
    url.hash !== ''
  ) {
    throw new Error('Meta paging.next URL did not match the expected Graph API endpoint.');
  }

  const suppliedToken = url.searchParams.get('access_token');
  if (suppliedToken && suppliedToken !== config.pageAccessToken) {
    throw new Error('Meta paging.next URL contained an unexpected access token.');
  }
  url.searchParams.delete('access_token');
  return url;
}

function isPost(value: unknown): value is MetaPostDto {
  if (!isRecord(value)) return false;
  if ('id' in value && value.id !== null && value.id !== undefined && typeof value.id !== 'string') return false;
  return true;
}

function parsePayload(payload: unknown): { data: MetaPostDto[]; next: unknown } {
  if (!isRecord(payload) || !Array.isArray(payload.data) || !payload.data.every(isPost)) {
    throw new Error('Meta Graph API returned an invalid response structure.');
  }
  if (payload.paging !== undefined && payload.paging !== null && !isRecord(payload.paging)) {
    throw new Error('Meta Graph API returned an invalid paging structure.');
  }
  const paging = isRecord(payload.paging) ? payload.paging : {};
  if (paging.next !== undefined && paging.next !== null && typeof paging.next !== 'string') {
    throw new Error('Meta Graph API returned an invalid continuation URL.');
  }
  return { data: payload.data, next: paging.next ?? null };
}

export class MetaGraphClient {
  private readonly config: GraphClientConfig;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (milliseconds: number) => Promise<void>;
  private readonly random: () => number;
  private readonly baseBackoffMs: number;

  constructor(config: GraphClientConfig, options: GraphClientOptions = {}) {
    this.config = config;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.sleep = options.sleep ?? ((milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)));
    this.random = options.random ?? Math.random;
    this.baseBackoffMs = options.baseBackoffMs ?? 200;
  }

  async fetchPosts(signal?: AbortSignal): Promise<GraphPageResult> {
    const posts: MetaPostDto[] = [];
    let nextUrl: URL | null = new URL(graphEndpoint(this.config));
    let pagesFetched = 0;
    let hasMore = false;

    while (nextUrl && pagesFetched < this.config.maxPages) {
      const page = await this.requestPage(nextUrl, signal);
      posts.push(...page.data);
      pagesFetched += 1;
      if (page.next === null) {
        nextUrl = null;
      } else {
        nextUrl = validatedContinuationUrl(page.next, this.config);
        hasMore = true;
      }
    }

    if (pagesFetched < this.config.maxPages || nextUrl === null) hasMore = false;
    return { posts, pagesFetched, hasMore };
  }

  /** Fetches exactly one page, validating a supplied continuation before any request. */
  async fetchPage(continuationUrl?: string, signal?: AbortSignal): Promise<GraphSinglePageResult> {
    const requestUrl = continuationUrl === undefined
      ? new URL(graphEndpoint(this.config))
      : validatedContinuationUrl(continuationUrl, this.config);
    const page = await this.requestPage(requestUrl, signal);
    const nextContinuationUrl = page.next === null
      ? null
      : validatedContinuationUrl(page.next, this.config).toString();
    return { posts: page.data, nextContinuationUrl };
  }

  /** Fetches the fixed diagnostic page once with no retries, pagination, or continuation exposure. */
  async fetchReadOnlyProbePage(signal?: AbortSignal): Promise<GraphReadOnlyProbeResult> {
    const url = new URL(`https://${GRAPH_HOST}/${this.config.graphApiVersion}/${this.config.pageId}/published_posts`);
    url.searchParams.set('fields', READ_ONLY_PROBE_FIELDS);
    url.searchParams.set('limit', String(READ_ONLY_PROBE_LIMIT));
    const page = await this.requestPage(url, signal, 0);
    return { httpStatus: page.httpStatus, posts: page.data };
  }

  private async requestPage(
    url: URL,
    signal?: AbortSignal,
    retryLimit = this.config.retryCount
  ): Promise<{ data: MetaPostDto[]; next: unknown; httpStatus: number }> {
    const maxRetries = Number.isSafeInteger(retryLimit) && retryLimit > 0 ? retryLimit : 0;
    let attempt = 0;
    while (true) {
      let response: Response;
      try {
        response = await this.fetchImpl(url, {
          method: 'GET',
          redirect: 'manual',
          headers: {
            accept: 'application/json',
            authorization: `Bearer ${this.config.pageAccessToken}`,
          },
          signal,
        });
      } catch (error) {
        if (isAbortError(error)) throw new GraphClientError('Meta Graph API request was cancelled.', safeDetails(null, null, this.config.pageAccessToken, null));
        if (attempt >= maxRetries) {
          throw new GraphClientError('Meta Graph API network request failed after retries.', safeDetails(null, null, this.config.pageAccessToken, null));
        }
        await this.backoff(attempt++);
        continue;
      }

      if (response.status >= 300 && response.status < 400) {
        throw new GraphClientError(
          'Meta Graph API redirect was rejected.',
          safeDetails(response.status, null, this.config.pageAccessToken, response.headers.get('x-fb-trace-id'))
        );
      }

      let payload: unknown;
      try {
        payload = await response.json();
      } catch {
        throw new GraphClientError('Meta Graph API returned malformed JSON.', safeDetails(response.status, null, this.config.pageAccessToken, null));
      }

      if (!response.ok || metaErrorFrom(payload)) {
        const error = metaErrorFrom(payload);
        const details = safeDetails(response.status, error, this.config.pageAccessToken, response.headers.get('x-fb-trace-id'));
        const retryable = response.status >= 500 || isRetryableMetaError(error);
        if (retryable && attempt < maxRetries) {
          await this.backoff(attempt++);
          continue;
        }
        throw new GraphClientError(sanitizeMetaMessage(error?.message, this.config.pageAccessToken), details);
      }

      try {
        const parsed = parsePayload(payload);
        return { ...parsed, httpStatus: response.status };
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Meta Graph API returned an invalid response structure.';
        throw new GraphClientError(tokenRedacted(message, this.config.pageAccessToken), safeDetails(response.status, null, this.config.pageAccessToken, response.headers.get('x-fb-trace-id')));
      }
    }
  }

  private async backoff(attempt: number): Promise<void> {
    const exponential = Math.min(MAX_BACKOFF_MS, this.baseBackoffMs * 2 ** attempt);
    const jitter = Math.floor(this.random() * Math.max(1, exponential * 0.25));
    await this.sleep(Math.min(MAX_BACKOFF_MS, exponential + jitter));
  }
}

export function createMetaGraphClient(config: GraphClientConfig, options?: GraphClientOptions): MetaGraphClient {
  return new MetaGraphClient(config, options);
}
