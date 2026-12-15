'use strict';

const path = require('node:path');
require('dotenv').config({ path: path.join(__dirname, '.env') });

const { getAdminFirestore } = require('./firebase-admin');

const POSTS_COLLECTION = 'posts';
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
  if (!/^v\d+\.\d+$/.test(version)) {
    throw new Error('META_GRAPH_API_VERSION must look like v27.0.');
  }
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) {
    throw new Error('META_PAGE_SIZE must be an integer from 1 to 100.');
  }

  return { pageId, accessToken, version, pageSize };
}

function graphErrorMessage(payload, status) {
  const graphError = payload?.error;
  if (graphError?.code === 190) {
    return 'Meta rejected the Page Access Token (expired, revoked, or invalid). Re-authorize the Page and replace META_PAGE_ACCESS_TOKEN in scripts/.env.';
  }
  if (graphError?.code === 10 || graphError?.code === 200) {
    return 'Meta denied this request. Check that the token belongs to this Page and has the required Page permissions/tasks.';
  }
  const detail = typeof graphError?.message === 'string' ? graphError.message : `HTTP ${status}`;
  return `Meta Graph API request failed: ${detail}`;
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
      'attachments{media_type,type}',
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
  const count = Number(value);
  return Number.isFinite(count) && count >= 0 ? count : 0;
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
    mediaUrl: null,
    categoryId: 'cat-10',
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
    const snapshots = await db.getAll(...refs.slice(start, start + MAX_BATCH_WRITES));
    for (const snapshot of snapshots) existingById.set(snapshot.id, snapshot.exists);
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
    await batch.commit();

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

  process.stdout.write(
    `Starting Facebook Page sync. Page ID: ${config.pageId}; Firebase project: ${firebaseProjectId}.\n`
  );
  const posts = await fetchAllPosts(config);
  const result = await upsertPosts(db, posts);

  process.stdout.write(
    `Sync complete. Fetched unique posts: ${posts.length}; inserted: ${result.inserted}; updated: ${result.updated}.\n`
  );
}

main().catch((error) => {
  const token = process.env.META_PAGE_ACCESS_TOKEN;
  let message = error instanceof Error ? error.message : 'Unknown sync failure.';
  if (token) message = message.split(token).join('[REDACTED]');
  process.stderr.write(`Facebook sync failed: ${message}\n`);
  process.exitCode = 1;
});
