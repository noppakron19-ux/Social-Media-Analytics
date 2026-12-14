import {
  addDoc,
  collection,
  deleteDoc,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  QueryConstraint,
  setDoc,
  startAfter,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  Category,
  DailyStat,
  FacebookPage,
  MonthlyStat,
  Post,
  SyncLog,
} from '../types/analytics';
import {
  CursorPageRequest,
  CursorPageResponse,
  FirebaseUsageStatus,
  FIRESTORE_COLLECTIONS,
  FirestoreCategoryDoc,
  FirestoreDailyStatsDoc,
  FirestoreFacebookPageDoc,
  FirestoreMonthlyStatsDoc,
  FirestorePostAnalysisDoc,
  FirestorePostDoc,
  FirestoreSyncLogDoc,
} from '../types/firestore';
import {
  getFirebaseAuth,
  getFirestoreDb,
  getPublicFirebaseConfig,
  handleFirestoreError,
  hasFirebaseConfig,
  OperationType,
} from './firebase';

const DEFAULT_CACHE_TTL_MS = 5 * 60 * 1000;

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const memoryCache = new Map<string, CacheEntry<unknown>>();

function getFromMemoryCache<T>(key: string): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (Date.now() > entry.expiresAt) {
    memoryCache.delete(key);
    return null;
  }
  return entry.data as T;
}

function setMemoryCache<T>(key: string, data: T, ttlMs = DEFAULT_CACHE_TTL_MS): void {
  memoryCache.set(key, {
    data,
    expiresAt: Date.now() + ttlMs,
  });
}

export function clearFirestoreMemoryCache(prefix?: string): void {
  if (!prefix) {
    memoryCache.clear();
    return;
  }
  for (const key of memoryCache.keys()) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }
}

export function invalidateAnalyticsCaches(): void {
  clearFirestoreMemoryCache('posts:');
  clearFirestoreMemoryCache('daily_stats:');
  clearFirestoreMemoryCache('monthly_stats:');
  clearFirestoreMemoryCache('pages:');
  clearFirestoreMemoryCache('post_analysis:');
}

export function getFirestoreCacheStats(): { activeEntries: number } {
  const now = Date.now();
  let activeEntries = 0;
  for (const [key, entry] of memoryCache.entries()) {
    if (now > entry.expiresAt) {
      memoryCache.delete(key);
    } else {
      activeEntries += 1;
    }
  }
  return { activeEntries };
}

function clampString(value: string | undefined | null, maxLen: number): string {
  if (!value) return '';
  return value.length > maxLen ? value.slice(0, maxLen) : value;
}

/**
 * Spark-Plan Safe Query:
 * - Uses one-time getDocs() (NO onSnapshot real-time listener)
 * - Enforces default limit = 20 (clamped 1..50)
 * - Uses deterministic cursor-based pagination (startAfter + documentId tie-breaker)
 * - Uses in-memory cache when enabled
 */
export async function fetchPostsWithCursor(
  req: CursorPageRequest,
  options: { useCache?: boolean } = {}
): Promise<CursorPageResponse<FirestorePostDoc>> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const pageSize = Math.min(Math.max(req.limit || 20, 1), 50);
  const direction = req.sortOrder === 'asc' ? 'asc' : 'desc';

  const cacheKey = `posts:${JSON.stringify({
    limit: pageSize,
    cursor: req.cursor ?? null,
    pageId: req.pageId ?? 'all',
    postType: req.postType ?? 'all',
    categoryId: req.categoryId ?? 'all',
    startDate: req.startDate ?? '',
    endDate: req.endDate ?? '',
    sortOrder: direction,
  })}`;

  if (options.useCache !== false) {
    const cached = getFromMemoryCache<CursorPageResponse<FirestorePostDoc>>(cacheKey);
    if (cached) {
      return {
        ...cached,
        readCountEstimate: 0,
        fromMemoryCache: true,
      };
    }
  }

  try {
    const constraints: QueryConstraint[] = [];

    if (req.pageId && req.pageId !== 'all') {
      constraints.push(where('pageId', '==', req.pageId));
    }
    if (req.postType && req.postType !== 'all') {
      constraints.push(where('postType', '==', req.postType));
    }
    if (req.categoryId && req.categoryId !== 'all') {
      constraints.push(where('categoryId', '==', req.categoryId));
    }
    if (req.startDate) {
      constraints.push(where('createdTime', '>=', `${req.startDate}T00:00:00`));
    }
    if (req.endDate) {
      // Append \uf8ff so timestamps with +07:00 or Z on endDate are safely included
      constraints.push(where('createdTime', '<=', `${req.endDate}T23:59:59\uf8ff`));
    }

    constraints.push(orderBy('createdTime', direction));
    constraints.push(orderBy(documentId(), direction));

    let cursorReads = 0;
    if (req.cursor) {
      const cursorSnap = await getDoc(
        doc(db, FIRESTORE_COLLECTIONS.POSTS, req.cursor)
      );
      cursorReads += 1;
      if (cursorSnap.exists()) {
        constraints.push(startAfter(cursorSnap));
      }
    }

    constraints.push(limit(pageSize + 1));

    const q = query(collection(db, FIRESTORE_COLLECTIONS.POSTS), ...constraints);
    const snap = await getDocs(q);

    const hasMore = snap.docs.length > pageSize;
    const sliceDocs = hasMore ? snap.docs.slice(0, pageSize) : snap.docs;
    const items = sliceDocs.map((d) => d.data() as FirestorePostDoc);
    const lastDoc = sliceDocs[sliceDocs.length - 1];

    const response: CursorPageResponse<FirestorePostDoc> = {
      items,
      nextCursor: hasMore && lastDoc ? lastDoc.id : null,
      hasMore,
      readCountEstimate: snap.docs.length + cursorReads,
      fromMemoryCache: false,
    };

    if (options.useCache !== false) {
      setMemoryCache(cacheKey, response);
    }

    return response;
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, FIRESTORE_COLLECTIONS.POSTS);
  }
}

/**
 * Reads all post_analysis documents (bounded to 200) for post summary hydration.
 */
export async function fetchPostAnalyses(
  useCache = true
): Promise<Map<string, FirestorePostAnalysisDoc>> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const cacheKey = 'post_analysis:list';
  if (useCache) {
    const cached = getFromMemoryCache<Array<[string, FirestorePostAnalysisDoc]>>(cacheKey);
    if (cached) return new Map(cached);
  }

  try {
    const q = query(
      collection(db, FIRESTORE_COLLECTIONS.POST_ANALYSIS),
      limit(200)
    );
    const snap = await getDocs(q);
    const entries: Array<[string, FirestorePostAnalysisDoc]> = snap.docs.map((d) => [
      d.id,
      d.data() as FirestorePostAnalysisDoc,
    ]);
    if (useCache) {
      setMemoryCache(cacheKey, entries);
    }
    return new Map(entries);
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.LIST,
      FIRESTORE_COLLECTIONS.POST_ANALYSIS
    );
  }
}

/**
 * Spark-Plan Safe Dashboard Read:
 * Reads ONLY pre-aggregated daily_stats documents in the requested date range.
 */
export async function fetchDailyStatsRange(
  startDate: string,
  endDate: string,
  useCache = true
): Promise<FirestoreDailyStatsDoc[]> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const cacheKey = `daily_stats:${startDate}:${endDate}`;
  if (useCache) {
    const cached = getFromMemoryCache<FirestoreDailyStatsDoc[]>(cacheKey);
    if (cached) return cached;
  }

  try {
    const q = query(
      collection(db, FIRESTORE_COLLECTIONS.DAILY_STATS),
      where('date', '>=', startDate),
      where('date', '<=', endDate),
      orderBy('date', 'asc'),
      limit(366)
    );

    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as FirestoreDailyStatsDoc);

    if (useCache) {
      setMemoryCache(cacheKey, items);
    }

    return items;
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.LIST,
      FIRESTORE_COLLECTIONS.DAILY_STATS
    );
  }
}

/**
 * Spark-Plan Safe Dashboard Read:
 * Reads ONLY pre-aggregated monthly_stats documents in the requested month range.
 */
export async function fetchMonthlyStatsRange(
  startMonth: string,
  endMonth: string,
  useCache = true
): Promise<FirestoreMonthlyStatsDoc[]> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const cacheKey = `monthly_stats:${startMonth}:${endMonth}`;
  if (useCache) {
    const cached = getFromMemoryCache<FirestoreMonthlyStatsDoc[]>(cacheKey);
    if (cached) return cached;
  }

  try {
    const q = query(
      collection(db, FIRESTORE_COLLECTIONS.MONTHLY_STATS),
      where('month', '>=', startMonth),
      where('month', '<=', endMonth),
      orderBy('month', 'asc'),
      limit(36)
    );

    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as FirestoreMonthlyStatsDoc);

    if (useCache) {
      setMemoryCache(cacheKey, items);
    }

    return items;
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.LIST,
      FIRESTORE_COLLECTIONS.MONTHLY_STATS
    );
  }
}

export async function fetchFacebookPages(
  useCache = true
): Promise<FirestoreFacebookPageDoc[]> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const cacheKey = 'pages:all';
  if (useCache) {
    const cached = getFromMemoryCache<FirestoreFacebookPageDoc[]>(cacheKey);
    if (cached) return cached;
  }

  try {
    const q = query(
      collection(db, FIRESTORE_COLLECTIONS.FACEBOOK_PAGES),
      limit(100)
    );
    const snap = await getDocs(q);
    const items = snap.docs.map((d) => d.data() as FirestoreFacebookPageDoc);
    if (useCache) {
      setMemoryCache(cacheKey, items);
    }
    return items;
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.LIST,
      FIRESTORE_COLLECTIONS.FACEBOOK_PAGES
    );
  }
}

export async function upsertFacebookPage(page: FacebookPage): Promise<void> {
  const db = getFirestoreDb();
  if (!db) return;

  const payload: FirestoreFacebookPageDoc = {
    pageId: clampString(page.pageId, 64),
    pageName: clampString(page.pageName, 255),
    pageUrl: clampString(page.pageUrl, 512),
    isActive: page.isActive,
    lastSyncAt: page.lastSyncAt,
    createdAt: page.createdAt,
  };

  try {
    await setDoc(
      doc(db, FIRESTORE_COLLECTIONS.FACEBOOK_PAGES, payload.pageId),
      payload,
      { merge: true }
    );
    clearFirestoreMemoryCache('pages:');
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      `${FIRESTORE_COLLECTIONS.FACEBOOK_PAGES}/${payload.pageId}`
    );
  }
}

export async function deleteFacebookPageFromFirestore(pageId: string): Promise<void> {
  const db = getFirestoreDb();
  if (!db) return;

  try {
    await deleteDoc(doc(db, FIRESTORE_COLLECTIONS.FACEBOOK_PAGES, pageId));
    clearFirestoreMemoryCache('pages:');
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.DELETE,
      `${FIRESTORE_COLLECTIONS.FACEBOOK_PAGES}/${pageId}`
    );
  }
}

export async function fetchSyncLogs(max = 20): Promise<SyncLog[]> {
  const db = getFirestoreDb();
  if (!db) return [];

  try {
    const q = query(
      collection(db, FIRESTORE_COLLECTIONS.SYNC_LOGS),
      orderBy('syncedAt', 'desc'),
      limit(Math.min(Math.max(max, 1), 50))
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data() as FirestoreSyncLogDoc;
      return {
        id: d.id,
        ...data,
      };
    });
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.LIST,
      FIRESTORE_COLLECTIONS.SYNC_LOGS
    );
  }
}

export async function recordSyncLogToFirestore(
  log: Omit<SyncLog, 'id'>
): Promise<void> {
  const db = getFirestoreDb();
  if (!db) return;

  const payload: FirestoreSyncLogDoc = {
    pageId: clampString(log.pageId, 64),
    syncStatus: log.syncStatus,
    newPosts: Math.max(0, log.newPosts),
    updatedPosts: Math.max(0, log.updatedPosts),
    errorMessage: log.errorMessage ? clampString(log.errorMessage, 1000) : null,
    syncedAt: log.syncedAt,
  };

  try {
    await addDoc(collection(db, FIRESTORE_COLLECTIONS.SYNC_LOGS), payload);
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.CREATE,
      FIRESTORE_COLLECTIONS.SYNC_LOGS
    );
  }
}

/**
 * Batch Write with strict 1 Post ID = 1 Post Deduplication:
 * - Deduplicates within incoming array first
 * - Uses batched `where(documentId(), 'in', chunkOf30)` queries instead of N sequential getDocs
 * - Skips unchanged writes to save Spark Plan quota
 */
export async function upsertPostsBatchDeduplicated(
  incomingPosts: FirestorePostDoc[]
): Promise<{ inserted: number; updated: number; skipped: number }> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const dedupedIncoming = new Map<string, FirestorePostDoc>();
  let skipped = 0;

  for (const raw of incomingPosts) {
    if (!raw.postId) continue;
    const post: FirestorePostDoc = {
      ...raw,
      postId: clampString(raw.postId, 128),
      pageId: clampString(raw.pageId, 64),
      message: clampString(raw.message, 10000),
      permalinkUrl: clampString(raw.permalinkUrl, 1024),
      mediaUrl: raw.mediaUrl ? clampString(raw.mediaUrl, 1024) : null,
      categoryId: clampString(raw.categoryId, 32),
      likeCount: Math.max(0, raw.likeCount),
      commentCount: Math.max(0, raw.commentCount),
      shareCount: Math.max(0, raw.shareCount),
    };
    if (dedupedIncoming.has(post.postId)) {
      skipped += 1;
      continue;
    }
    dedupedIncoming.set(post.postId, post);
  }

  const existingById = new Map<string, FirestorePostDoc>();
  const postIds = Array.from(dedupedIncoming.keys());

  try {
    // Batch read existing docs in chunks of 30 (Firestore `in` limit)
    for (let i = 0; i < postIds.length; i += 30) {
      const chunkIds = postIds.slice(i, i + 30);
      const q = query(
        collection(db, FIRESTORE_COLLECTIONS.POSTS),
        where(documentId(), 'in', chunkIds)
      );
      const snap = await getDocs(q);
      for (const d of snap.docs) {
        existingById.set(d.id, d.data() as FirestorePostDoc);
      }
    }

    let inserted = 0;
    let updated = 0;
    const toWrite: FirestorePostDoc[] = [];

    for (const post of dedupedIncoming.values()) {
      const prev = existingById.get(post.postId);
      if (!prev) {
        inserted += 1;
        toWrite.push(post);
        continue;
      }

      const isUnchanged =
        prev.message === post.message &&
        prev.postType === post.postType &&
        prev.mediaUrl === post.mediaUrl &&
        prev.categoryId === post.categoryId &&
        prev.likeCount === post.likeCount &&
        prev.commentCount === post.commentCount &&
        prev.shareCount === post.shareCount &&
        prev.analyzed === post.analyzed &&
        prev.analysisStatus === post.analysisStatus;

      if (isUnchanged) {
        skipped += 1;
      } else {
        updated += 1;
        toWrite.push(post);
      }
    }

    const BATCH_CHUNK = 450;
    for (let i = 0; i < toWrite.length; i += BATCH_CHUNK) {
      const batch = writeBatch(db);
      const chunk = toWrite.slice(i, i + BATCH_CHUNK);
      for (const post of chunk) {
        const ref = doc(db, FIRESTORE_COLLECTIONS.POSTS, post.postId);
        batch.set(ref, post, { merge: true });
      }
      await batch.commit();
    }

    if (toWrite.length > 0) {
      invalidateAnalyticsCaches();
    }

    return { inserted, updated, skipped };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, FIRESTORE_COLLECTIONS.POSTS);
  }
}

/**
 * Batch Write for `post_analysis` collection + synchronized status flag on `posts/{postId}`.
 */
export async function upsertPostAnalysisBatch(
  analyses: FirestorePostAnalysisDoc[]
): Promise<{ written: number }> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  if (analyses.length === 0) return { written: 0 };

  const ITEM_CHUNK = 200;
  let written = 0;

  try {
    for (let i = 0; i < analyses.length; i += ITEM_CHUNK) {
      const batch = writeBatch(db);
      const chunk = analyses.slice(i, i + ITEM_CHUNK);
      for (const raw of chunk) {
        const item: FirestorePostAnalysisDoc = {
          postId: clampString(raw.postId, 128),
          categoryId: clampString(raw.categoryId, 32),
          aiSummary: clampString(raw.aiSummary, 1000),
          keywords: raw.keywords.slice(0, 20).map((k) => clampString(k, 100)),
          analyzedAt: raw.analyzedAt,
        };
        const analysisRef = doc(db, FIRESTORE_COLLECTIONS.POST_ANALYSIS, item.postId);
        const postRef = doc(db, FIRESTORE_COLLECTIONS.POSTS, item.postId);

        batch.set(analysisRef, item, { merge: true });
        batch.set(
          postRef,
          {
            categoryId: item.categoryId,
            analyzed: true,
            analysisStatus: 'completed',
            updatedAt: item.analyzedAt,
          },
          { merge: true }
        );
        written += 1;
      }
      await batch.commit();
    }

    invalidateAnalyticsCaches();
    return { written };
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      FIRESTORE_COLLECTIONS.POST_ANALYSIS
    );
  }
}

/**
 * Batch writes pre-aggregated `daily_stats` and `monthly_stats` summary documents.
 */
export async function upsertStatsBatch(
  dailyStats: DailyStat[],
  monthlyStats: MonthlyStat[]
): Promise<void> {
  const db = getFirestoreDb();
  if (!db) return;

  try {
    const ops: Array<{
      col: string;
      id: string;
      data: FirestoreDailyStatsDoc | FirestoreMonthlyStatsDoc;
    }> = [
      ...dailyStats.map((d) => ({
        col: FIRESTORE_COLLECTIONS.DAILY_STATS,
        id: d.date,
        data: d,
      })),
      ...monthlyStats.map((m) => ({
        col: FIRESTORE_COLLECTIONS.MONTHLY_STATS,
        id: m.month,
        data: m,
      })),
    ];

    const BATCH_CHUNK = 450;
    for (let i = 0; i < ops.length; i += BATCH_CHUNK) {
      const batch = writeBatch(db);
      for (const op of ops.slice(i, i + BATCH_CHUNK)) {
        batch.set(doc(db, op.col, op.id), op.data, { merge: true });
      }
      await batch.commit();
    }

    clearFirestoreMemoryCache('daily_stats:');
    clearFirestoreMemoryCache('monthly_stats:');
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      FIRESTORE_COLLECTIONS.DAILY_STATS
    );
  }
}

/**
 * Explicit user-triggered upload of the dataset to Firestore (never runs automatically on mount).
 */
export async function seedAnalyticsDatasetToFirestore(params: {
  pages: FacebookPage[];
  categories: Category[];
  posts: Post[];
  dailyStats: DailyStat[];
  monthlyStats: MonthlyStat[];
  syncLogs: SyncLog[];
}): Promise<{
  postsResult: { inserted: number; updated: number; skipped: number };
  analysesWritten: number;
}> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  try {
    const batch = writeBatch(db);

    for (const page of params.pages) {
      const pageDoc: FirestoreFacebookPageDoc = {
        pageId: clampString(page.pageId, 64),
        pageName: clampString(page.pageName, 255),
        pageUrl: clampString(page.pageUrl, 512),
        isActive: page.isActive,
        lastSyncAt: page.lastSyncAt,
        createdAt: page.createdAt,
      };
      batch.set(
        doc(db, FIRESTORE_COLLECTIONS.FACEBOOK_PAGES, pageDoc.pageId),
        pageDoc,
        { merge: true }
      );
    }

    for (const cat of params.categories) {
      const catDoc: FirestoreCategoryDoc = {
        categoryId: clampString(cat.categoryId, 32),
        categoryName: cat.categoryName,
        description: clampString(cat.description, 500),
      };
      batch.set(
        doc(db, FIRESTORE_COLLECTIONS.CATEGORIES, catDoc.categoryId),
        catDoc,
        { merge: true }
      );
    }

    await batch.commit();
  } catch (error) {
    handleFirestoreError(
      error,
      OperationType.WRITE,
      FIRESTORE_COLLECTIONS.FACEBOOK_PAGES
    );
  }

  const firestorePosts: FirestorePostDoc[] = params.posts.map((p) => ({
    postId: p.postId,
    pageId: p.pageId,
    message: p.message,
    createdTime: p.createdTime,
    postType: p.postType,
    permalinkUrl: p.permalinkUrl,
    mediaUrl: p.imageUrl ?? null,
    categoryId: p.categoryId,
    likeCount: p.likeCount,
    commentCount: p.commentCount,
    shareCount: p.shareCount,
    analyzed: p.analyzed,
    analysisStatus: p.analysisStatus,
    updatedAt: p.updatedAt,
  }));

  const postsResult = await upsertPostsBatchDeduplicated(firestorePosts);

  const analyses: FirestorePostAnalysisDoc[] = params.posts
    .filter((p) => p.analyzed)
    .map((p) => ({
      postId: p.postId,
      categoryId: p.categoryId,
      aiSummary: p.aiSummary,
      keywords: p.keywords,
      analyzedAt: p.updatedAt,
    }));

  const { written: analysesWritten } = await upsertPostAnalysisBatch(analyses);
  await upsertStatsBatch(params.dailyStats, params.monthlyStats);

  for (const log of params.syncLogs.slice(0, 5)) {
    await recordSyncLogToFirestore({
      pageId: log.pageId,
      syncStatus: log.syncStatus,
      newPosts: log.newPosts,
      updatedPosts: log.updatedPosts,
      errorMessage: log.errorMessage,
      syncedAt: log.syncedAt,
    });
  }

  invalidateAnalyticsCaches();
  return { postsResult, analysesWritten };
}

/**
 * Fetches ONLY unanalyzed posts (analyzed == false) with strict limit.
 */
export async function fetchPendingAnalysisPosts(
  maxBatch = 20
): Promise<FirestorePostDoc[]> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  try {
    const q = query(
      collection(db, FIRESTORE_COLLECTIONS.POSTS),
      where('analyzed', '==', false),
      orderBy('createdTime', 'desc'),
      limit(Math.min(Math.max(maxBatch, 1), 50))
    );

    const snap = await getDocs(q);
    return snap.docs.map((d) => d.data() as FirestorePostDoc);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, FIRESTORE_COLLECTIONS.POSTS);
  }
}

export function getRetentionCleanupCutoffs(
  referenceDate = new Date(),
  postRetentionMonths = 12,
  syncLogRetentionDays = 90
) {
  const postsCutoff = new Date(referenceDate);
  postsCutoff.setMonth(postsCutoff.getMonth() - postRetentionMonths);

  const syncLogsCutoff = new Date(referenceDate);
  syncLogsCutoff.setDate(syncLogsCutoff.getDate() - syncLogRetentionDays);

  return {
    postsBeforeIso: postsCutoff.toISOString(),
    syncLogsBeforeIso: syncLogsCutoff.toISOString(),
  };
}

export function buildRetentionCleanupPlan(
  postRetentionMonths = 12,
  syncLogRetentionDays = 90
) {
  const cutoffs = getRetentionCleanupCutoffs(
    new Date(),
    postRetentionMonths,
    syncLogRetentionDays
  );

  return {
    usesFirestoreTtl: false,
    postsPolicy: `ลบเอกสารใน posts และ post_analysis ที่มี createdTime < ${cutoffs.postsBeforeIso.slice(
      0,
      10
    )} (เกิน ${postRetentionMonths} เดือน)`,
    syncLogsPolicy: `ลบเอกสารใน sync_logs ที่มี syncedAt < ${cutoffs.syncLogsBeforeIso.slice(
      0,
      10
    )} (เกิน ${syncLogRetentionDays} วัน)`,
    summaryPolicy: 'เก็บ daily_stats และ monthly_stats ระยะยาวเพื่อประหยัด Reads ของ Dashboard',
  };
}

/**
 * Reads genuine Firestore usage counts using low-cost getCountFromServer() aggregation
 * ONLY when Firebase is configured & authenticated. Never fabricates usage metrics.
 */
export async function checkFirebaseUsageStatus(): Promise<FirebaseUsageStatus> {
  const checkedAt = new Date().toISOString();
  const isConfigured = hasFirebaseConfig();
  const cfg = getPublicFirebaseConfig();
  const db = getFirestoreDb();
  const auth = getFirebaseAuth();

  if (!isConfigured || !cfg || !db) {
    return {
      isConnected: false,
      isAuthConfigured: false,
      dataSourceMode: 'mock_data',
      planTarget: 'Spark Plan (Free)',
      projectId: null,
      lastCheckedAt: checkedAt,
      storedDocumentsCount: null,
      totalPostsInFirestore: null,
      connectedPagesInFirestore: null,
      lastFirestoreSyncAt: null,
      reasonIfUnavailable:
        'ยังไม่ได้ตั้งค่า Firebase Credentials — ระบบทำงานในโหมด Mock Data และไม่จำลองตัวเลขจาก Firestore',
    };
  }

  if (auth && !auth.currentUser) {
    return {
      isConnected: false,
      isAuthConfigured: true,
      dataSourceMode: 'mock_data',
      planTarget: 'Spark Plan (Free)',
      projectId: cfg.projectId,
      lastCheckedAt: checkedAt,
      storedDocumentsCount: null,
      totalPostsInFirestore: null,
      connectedPagesInFirestore: null,
      lastFirestoreSyncAt: null,
      reasonIfUnavailable:
        `เชื่อมต่อโปรเจกต์ ${cfg.projectId} แล้ว แต่ยังไม่ได้เข้าสู่ระบบ Firebase Authentication (กรุณาเข้าสู่ระบบด้วย Google เพื่ออ่านข้อมูลจริงจาก Firestore)`,
    };
  }

  try {
    const [
      postsCountSnap,
      pagesCountSnap,
      analysisCountSnap,
      dailyCountSnap,
      monthlyCountSnap,
      latestSyncSnap,
    ] = await Promise.all([
      getCountFromServer(collection(db, FIRESTORE_COLLECTIONS.POSTS)),
      getCountFromServer(collection(db, FIRESTORE_COLLECTIONS.FACEBOOK_PAGES)),
      getCountFromServer(collection(db, FIRESTORE_COLLECTIONS.POST_ANALYSIS)),
      getCountFromServer(collection(db, FIRESTORE_COLLECTIONS.DAILY_STATS)),
      getCountFromServer(collection(db, FIRESTORE_COLLECTIONS.MONTHLY_STATS)),
      getDocs(
        query(
          collection(db, FIRESTORE_COLLECTIONS.SYNC_LOGS),
          orderBy('syncedAt', 'desc'),
          limit(1)
        )
      ),
    ]);

    const totalPosts = postsCountSnap.data().count;
    const totalPages = pagesCountSnap.data().count;
    const totalAnalyses = analysisCountSnap.data().count;
    const totalDaily = dailyCountSnap.data().count;
    const totalMonthly = monthlyCountSnap.data().count;
    const latestSync = latestSyncSnap.docs[0]?.data()?.syncedAt as
      | string
      | undefined;

    return {
      isConnected: true,
      isAuthConfigured: true,
      dataSourceMode: 'firebase_firestore',
      planTarget: 'Spark Plan (Free)',
      projectId: cfg.projectId,
      lastCheckedAt: checkedAt,
      storedDocumentsCount:
        totalPosts + totalPages + totalAnalyses + totalDaily + totalMonthly,
      totalPostsInFirestore: totalPosts,
      connectedPagesInFirestore: totalPages,
      lastFirestoreSyncAt: latestSync ?? null,
      reasonIfUnavailable: '',
    };
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : 'ไม่สามารถเชื่อมต่อ Firestore ได้';
    return {
      isConnected: false,
      isAuthConfigured: true,
      dataSourceMode: 'mock_data',
      planTarget: 'Spark Plan (Free)',
      projectId: cfg.projectId,
      lastCheckedAt: checkedAt,
      storedDocumentsCount: null,
      totalPostsInFirestore: null,
      connectedPagesInFirestore: null,
      lastFirestoreSyncAt: null,
      reasonIfUnavailable: `เชื่อมต่อ Firestore (${cfg.projectId}) ไม่สำเร็จ: ${msg}`,
    };
  }
}
