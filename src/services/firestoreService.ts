import {
  collection,
  doc,
  documentId,
  getCountFromServer,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  QueryConstraint,
  startAfter,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  CursorPageRequest,
  CursorPageResponse,
  FirebaseUsageStatus,
  FIRESTORE_COLLECTIONS,
  FirestoreDailyStatsDoc,
  FirestoreMonthlyStatsDoc,
  FirestorePostAnalysisDoc,
  FirestorePostDoc,
} from '../types/firestore';
import {
  getFirebaseAuth,
  getFirestoreDb,
  getPublicFirebaseConfig,
  hasFirebaseConfig,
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

/**
 * Spark-Plan Safe Query:
 * - Uses one-time getDocs() (NO onSnapshot real-time listener)
 * - Enforces default limit = 20 (clamped 1..50)
 * - Uses deterministic cursor-based pagination (startAfter + documentId tie-breaker)
 * - Uses in-memory cache to prevent duplicate reads on identical filters
 */
export async function fetchPostsWithCursor(
  req: CursorPageRequest,
  options: { useCache?: boolean } = {}
): Promise<CursorPageResponse<FirestorePostDoc>> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials (VITE_FIREBASE_*)');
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
    constraints.push(where('createdTime', '<=', `${req.endDate}T23:59:59`));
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

  // Fetch 1 extra doc to determine hasMore without an extra count query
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
}

/**
 * Spark-Plan Safe Dashboard Read:
 * Reads ONLY pre-aggregated daily_stats documents in the requested date range,
 * backed by in-memory caching.
 */
export async function fetchDailyStatsRange(
  startDate: string,
  endDate: string,
  useCache = true
): Promise<FirestoreDailyStatsDoc[]> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials (VITE_FIREBASE_*)');
  }

  const cacheKey = `daily_stats:${startDate}:${endDate}`;
  if (useCache) {
    const cached = getFromMemoryCache<FirestoreDailyStatsDoc[]>(cacheKey);
    if (cached) return cached;
  }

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
}

/**
 * Spark-Plan Safe Dashboard Read:
 * Reads ONLY pre-aggregated monthly_stats documents in the requested month range,
 * backed by in-memory caching.
 */
export async function fetchMonthlyStatsRange(
  startMonth: string,
  endMonth: string,
  useCache = true
): Promise<FirestoreMonthlyStatsDoc[]> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials (VITE_FIREBASE_*)');
  }

  const cacheKey = `monthly_stats:${startMonth}:${endMonth}`;
  if (useCache) {
    const cached = getFromMemoryCache<FirestoreMonthlyStatsDoc[]>(cacheKey);
    if (cached) return cached;
  }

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
}

/**
 * Batch Write with strict 1 Post ID = 1 Post Deduplication:
 * - Deduplicates within the incoming array first
 * - Checks existing Firestore docs to skip unchanged writes (saves Spark Plan write quota)
 * - Chunks writes in batches of <= 450 operations (Firestore max 500/batch)
 */
export async function upsertPostsBatchDeduplicated(
  incomingPosts: FirestorePostDoc[]
): Promise<{ inserted: number; updated: number; skipped: number }> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials (VITE_FIREBASE_*)');
  }

  const dedupedIncoming = new Map<string, FirestorePostDoc>();
  let skipped = 0;

  for (const post of incomingPosts) {
    if (!post.postId) continue;
    if (dedupedIncoming.has(post.postId)) {
      skipped += 1;
      continue;
    }
    dedupedIncoming.set(post.postId, post);
  }

  let inserted = 0;
  let updated = 0;
  const toWrite: FirestorePostDoc[] = [];

  for (const post of dedupedIncoming.values()) {
    const ref = doc(db, FIRESTORE_COLLECTIONS.POSTS, post.postId);
    const existing = await getDoc(ref);

    if (!existing.exists()) {
      inserted += 1;
      toWrite.push(post);
      continue;
    }

    const prev = existing.data() as FirestorePostDoc;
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
    clearFirestoreMemoryCache('posts:');
  }

  return { inserted, updated, skipped };
}

/**
 * Batch Write for `post_analysis` collection + synchronized status flag on `posts/{postId}`.
 * Ensures completed analyses are persisted without duplicating or re-analyzing posts.
 */
export async function upsertPostAnalysisBatch(
  analyses: FirestorePostAnalysisDoc[]
): Promise<{ written: number }> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials (VITE_FIREBASE_*)');
  }

  if (analyses.length === 0) return { written: 0 };

  // Each item consumes 2 operations (post_analysis + posts status update), so chunk at 200 items (400 ops)
  const ITEM_CHUNK = 200;
  let written = 0;

  for (let i = 0; i < analyses.length; i += ITEM_CHUNK) {
    const batch = writeBatch(db);
    const chunk = analyses.slice(i, i + ITEM_CHUNK);
    for (const item of chunk) {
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

  clearFirestoreMemoryCache('posts:');
  return { written };
}

/**
 * Fetches ONLY unanalyzed posts (analyzed == false) with strict limit
 * so AI / Ollama never wastes tokens or re-analyzes completed posts.
 */
export async function fetchPendingAnalysisPosts(
  maxBatch = 20
): Promise<FirestorePostDoc[]> {
  const db = getFirestoreDb();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials (VITE_FIREBASE_*)');
  }

  const q = query(
    collection(db, FIRESTORE_COLLECTIONS.POSTS),
    where('analyzed', '==', false),
    orderBy('createdTime', 'desc'),
    limit(Math.min(Math.max(maxBatch, 1), 50))
  );

  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data() as FirestorePostDoc);
}

/**
 * Computes retention cutoff dates WITHOUT using Firestore TTL
 * (avoids features tied to Blaze/paid policies; executed on schedule or admin cleanup).
 */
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
 * ONLY when Firebase is actually configured. Never fabricates usage metrics.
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
        'ยังไม่ได้ตั้งค่า Firebase Credentials (VITE_FIREBASE_*) — ระบบทำงานในโหมด Mock Data และไม่จำลองตัวเลขจาก Firestore',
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
        'ตรวจพบการตั้งค่า Firebase Project แล้ว แต่ยังไม่ได้เข้าสู่ระบบ Firebase Authentication (Security Rules กำหนดให้อ่านได้เมื่อ request.auth != null)',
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
      reasonIfUnavailable: `เชื่อมต่อ Firestore ไม่สำเร็จ (${msg}) — ระบบแสดงผลด้วย Mock Data ชั่วคราว`,
    };
  }
}
