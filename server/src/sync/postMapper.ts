export const POST_TYPES = ['text', 'photo', 'video', 'reels', 'link', 'shared', 'unknown'] as const;
export type IngestedPostType = (typeof POST_TYPES)[number];

export interface MetaAttachmentDto {
  media_type?: unknown;
  type?: unknown;
  media?: unknown;
  subattachments?: unknown;
}

export interface MetaPostDto {
  id?: unknown;
  message?: unknown;
  created_time?: unknown;
  permalink_url?: unknown;
  full_picture?: unknown;
  attachments?: unknown;
  shares?: unknown;
  likes?: unknown;
  comments?: unknown;
}

export interface PostIngestionInput {
  facebook_post_id: string;
  page_id: string;
  message: string | null;
  created_time: string;
  post_type: IngestedPostType | null;
  permalink_url: string | null;
  media_url: string | null;
  like_count: number | null;
  share_count: number | null;
  comment_count: number | null;
}

export type PostMappingErrorCode = 'INVALID_PAGE_ID' | 'INVALID_FACEBOOK_POST_ID' | 'INVALID_CREATED_TIME';

export class PostMappingError extends Error {
  readonly code: PostMappingErrorCode;

  constructor(code: PostMappingErrorCode) {
    super(code);
    this.code = code;
    this.name = 'PostMappingError';
  }
}

export interface PostMappingBatchResult {
  posts: PostIngestionInput[];
  duplicateCount: number;
  failedCount: number;
  failures: Array<{ index: number; code: PostMappingErrorCode }>;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIMEZONE_TIMESTAMP_PATTERN = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|[+-]\d{2}:?\d{2})$/i;
const MAX_POSTGRES_INTEGER = 2_147_483_647;
const FORBIDDEN_URL_QUERY_KEYS = new Set([
  'access_token',
  'authorization',
  'client_secret',
  'appsecret_proof',
  'password',
  'secret',
  'api_key',
  'key',
  'oauth_token',
  'signature',
].map((key) => key.toLowerCase().replace(/[^a-z0-9]/g, '')));

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isValidCalendarDate(year: number, month: number, day: number): boolean {
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const leapYear = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const days = month === 2
    ? (leapYear ? 29 : 28)
    : ([4, 6, 9, 11].includes(month) ? 30 : 31);
  return day <= days;
}

function normalizeCreatedTime(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = TIMEZONE_TIMESTAMP_PATTERN.exec(value);
  if (!match) return null;

  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  const timezone = match[7];
  if (!isValidCalendarDate(year, month, day) || hour > 23 || minute > 59 || second > 59) return null;
  if (timezone.toUpperCase() !== 'Z') {
    const offset = timezone.slice(1).replace(':', '');
    if (Number(offset.slice(0, 2)) > 23 || Number(offset.slice(2, 4)) > 59) return null;
  }

  const milliseconds = Date.parse(value);
  return Number.isFinite(milliseconds) ? new Date(milliseconds).toISOString() : null;
}

function reliableText(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value : null;
}

export function normalizeOptionalHttpsUrl(value: unknown): string | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || !url.hostname || url.username || url.password) return null;
    for (const key of url.searchParams.keys()) {
      const normalizedKey = key.toLowerCase().replace(/[^a-z0-9]/g, '');
      if (FORBIDDEN_URL_QUERY_KEYS.has(normalizedKey)) return null;
    }
    return url.toString();
  } catch {
    return null;
  }
}

function parseCount(value: unknown): number | null {
  let count: number;
  if (typeof value === 'number') {
    count = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value)) {
    count = Number(value);
  } else {
    return null;
  }
  return Number.isSafeInteger(count) && count >= 0 && count <= MAX_POSTGRES_INTEGER ? count : null;
}

function getAttachments(post: MetaPostDto): Record<string, unknown>[] {
  if (!isRecord(post.attachments) || !Array.isArray(post.attachments.data)) return [];
  return post.attachments.data.filter(isRecord);
}

function getImageFromAttachment(attachment: Record<string, unknown>): string | null {
  const media = isRecord(attachment.media) ? attachment.media : null;
  const image = media && isRecord(media.image) ? media.image : null;
  const mainImage = normalizeOptionalHttpsUrl(image?.src);
  if (mainImage) return mainImage;

  const subattachments = isRecord(attachment.subattachments) && Array.isArray(attachment.subattachments.data)
    ? attachment.subattachments.data.filter(isRecord)
    : [];
  for (const item of subattachments) {
    const itemMedia = isRecord(item.media) ? item.media : null;
    const itemImage = itemMedia && isRecord(itemMedia.image) ? itemMedia.image : null;
    const url = normalizeOptionalHttpsUrl(itemImage?.src);
    if (url) return url;
  }
  return null;
}

function normalizeMediaUrl(post: MetaPostDto, attachments: Record<string, unknown>[]): string | null {
  const fullPicture = normalizeOptionalHttpsUrl(post.full_picture);
  if (fullPicture) return fullPicture;
  for (const attachment of attachments) {
    const url = getImageFromAttachment(attachment);
    if (url) return url;
  }
  return null;
}

export function classifyPostType(post: MetaPostDto): IngestedPostType | null {
  const attachments = getAttachments(post);
  const mediaTypes = attachments.map((attachment) => {
    const mediaType = typeof attachment.media_type === 'string' ? attachment.media_type : '';
    const type = typeof attachment.type === 'string' ? attachment.type : '';
    return `${mediaType} ${type}`.toLowerCase();
  }).join(' ');

  if (/reel/.test(mediaTypes)) return 'reels';
  if (/shared|share_story/.test(mediaTypes)) return 'shared';
  if (/video/.test(mediaTypes)) return 'video';
  if (/photo|album/.test(mediaTypes)) return 'photo';
  if (/link/.test(mediaTypes)) return 'link';
  if (reliableText(post.message)) return 'text';
  if (attachments.length > 0) return 'unknown';
  return null;
}

function summaryCount(value: unknown): number | null {
  return isRecord(value) && isRecord(value.summary) ? parseCount(value.summary.total_count) : null;
}

function sharesCount(value: unknown): number | null {
  return isRecord(value) ? parseCount(value.count) : null;
}

export function mapMetaPost(post: MetaPostDto, pageId: string): PostIngestionInput {
  if (!UUID_PATTERN.test(pageId)) throw new PostMappingError('INVALID_PAGE_ID');
  if (typeof post.id !== 'string' || !post.id.trim() || post.id !== post.id.trim() || post.id.length > 150) {
    throw new PostMappingError('INVALID_FACEBOOK_POST_ID');
  }
  const createdTime = normalizeCreatedTime(post.created_time);
  if (!createdTime) throw new PostMappingError('INVALID_CREATED_TIME');

  const attachments = getAttachments(post);
  return {
    facebook_post_id: post.id,
    page_id: pageId,
    message: reliableText(post.message),
    created_time: createdTime,
    post_type: classifyPostType(post),
    permalink_url: normalizeOptionalHttpsUrl(post.permalink_url),
    media_url: normalizeMediaUrl(post, attachments),
    like_count: summaryCount(post.likes),
    share_count: sharesCount(post.shares),
    comment_count: summaryCount(post.comments),
  };
}

function deduplicableFacebookPostId(post: unknown): string | null {
  if (typeof post !== 'object' || post === null) return null;
  const id = (post as MetaPostDto).id;
  return typeof id === 'string' && id.trim() && id === id.trim() && id.length <= 150 ? id : null;
}

export function mapMetaPosts(posts: readonly MetaPostDto[], pageId: string): PostMappingBatchResult {
  const byId = new Map<string, PostIngestionInput>();
  const pendingFailures: Array<{ index: number; code: PostMappingErrorCode; dedupeKey: string | null }> = [];
  let duplicateCount = 0;

  posts.forEach((post, index) => {
    const dedupeKey = deduplicableFacebookPostId(post);
    try {
      const mapped = mapMetaPost(post, pageId);
      if (byId.has(mapped.facebook_post_id)) duplicateCount += 1;
      // Matches the legacy Map behavior: the latest valid occurrence wins for a duplicate ID.
      byId.set(mapped.facebook_post_id, mapped);
    } catch (error) {
      const code = error instanceof PostMappingError ? error.code : 'INVALID_FACEBOOK_POST_ID';
      pendingFailures.push({ index, code, dedupeKey });
    }
  });

  const failures: PostMappingBatchResult['failures'] = [];
  const failedIds = new Set<string>();
  for (const failure of pendingFailures) {
    if (failure.dedupeKey !== null) {
      // A valid occurrence wins over invalid duplicates of the same ID.
      if (byId.has(failure.dedupeKey) || failedIds.has(failure.dedupeKey)) continue;
      failedIds.add(failure.dedupeKey);
    }
    failures.push({ index: failure.index, code: failure.code });
  }

  return {
    posts: [...byId.values()],
    duplicateCount,
    failedCount: failures.length,
    failures,
  };
}
