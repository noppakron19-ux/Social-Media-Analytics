import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import {
  collection,
  doc,
  documentId,
  Firestore,
  getCountFromServer,
  getDoc,
  getDocs,
  getFirestore,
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
  FirestorePostDoc,
} from '../types/firestore';

/**
 * Client-side Firebase config reads ONLY public Web SDK env vars (VITE_FIREBASE_*).
 * Admin SDK Service Account Keys MUST NEVER exist in Frontend code.
 * In production, Java Spring Boot handles privileged Firestore sync & batch writes.
 */
function readPublicFirebaseConfig() {
  const apiKey = import.meta.env.VITE_FIREBASE_API_KEY as string | undefined;
  const projectId = import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined;
  const appId = import.meta.env.VITE_FIREBASE_APP_ID as string | undefined;
  const authDomain = import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined;
  const databaseId = import.meta.env.VITE_FIREBASE_DATABASE_ID as string | undefined;

  if (!apiKey || !projectId || !appId) {
    return null;
  }

  return {
    apiKey,
    projectId,
    appId,
    authDomain: authDomain ?? `${projectId}.firebaseapp.com`,
    databaseId,
  };
}

export function hasFirebaseClientConfig(): boolean {
  return readPublicFirebaseConfig() !== null;
}

let cachedDb: Firestore | null = null;

export function getFirestoreClient(): Firestore | null {
  if (cachedDb) return cachedDb;
  const cfg = readPublicFirebaseConfig();
  if (!cfg) return null;

  const existingApps = getApps();
  const app: FirebaseApp =
    existingApps.length > 0
      ? existingApps[0]
      : initializeApp({
          apiKey: cfg.apiKey,
          authDomain: cfg.authDomain,
          projectId: cfg.projectId,
          appId: cfg.appId,
        });

  cachedDb = cfg.databaseId
    ? getFirestore(app, cfg.databaseId)
    : getFirestore(app);
  return cachedDb;
}

/**
 * Spark-Plan Safe Query:
 * Uses one-time getDocs() (NO onSnapshot real-time listener),
 * bounded limit(), and deterministic cursor-based pagination (startAfter).
 */
export async function fetchPostsWithCursor(
  req: CursorPageRequest
): Promise<CursorPageResponse<FirestorePostDoc>> {
  const db = getFirestoreClient();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const pageSize = Math.min(Math.max(req.limit, 1), 50);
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

  const direction = req.sortOrder === 'asc' ? 'asc' : 'desc';
  constraints.push(orderBy('createdTime', direction));
  constraints.push(orderBy(documentId(), direction));

  if (req.cursor) {
    const cursorSnap = await getDoc(
      doc(db, FIRESTORE_COLLECTIONS.POSTS, req.cursor)
    );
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

  return {
    items,
    nextCursor: hasMore && lastDoc ? lastDoc.id : null,
    hasMore,
    readCountEstimate: snap.docs.length,
  };
}

/**
 * Spark-Plan Safe Dashboard Read:
 * Reads ONLY pre-aggregated daily_stats documents in the requested date range.
 */
export async function fetchDailyStatsRange(
  startDate: string,
  endDate: string
): Promise<FirestoreDailyStatsDoc[]> {
  const db = getFirestoreClient();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const q = query(
    collection(db, FIRESTORE_COLLECTIONS.DAILY_STATS),
    where('date', '>=', startDate),
    where('date', '<=', endDate),
    orderBy('date', 'asc'),
    limit(366)
  );

  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data() as FirestoreDailyStatsDoc);
}

/**
 * Spark-Plan Safe Dashboard Read:
 * Reads ONLY pre-aggregated monthly_stats documents in the requested month range.
 */
export async function fetchMonthlyStatsRange(
  startMonth: string,
  endMonth: string
): Promise<FirestoreMonthlyStatsDoc[]> {
  const db = getFirestoreClient();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const q = query(
    collection(db, FIRESTORE_COLLECTIONS.MONTHLY_STATS),
    where('month', '>=', startMonth),
    where('month', '<=', endMonth),
    orderBy('month', 'asc'),
    limit(36)
  );

  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data() as FirestoreMonthlyStatsDoc);
}

/**
 * Batch Write with Deduplication:
 * - Uses postId as document ID so 1 Post ID = 1 Post strictly.
 * - Checks existing docs to skip unchanged writes (saves Spark Plan write quota).
 * - Chunks writes in batches of <= 450 operations (Firestore max 500/batch).
 */
export async function upsertPostsBatchDeduplicated(
  incomingPosts: FirestorePostDoc[]
): Promise<{ inserted: number; updated: number; skipped: number }> {
  const db = getFirestoreClient();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  let inserted = 0;
  let updated = 0;
  let skipped = 0;

  const toWrite: FirestorePostDoc[] = [];

  for (const post of incomingPosts) {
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
      prev.aiSummary === post.aiSummary &&
      prev.analyzed === post.analyzed;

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

  return { inserted, updated, skipped };
}

/**
 * Fetches ONLY unanalyzed posts (analyzed == false) with strict limit
 * so AI / Ollama never wastes tokens or re-analyzes completed posts.
 */
export async function fetchPendingAnalysisPosts(
  maxBatch = 20
): Promise<FirestorePostDoc[]> {
  const db = getFirestoreClient();
  if (!db) {
    throw new Error('Firebase Firestore ยังไม่ได้ตั้งค่า Credentials');
  }

  const q = query(
    collection(db, FIRESTORE_COLLECTIONS.POSTS),
    where('analyzed', '==', false),
    orderBy('createdTime', 'desc'),
    limit(Math.min(maxBatch, 50))
  );

  const snap = await getDocs(q);
  return snap.docs.map((d) => d.data() as FirestorePostDoc);
}

/**
 * Computes retention cutoff dates without using Firestore TTL
 * (avoids features tied to Blaze/paid policies; executed on schedule by Spring Boot).
 */
export function getRetentionCleanupCutoffs(referenceDate = new Date()) {
  const postsCutoff = new Date(referenceDate);
  postsCutoff.setMonth(postsCutoff.getMonth() - 12);

  const syncLogsCutoff = new Date(referenceDate);
  syncLogsCutoff.setDate(syncLogsCutoff.getDate() - 90);

  return {
    postsBeforeIso: postsCutoff.toISOString(),
    syncLogsBeforeIso: syncLogsCutoff.toISOString(),
  };
}

/**
 * Reads genuine Firestore usage counts using low-cost getCountFromServer() aggregation
 * ONLY when Firebase is actually configured. Never fabricates usage metrics.
 */
export async function checkFirebaseUsageStatus(): Promise<FirebaseUsageStatus> {
  const checkedAt = new Date().toISOString();
  const cfg = readPublicFirebaseConfig();
  const db = getFirestoreClient();

  if (!cfg || !db) {
    return {
      isConnected: false,
      dataSourceMode: 'mock_data',
      planTarget: 'Spark Plan (Free)',
      projectId: null,
      lastCheckedAt: checkedAt,
      storedDocumentsCount: null,
      totalPostsInFirestore: null,
      connectedPagesInFirestore: null,
      lastFirestoreSyncAt: null,
      reasonIfUnavailable:
        'ยังไม่ได้ตั้งค่า Firebase Credentials (โหมด Mock Data) — ไม่สามารถตรวจสอบจำนวนเอกสารจาก Firestore ได้',
    };
  }

  try {
    const [postsCountSnap, pagesCountSnap, dailyCountSnap, monthlyCountSnap, latestSyncSnap] =
      await Promise.all([
        getCountFromServer(collection(db, FIRESTORE_COLLECTIONS.POSTS)),
        getCountFromServer(collection(db, FIRESTORE_COLLECTIONS.FACEBOOK_PAGES)),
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
    const totalDaily = dailyCountSnap.data().count;
    const totalMonthly = monthlyCountSnap.data().count;
    const latestSync = latestSyncSnap.docs[0]?.data()?.syncedAt as
      | string
      | undefined;

    return {
      isConnected: true,
      dataSourceMode: 'spring_boot_firestore',
      planTarget: 'Spark Plan (Free)',
      projectId: cfg.projectId,
      lastCheckedAt: checkedAt,
      storedDocumentsCount: totalPosts + totalPages + totalDaily + totalMonthly,
      totalPostsInFirestore: totalPosts,
      connectedPagesInFirestore: totalPages,
      lastFirestoreSyncAt: latestSync ?? null,
      reasonIfUnavailable: '',
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'ไม่สามารถเชื่อมต่อ Firestore ได้';
    return {
      isConnected: false,
      dataSourceMode: 'mock_data',
      planTarget: 'Spark Plan (Free)',
      projectId: cfg.projectId,
      lastCheckedAt: checkedAt,
      storedDocumentsCount: null,
      totalPostsInFirestore: null,
      connectedPagesInFirestore: null,
      lastFirestoreSyncAt: null,
      reasonIfUnavailable: `เชื่อมต่อ Firestore ไม่สำเร็จ (${msg}) — ระบบใช้ Mock Data ชั่วคราว`,
    };
  }
}
