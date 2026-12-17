'use strict';

const path = require('node:path');
const inheritedMetaToken = Object.hasOwn(process.env, 'META_PAGE_ACCESS_TOKEN')
  ? process.env.META_PAGE_ACCESS_TOKEN.trim()
  : null;
const scriptEnv = require('dotenv').config({ path: path.join(__dirname, '.env') });
const scriptFileMetaToken = scriptEnv.parsed?.META_PAGE_ACCESS_TOKEN?.trim();

const { getAdminFirestore } = require('./firebase-admin');

const POSTS_COLLECTION = 'posts';
const TRACKED_PAGE_ID = '472557406152242';
const FIREBASE_DATABASE_ID =
  'ai-studio-socialmediaanaly-6c9cc455-c8ae-4f90-9f7a-ddfa63c5f966';
const MAX_BATCH_WRITES = 450;
const DEFAULT_PAGE_SIZE = 100;
const GRAPH_HOST = 'graph.facebook.com';
const POST_TYPES = new Set([
  'text',
  'photo',
  'video',
  'reels',
  'link',
  'shared',
  'unknown',
]);

function requiredEnv(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing ${name} in scripts/.env.`);
  return value;
}

function validateConfig() {
  const pageId = requiredEnv('META_PAGE_ID');
  const accessToken = requiredEnv('META_PAGE_ACCESS_TOKEN');
  const version = requiredEnv('META_GRAPH_API_VERSION');
  const pageSizeValue = process.env.META_PAGE_SIZE?.trim();
  const pageSize = pageSizeValue ? Number(pageSizeValue) : DEFAULT_PAGE_SIZE;

  if (!/^\d+$/.test(pageId)) {
    throw new Error('META_PAGE_ID must contain only digits.');
  }
  if (pageId !== TRACKED_PAGE_ID) {
    throw new Error(`META_PAGE_ID must be the configured tracked Page (${TRACKED_PAGE_ID}).`);
  }
  if (!/^v\d+\.\d+$/.test(version)) {
    throw new Error('META_GRAPH_API_VERSION must look like v27.0.');
  }
  if (/\s/.test(accessToken)) {
    throw new Error('META_PAGE_ACCESS_TOKEN has an invalid format (whitespace is not allowed). Token value hidden.');
  }
  if (
    inheritedMetaToken !== null &&
    scriptFileMetaToken &&
    inheritedMetaToken !== scriptFileMetaToken
  ) {
    throw new Error(
      'META_PAGE_ACCESS_TOKEN differs between the process environment and scripts/.env. Remove the conflict; token values are hidden.'
    );
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new Error('META_PAGE_SIZE must be an integer from 1 to 100.');
  }

  return { pageId, accessToken, version, pageSize };
}

function sanitizeLogText(value, accessToken = process.env.META_PAGE_ACCESS_TOKEN) {
  let text = String(value ?? '');
  const token = accessToken?.trim();
  if (token) {
    text = text.split(token).join('[REDACTED]');
    try {
      text = text.split(encodeURIComponent(token)).join('[REDACTED]');
    } catch {
      // Keep sanitization best-effort if the token contains malformed URI characters.
    }
  }

  return text
    .replace(/(authorization\s*[:=]\s*(?:bearer\s+)?)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/(bearer\s+)[^\s,;]+/gi, '$1[REDACTED]')
    .replace(/([?&]access_token=)[^&\s]+/gi, '$1[REDACTED]');
}

function graphErrorMessage(payload, status) {
  const graphError = payload?.error ?? {};
  const errorMessage =
    typeof graphError.message === 'string' && graphError.message.trim()
      ? graphError.message
      : 'No Meta error message was provided.';
  const traceId = graphError.fbtrace_id ?? payload?.fbtrace_id;

  return [
    'Meta Graph API request failed:',
    `HTTP Status: ${status}`,
    `Meta Error Code: ${graphError.code ?? 'N/A'}`,
    `Meta Error Subcode: ${graphError.error_subcode ?? 'N/A'}`,
    `Meta Error Type: ${graphError.type ?? 'N/A'}`,
    `Meta Error Message: ${sanitizeLogText(errorMessage)}`,
    `FB Trace ID: ${traceId ? sanitizeLogText(traceId) : 'N/A'}`,
  ].join('\n');
}

function firestoreOperationError(operation, collection, batchNumber, documentIds, error) {
  const code = error?.code ?? error?.status ?? error?.name ?? 'unknown';
  const detail = sanitizeLogText(error?.message ?? 'No error message provided.');
  const ids = documentIds.length > 0 ? documentIds.join(',') : '(none)';
  return new Error(
    `Firestore ${operation} failed; database=${FIREBASE_DATABASE_ID}; collection=${collection}; batch=${batchNumber}; documentIds=[${ids}]; code=${code}; message=${detail}`
  );
}

async function verifyFirestoreConnection(db) {
  try {
    await db.listCollections();
  } catch (error) {
    throw firestoreOperationError(
      'preflight listCollections',
      '(database metadata)',
      0,
      [],
      error
    );
  }
}

function buildInitialUrl({ pageId, version, pageSize }) {
  const url = new URL(`https://${GRAPH_HOST}/${version}/${pageId}/published_posts`);
  url.searchParams.set(
    'fields',
    [
      'id',
      'message',
      'created_time',
      'permalink_url',
      'full_picture',
      'attachments{media_type,type,media,subattachments{media}}',
      'shares',
      'likes.limit(0).summary(true)',
      'comments.limit(0).summary(true)',
    ].join(',')
  );
  url.searchParams.set('limit', String(pageSize));
  return url;
}

function validateNextUrl(rawUrl, version, pageId) {
  let url;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new Error('Meta returned an invalid pagination URL.');
  }

  const expectedPathPrefix = `/${version}/${pageId}/published_posts`;
  if (
    url.protocol !== 'https:' ||
    url.hostname !== GRAPH_HOST ||
    !url.pathname.startsWith(expectedPathPrefix)
  ) {
    throw new Error('Meta returned an unexpected pagination URL; stopping to protect the Page token.');
  }

  // Do not rely on or forward credentials embedded in Meta's paging URL.
  url.searchParams.delete('access_token');
  return url;
}

async function fetchGraphPage(url, accessToken) {
  let response;
  try {
    response = await fetch(url, {
      headers: { Authorization: `Bearer ${accessToken}` },
      signal: AbortSignal.timeout(30_000),
      redirect: 'error',
    });
  } catch (error) {
    if (error?.name === 'TimeoutError') {
      throw new Error('Meta Graph API request timed out after 30 seconds.');
    }
    throw new Error('Could not reach Meta Graph API. Check network connectivity and try again.');
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error(`Meta Graph API returned a non-JSON response (HTTP ${response.status}).`);
  }

  if (!response.ok || payload?.error) {
    throw new Error(graphErrorMessage(payload, response.status));
  }
  if (!Array.isArray(payload.data)) {
    throw new Error('Meta Graph API response did not include a data list.');
  }
  return payload;
}

function classifyPostType(post) {
  const attachments = post.attachments?.data ?? [];
  const mediaTypes = attachments
    .map((attachment) => `${attachment.media_type ?? ''} ${attachment.type ?? ''}`.toLowerCase())
    .join(' ');

  if (/reel/.test(mediaTypes)) return 'reels';
  if (/shared|share_story/.test(mediaTypes)) return 'shared';
  if (/video/.test(mediaTypes)) return 'video';
  if (/photo|album/.test(mediaTypes)) return 'photo';
  if (/link/.test(mediaTypes)) return 'link';
  if (post.message) return 'text';
  return 'unknown';
}

function numericCount(value) {
  if (value === null || value === undefined || value === '') return null;
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? count : null;
}

function firstImageUrl(post) {
  if (typeof post.full_picture === 'string' && post.full_picture) return post.full_picture;
  for (const attachment of post.attachments?.data ?? []) {
    const candidates = [
      attachment.media?.image?.src,
      ...(attachment.subattachments?.data ?? []).map((item) => item.media?.image?.src),
    ];
    const imageUrl = candidates.find((value) => typeof value === 'string' && value);
    if (imageUrl) return imageUrl;
  }
  return null;
}

function mapFacebookPost(rawPost, pageId) {
  if (typeof rawPost.id !== 'string' || !rawPost.id || rawPost.id.includes('/')) {
    throw new Error('Meta returned a post without a valid Firestore-safe Post ID.');
  }

  const created = new Date(rawPost.created_time);
  if (!rawPost.created_time || Number.isNaN(created.getTime())) {
    throw new Error(`Meta returned an invalid created_time for Post ID ${rawPost.id}.`);
  }

  const postType = classifyPostType(rawPost);
  if (!POST_TYPES.has(postType)) {
    throw new Error(`Unsupported post type for Post ID ${rawPost.id}.`);
  }

  return {
    postId: rawPost.id,
    pageId,
    message: typeof rawPost.message === 'string' ? rawPost.message : '',
    createdTime: created.toISOString(),
    postType,
    permalinkUrl:
      typeof rawPost.permalink_url === 'string' && rawPost.permalink_url
        ? rawPost.permalink_url
        : `https://www.facebook.com/${encodeURIComponent(rawPost.id)}`,
    mediaUrl: firstImageUrl(rawPost),
    categoryId: null,
    likeCount: numericCount(rawPost.likes?.summary?.total_count),
    commentCount: numericCount(rawPost.comments?.summary?.total_count),
    shareCount: numericCount(rawPost.shares?.count),
    analyzed: false,
    analysisStatus: 'pending',
    updatedAt: new Date().toISOString(),
  };
}

async function fetchAllPosts(config) {
  const postsById = new Map();
  const seenPageUrls = new Set();
  let nextUrl = buildInitialUrl(config);
  let pageNumber = 0;

  while (nextUrl) {
    const pageKey = nextUrl.toString();
    if (seenPageUrls.has(pageKey)) {
      throw new Error('Meta pagination repeated a page URL; stopping to avoid an infinite loop.');
    }
    seenPageUrls.add(pageKey);
    pageNumber += 1;

    const payload = await fetchGraphPage(nextUrl, config.accessToken);
    for (const rawPost of payload.data) {
      const mapped = mapFacebookPost(rawPost, config.pageId);
      postsById.set(mapped.postId, mapped);
    }

    process.stdout.write(`Fetched Meta page ${pageNumber} (${payload.data.length} posts).\n`);
    nextUrl = payload.paging?.next
      ? validateNextUrl(payload.paging.next, config.version, config.pageId)
      : null;
  }

  return Array.from(postsById.values());
}

async function upsertPosts(db, posts) {
  const refs = posts.map((post) => db.collection(POSTS_COLLECTION).doc(post.postId));
  const existingById = new Map();

  for (let start = 0; start < refs.length; start += MAX_BATCH_WRITES) {
    const refChunk = refs.slice(start, start + MAX_BATCH_WRITES);
    try {
      const snapshots = await db.getAll(...refChunk);
      for (const snapshot of snapshots) existingById.set(snapshot.id, snapshot.exists);
    } catch (error) {
      throw firestoreOperationError(
        'getAll',
        POSTS_COLLECTION,
        Math.floor(start / MAX_BATCH_WRITES) + 1,
        refChunk.map((ref) => ref.id),
        error
      );
    }
  }

  let inserted = 0;
  let updated = 0;
  for (let start = 0; start < posts.length; start += MAX_BATCH_WRITES) {
    const batch = db.batch();
    const chunk = posts.slice(start, start + MAX_BATCH_WRITES);
    for (const post of chunk) {
      const ref = db.collection(POSTS_COLLECTION).doc(post.postId);
      batch.set(ref, post, { merge: true });
    }
    try {
      await batch.commit();
    } catch (error) {
      throw firestoreOperationError(
        'batch.commit',
        POSTS_COLLECTION,
        Math.floor(start / MAX_BATCH_WRITES) + 1,
        chunk.map((post) => post.postId),
        error
      );
    }

    for (const post of chunk) {
      if (existingById.get(post.postId)) updated += 1;
      else inserted += 1;
    }
  }

  return { inserted, updated };
}

async function main() {
  const config = validateConfig();
  const firebaseProjectId = requiredEnv('FIREBASE_PROJECT_ID');
  const db = getAdminFirestore();
  await verifyFirestoreConnection(db);

  process.stdout.write(
    `Firestore preflight succeeded. Project: ${firebaseProjectId}; database: ${FIREBASE_DATABASE_ID}.\n`
  );
  process.stdout.write(
    `Starting Facebook Page sync. Page ID: ${config.pageId}; Firebase project: ${firebaseProjectId}.\n`
  );
  process.stdout.write(
    `Meta token configuration: present; value hidden; source: ${
      inheritedMetaToken !== null && scriptFileMetaToken
        ? 'process environment and scripts/.env (matching values)'
        : inheritedMetaToken !== null
          ? 'process environment'
          : 'scripts/.env'
    }. Token type cannot be verified locally.\n`
  );
  const posts = await fetchAllPosts(config);
  const result = await upsertPosts(db, posts);

  process.stdout.write(
    `Sync complete. Fetched unique posts: ${posts.length}; inserted: ${result.inserted}; updated: ${result.updated}.\n`
  );
}

main().catch((error) => {
  const message = sanitizeLogText(
    error instanceof Error ? error.message : 'Unknown sync failure.'
  );
  process.stderr.write(`Facebook sync failed: ${message}\n`);
  process.exitCode = 1;
});
