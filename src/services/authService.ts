import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { doc, getDoc, setDoc } from 'firebase/firestore';
import { UserRole } from '../types/analytics';
import {
  getFirebaseAuth,
  getFirestoreDb,
  hasFirebaseConfig,
} from './firebase';

export const BOOTSTRAPPED_ADMIN_EMAIL = 'Noppakron19@gmail.com';

export interface AuthSessionState {
  authReady: boolean;
  isFirebaseAuthAvailable: boolean;
  isAuthenticated: boolean;
  uid: string | null;
  email: string | null;
  emailVerified: boolean;
  displayName: string | null;
  role: UserRole | null;
}

export const UNAUTHENTICATED_SESSION: AuthSessionState = {
  authReady: false,
  isFirebaseAuthAvailable: false,
  isAuthenticated: false,
  uid: null,
  email: null,
  emailVerified: false,
  displayName: null,
  role: null,
};

function translateFirebaseAuthError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  if (raw.includes('auth/popup-blocked')) {
    return 'เบราว์เซอร์บล็อกหน้าต่าง Pop-up กรุณาอนุญาต Pop-up แล้วลองใหม่อีกครั้ง';
  }
  if (raw.includes('auth/popup-closed-by-user')) {
    return 'ยกเลิกการเข้าสู่ระบบก่อนเสร็จสิ้น';
  }
  if (raw.includes('auth/unauthorized-domain')) {
    return 'โดเมนนี้ยังไม่ได้เพิ่มใน Authorized Domains ของ Firebase Authentication';
  }
  if (
    raw.includes('auth/invalid-credential') ||
    raw.includes('auth/wrong-password') ||
    raw.includes('auth/user-not-found')
  ) {
    return 'อีเมลหรือรหัสผ่านไม่ถูกต้อง (หรือยังไม่ได้เปิดใช้งาน Email/Password ใน Firebase Console)';
  }
  if (raw.includes('auth/operation-not-allowed')) {
    return 'ผู้ให้บริการเข้าสู่ระบบนี้ยังไม่ได้เปิดใช้งานใน Firebase Authentication Console';
  }
  return raw;
}

async function resolveUserRoleAndProfile(user: User): Promise<UserRole> {
  const isBootstrappedAdmin =
    Boolean(user.email) &&
    user.email?.toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase() &&
    user.emailVerified;

  let role: UserRole = isBootstrappedAdmin ? 'admin' : 'viewer';

  // 1. Check Firebase Auth custom claim if present
  try {
    const tokenResult = await user.getIdTokenResult();
    const claimRole = tokenResult.claims.role;
    if (
      claimRole === 'admin' ||
      claimRole === 'analyst' ||
      claimRole === 'viewer'
    ) {
      role = claimRole;
    }
  } catch {
    // Keep default role
  }

  // 2. Sync/lookup Firestore `users/{uid}` RBAC document when email is verified
  const db = getFirestoreDb();
  if (db && user.emailVerified) {
    try {
      const userRef = doc(db, 'users', user.uid);
      const snap = await getDoc(userRef);

      if (snap.exists()) {
        const storedRole = snap.data()?.role;
        if (
          !isBootstrappedAdmin &&
          (storedRole === 'admin' ||
            storedRole === 'analyst' ||
            storedRole === 'viewer')
        ) {
          role = storedRole;
        }
      } else {
        await setDoc(userRef, {
          uid: user.uid,
          email: user.email ?? '',
          displayName: user.displayName ?? user.email ?? 'ผู้ใช้ Firebase',
          role: isBootstrappedAdmin ? 'admin' : 'viewer',
          createdAt: new Date().toISOString(),
        });
      }
    } catch {
      // Non-fatal if user doc read/create fails under restricted rules
    }
  }

  return role;
}

async function mapFirebaseUserToSession(
  user: User | null
): Promise<AuthSessionState> {
  const available = hasFirebaseConfig();
  if (!available || !user) {
    return {
      ...UNAUTHENTICATED_SESSION,
      authReady: true,
      isFirebaseAuthAvailable: available,
    };
  }

  const role = await resolveUserRoleAndProfile(user);

  return {
    authReady: true,
    isFirebaseAuthAvailable: true,
    isAuthenticated: true,
    uid: user.uid,
    email: user.email,
    emailVerified: user.emailVerified,
    displayName: user.displayName ?? user.email ?? 'ผู้ใช้ Firebase',
    role,
  };
}

export function subscribeToAuthSession(
  onChange: (session: AuthSessionState) => void
): () => void {
  const auth = getFirebaseAuth();
  if (!auth) {
    onChange({
      ...UNAUTHENTICATED_SESSION,
      authReady: true,
      isFirebaseAuthAvailable: false,
    });
    return () => {};
  }

  return onAuthStateChanged(auth, (user) => {
    void mapFirebaseUserToSession(user).then(onChange);
  });
}

export async function signInWithGoogle(): Promise<{
  ok: boolean;
  error?: string;
}> {
  const auth = getFirebaseAuth();
  if (!auth) {
    return {
      ok: false,
      error:
        'ยังไม่ได้ตั้งค่า Firebase Credentials — ไม่สามารถจำลองการล็อกอินได้',
    };
  }

  try {
    const provider = new GoogleAuthProvider();
    await signInWithPopup(auth, provider);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: translateFirebaseAuthError(err),
    };
  }
}

export async function signInWithEmail(
  email: string,
  password: string
): Promise<{ ok: boolean; error?: string }> {
  const auth = getFirebaseAuth();
  if (!auth) {
    return {
      ok: false,
      error:
        'ยังไม่ได้ตั้งค่า Firebase Credentials — ไม่สามารถจำลองการล็อกอินได้',
    };
  }

  try {
    await signInWithEmailAndPassword(auth, email, password);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error: translateFirebaseAuthError(err),
    };
  }
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth) return;
  await signOut(auth);
}
