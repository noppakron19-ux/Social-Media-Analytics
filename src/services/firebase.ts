import { FirebaseApp, getApps, initializeApp } from 'firebase/app';
import { Auth, getAuth } from 'firebase/auth';
import { Firestore, getFirestore } from 'firebase/firestore';

export interface PublicFirebaseConfig {
  apiKey: string;
  authDomain: string;
  projectId: string;
  appId: string;
  databaseId?: string;
}

/**
 * Reads ONLY Vite public client environment variables (VITE_FIREBASE_*).
 * NEVER hardcodes Firebase keys or includes Admin SDK Service Account credentials.
 */
export function getPublicFirebaseConfig(): PublicFirebaseConfig | null {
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

export function getEnvStatusChecklist() {
  return [
    {
      key: 'VITE_FIREBASE_API_KEY',
      present: Boolean(
        (import.meta.env.VITE_FIREBASE_API_KEY as string | undefined)?.trim()
      ),
    },
    {
      key: 'VITE_FIREBASE_AUTH_DOMAIN',
      present: Boolean(
        (import.meta.env.VITE_FIREBASE_AUTH_DOMAIN as string | undefined)?.trim()
      ),
    },
    {
      key: 'VITE_FIREBASE_PROJECT_ID',
      present: Boolean(
        (import.meta.env.VITE_FIREBASE_PROJECT_ID as string | undefined)?.trim()
      ),
    },
    {
      key: 'VITE_FIREBASE_APP_ID',
      present: Boolean(
        (import.meta.env.VITE_FIREBASE_APP_ID as string | undefined)?.trim()
      ),
    },
  ];
}
