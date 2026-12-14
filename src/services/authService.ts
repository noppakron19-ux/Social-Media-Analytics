import {
  GoogleAuthProvider,
  onAuthStateChanged,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  User,
} from 'firebase/auth';
import { UserRole } from '../types/analytics';
import { getFirebaseAuth, hasFirebaseConfig } from './firebase';

export interface AuthSessionState {
  isFirebaseAuthAvailable: boolean;
  isAuthenticated: boolean;
  uid: string | null;
  email: string | null;
  displayName: string | null;
  role: UserRole | null;
}

export const UNAUTHENTICATED_SESSION: AuthSessionState = {
  isFirebaseAuthAvailable: false,
  isAuthenticated: false,
  uid: null,
  email: null,
  displayName: null,
  role: null,
};

async function mapFirebaseUserToSession(
  user: User | null
): Promise<AuthSessionState> {
  const available = hasFirebaseConfig();
  if (!available || !user) {
    return {
      ...UNAUTHENTICATED_SESSION,
      isFirebaseAuthAvailable: available,
    };
  }

  let role: UserRole = 'viewer';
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
    role = 'viewer';
  }

  return {
    isFirebaseAuthAvailable: true,
    isAuthenticated: true,
    uid: user.uid,
    email: user.email,
    displayName: user.displayName ?? user.email ?? 'ผู้ใช้ Firebase',
    role,
  };
}

export function subscribeToAuthSession(
  onChange: (session: AuthSessionState) => void
): () => void {
  const auth = getFirebaseAuth();
  if (!auth) {
    onChange({ ...UNAUTHENTICATED_SESSION, isFirebaseAuthAvailable: false });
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
        'ยังไม่ได้ตั้งค่า Firebase Credentials (VITE_FIREBASE_*) — ไม่สามารถจำลองการล็อกอินได้',
    };
  }

  try {
    const provider = new GoogleAuthProvider();
    await signInWithPopup(auth, provider);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error
          ? err.message
          : 'เข้าสู่ระบบด้วย Google ไม่สำเร็จ',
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
        'ยังไม่ได้ตั้งค่า Firebase Credentials (VITE_FIREBASE_*) — ไม่สามารถจำลองการล็อกอินได้',
    };
  }

  try {
    await signInWithEmailAndPassword(auth, email, password);
    return { ok: true };
  } catch (err) {
    return {
      ok: false,
      error:
        err instanceof Error ? err.message : 'อีเมลหรือรหัสผ่านไม่ถูกต้อง',
    };
  }
}

export async function signOutFirebase(): Promise<void> {
  const auth = getFirebaseAuth();
  if (!auth) return;
  await signOut(auth);
}
