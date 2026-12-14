import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import { Auth, getAuth } from 'firebase/auth';
import { doc, Firestore, getDocFromServer, getFirestore } from 'firebase/firestore';
import firebaseAppletConfig from '../../firebase-applet-config.json';

export interface PublicFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  databaseId?: string;
}

export type FirebaseConfigSource = 'env' | 'firebase-applet-config.json' | 'none';

export enum OperationType {
  CREATE = 'create',
  UPDATE = 'update',
  DELETE = 'delete',
  LIST = 'list',
  GET = 'get',
  WRITE = 'write',
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    userId?: string | null;
    email?: string | null;
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
    tenantId?: string | null;
    providerInfo?: Array<{
      providerId?: string | null;
      email?: string | null;
    }>;
  };
}

function readEnvConfig(): PublicFirebaseConfig | null {
  const apiKey = (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined)?.trim();
  const authDomain = (
    import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined
  )?.trim();
  const projectId = (
    import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined
  )?.trim();
  const appId = (import.meta.env.VITE_FIREBASE_APP_ID as string | undefined)?.trim();
  const databaseId = (
    import.meta.env.VITE_FIREBASE_DATABASE_ID as string | undefined
  )?.trim();

  if (!apiKey || !authDomain || !projectId || !appId) {
    return null;
  }

  return {
    apiKey,
    authDomain,
    projectId,
    appId,
    databaseId: databaseId || undefined,
  };
}

function readAppletJsonConfig(): PublicFirebaseConfig | null {
  const cfg = firebaseAppletConfig as {
    apiKey?: string;
    authDomain?: string;
    projectId?: string;
    appId?: string;
    firestoreDatabaseId?: string;
  };

  if (
    !cfg?.apiKey ||
    !cfg?.authDomain ||
    !cfg?.projectId ||
    !cfg?.appId ||
    cfg.projectId === 'remixed-project-id'
  ) {
    return null;
  }

  return {
    apiKey: cfg.apiKey,
    authDomain: cfg.authDomain,
    projectId: cfg.projectId,
    appId: cfg.appId,
    databaseId: cfg.firestoreDatabaseId || undefined,
  };
}

export function getFirebaseConfigSource(): FirebaseConfigSource {
  if (readEnvConfig()) return 'env';
  if (readAppletJsonConfig()) return 'firebase-applet-config.json';
  return 'none';
}

/**
 * Reads public Firebase Web SDK config from VITE_FIREBASE_* env vars first (for Vercel),
 * falling back to firebase-applet-config.json provisioned by AI Studio.
 * NEVER hardcodes Admin SDK Service Account credentials.
 */
export function getPublicFirebaseConfig(): PublicFirebaseConfig | null {
  return readEnvConfig() ?? readAppletJsonConfig();
}

export function hasFirebaseConfig(): boolean {
  return getPublicFirebaseConfig() !== null;
}

let cachedApp: FirebaseApp | null = null;
let cachedDb: Firestore | null = null;
let cachedAuth: Auth | null = null;

export function getFirebaseApp(): FirebaseApp | null {
  if (cachedApp) return cachedApp;
  const cfg = getPublicFirebaseConfig();
  if (!cfg) return null;

  const existing = getApps();
  cachedApp =
    existing.length > 0
      ? existing[0]
      : initializeApp({
          apiKey: cfg.apiKey,
          authDomain: cfg.authDomain,
          projectId: cfg.projectId,
          appId: cfg.appId,
        });

  return cachedApp;
}

export function getFirestoreDb(): Firestore | null {
  if (cachedDb) return cachedDb;
  const app = getFirebaseApp();
  const cfg = getPublicFirebaseConfig();
  if (!app || !cfg) return null;

  cachedDb = cfg.databaseId
    ? getFirestore(app, cfg.databaseId)
    : getFirestore(app);
  return cachedDb;
}

export function getFirebaseAuth(): Auth | null {
  if (cachedAuth) return cachedAuth;
  const app = getFirebaseApp();
  if (!app) return null;

  cachedAuth = getAuth(app);
  return cachedAuth;
}

/**
 * Structured Firestore error wrapper matching error-handling-and-sdk.md.
 */
export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const auth = getFirebaseAuth();
  const errInfo: FirestoreErrorInfo = {
    error: error instanceof Error ? error.message : String(error),
    authInfo: {
      userId: auth?.currentUser?.uid,
      email: auth?.currentUser?.email,
      emailVerified: auth?.currentUser?.emailVerified,
      isAnonymous: auth?.currentUser?.isAnonymous,
      tenantId: auth?.currentUser?.tenantId,
      providerInfo:
        auth?.currentUser?.providerData?.map((provider) => ({
          providerId: provider.providerId,
          email: provider.email,
        })) || [],
    },
    operationType,
    path,
  };
  console.error('Firestore Error: ', JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

/**
 * Startup Firestore connection validation per error-handling-and-sdk.md.
 */
export async function testFirestoreConnection(): Promise<{
  reachable: boolean;
  error?: string;
}> {
  const db = getFirestoreDb();
  if (!db) {
    return { reachable: false, error: 'Firebase configuration not found' };
  }

  try {
    await getDocFromServer(doc(db, 'test', 'connection'));
    return { reachable: true };
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes('the client is offline')
    ) {
      console.error('Please check your Firebase configuration.');
      return {
        reachable: false,
        error: 'การเชื่อมต่อ Firestore ล้มเหลว (the client is offline)',
      };
    }
    return { reachable: true };
  }
}

export function getEnvStatusChecklist() {
  const source = getFirebaseConfigSource();
  const resolved = getPublicFirebaseConfig();
  return [
    {
      key: 'VITE_FIREBASE_API_KEY',
      present: Boolean(
        (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined)?.trim() ||
          (source === 'firebase-applet-config.json' && resolved?.apiKey)
      ),
      fromFallback:
        !(import.meta.env.VITE_FIREBASE_API_KEY as string | undefined)?.trim() &&
        source === 'firebase-applet-config.json',
    },
    {
      key: 'VITE_FIREBASE_AUTH_DOMAIN',
      present: Boolean(
        (
          import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined
        )?.trim() ||
          (source === 'firebase-applet-config.json' && resolved?.authDomain)
      ),
      fromFallback:
        !(
          import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined
        )?.trim() && source === 'firebase-applet-config.json',
    },
    {
      key: 'VITE_FIREBASE_PROJECT_ID',
      present: Boolean(
        (
          import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined
        )?.trim() ||
          (source === 'firebase-applet-config.json' && resolved?.projectId)
      ),
      fromFallback:
        !(
          import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined
        )?.trim() && source === 'firebase-applet-config.json',
    },
    {
      key: 'VITE_FIREBASE_APP_ID',
      present: Boolean(
        (import.meta.env.VITE_FIREBASE_APP_ID as string | undefined)?.trim() ||
          (source === 'firebase-applet-config.json' && resolved?.appId)
      ),
      fromFallback:
        !(import.meta.env.VITE_FIREBASE_APP_ID as string | undefined)?.trim() &&
        source === 'firebase-applet-config.json',
    },
    {
      key: 'VITE_FIREBASE_DATABASE_ID',
      present: Boolean(
        (
          import.meta.env.VITE_FIREBASE_DATABASE_ID as string | undefined
        )?.trim() ||
          (source === 'firebase-applet-config.json' && resolved?.databaseId)
      ),
      fromFallback:
        !(
          import.meta.env.VITE_FIREBASE_DATABASE_ID as string | undefined
        )?.trim() && source === 'firebase-applet-config.json',
    },
  ];
}
