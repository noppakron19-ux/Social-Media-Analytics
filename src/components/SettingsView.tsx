import { FormEvent, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  Cpu,
  Database,
  Facebook,
  Globe,
  HardDrive,
  KeyRound,
  LogOut,
  RefreshCw,
  Server,
  ShieldCheck,
  Trash2,
  UploadCloud,
} from 'lucide-react';
import { SystemSettings } from '../types/analytics';
import {
  FirebaseUsageStatus,
  REQUIRED_COMPOSITE_INDEXES,
} from '../types/firestore';
import {
  AuthSessionState,
  signInWithEmail,
  signInWithGoogle,
  signOutFirebase,
} from '../services/authService';
import {
  getEnvStatusChecklist,
  getFirebaseConfigSource,
  getPublicFirebaseConfig,
} from '../services/firebase';
import {
  checkFirebaseUsageStatus,
  clearFirestoreMemoryCache,
  getFirestoreCacheStats,
} from '../services/firestoreService';
import { FUTURE_BACKEND_ENDPOINTS } from '../services/apiClient';
import { formatNumber, formatThaiDate } from '../services/postAnalyzer';

interface SettingsViewProps {
  settings: SystemSettings;
  onSaveSettings: (next: SystemSettings) => void;
  authSession: AuthSessionState;
  mockPostsCount: number;
  mockPagesCount: number;
  mockLastSyncAt: string | null;
  isUsingLiveFirestore: boolean;
  onSeedFirestore: () => Promise<{
    postsResult: { inserted: number; updated: number; skipped: number };
    analysesWritten: number;
  }>;
  onRefreshFirestore: () => Promise<{ hasData: boolean }>;
}

const FIRESTORE_COLLECTION_SPEC = `// Firebase Cloud Firestore Collections (Spark Plan / Enterprise Free Tier)
1. facebook_pages/{pageId}
   - pageId, pageName, pageUrl, isActive, lastSyncAt, createdAt

2. posts/{postId}  // Document ID = Facebook Post ID (1 Post ID = 1 โพสต์)
   - postId, pageId, message, createdTime, postType
   - permalinkUrl, mediaUrl (URL เท่านั้น ไม่ใช้ Firebase Storage)
   - categoryId, likeCount, commentCount, shareCount
   - analyzed, analysisStatus, updatedAt

3. categories/{categoryId}
   - categoryId, categoryName, description

4. post_analysis/{postId}  // ผลวิเคราะห์ AI แยกเก็บเพื่อไม่วิเคราะห์ซ้ำ
   - postId, categoryId, aiSummary, keywords, analyzedAt

5. daily_stats/{YYYY-MM-DD}  // สรุปรายวันลด Reads หน้า Dashboard
   - date, totalPosts, postTypeSummary, categorySummary

6. monthly_stats/{YYYY-MM}  // สรุปรายเดือนลด Reads กราฟแนวโน้ม
   - month, totalPosts, postTypeSummary, categorySummary

7. sync_logs/{logId}
   - pageId, syncStatus, newPosts, updatedPosts, errorMessage, syncedAt

8. users/{uid}  // RBAC Role & User Profile (admin / analyst / viewer)
   - uid, email, displayName, role, createdAt`;

export default function SettingsView({
  settings,
  onSaveSettings,
  authSession,
  mockPostsCount,
  mockPagesCount,
  mockLastSyncAt,
  isUsingLiveFirestore,
  onSeedFirestore,
  onRefreshFirestore,
}: SettingsViewProps) {
  const [form, setForm] = useState<SystemSettings>(settings);
  const [saved, setSaved] = useState(false);
  const [usage, setUsage] = useState<FirebaseUsageStatus | null>(null);
  const [checkingUsage, setCheckingUsage] = useState(false);

  const [emailInput, setEmailInput] = useState('');
  const [passwordInput, setPasswordInput] = useState('');
  const [authLoading, setAuthLoading] = useState(false);
  const [authFeedback, setAuthFeedback] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);
  const [seedFeedback, setSeedFeedback] = useState<string | null>(null);
  const [cacheEntries, setCacheEntries] = useState(
    () => getFirestoreCacheStats().activeEntries
  );

  const envChecklist = getEnvStatusChecklist();
  const configSource = getFirebaseConfigSource();
  const activeFirebaseConfig = getPublicFirebaseConfig();

  const runUsageCheck = async () => {
    setCheckingUsage(true);
    try {
      const status = await checkFirebaseUsageStatus();
      setUsage(status);
      setCacheEntries(getFirestoreCacheStats().activeEntries);
    } finally {
      setCheckingUsage(false);
    }
  };

  useEffect(() => {
    void runUsageCheck();
  }, [authSession.isAuthenticated, authSession.uid]);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSaveSettings(form);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

  const handleGoogleLogin = async () => {
    setAuthLoading(true);
    setAuthFeedback(null);
    const res = await signInWithGoogle();
    if (!res.ok && res.error) {
      setAuthFeedback(res.error);
    }
    setAuthLoading(false);
  };

  const handleEmailLogin = async (e: FormEvent) => {
    e.preventDefault();
    if (!emailInput.trim() || !passwordInput) return;
    setAuthLoading(true);
    setAuthFeedback(null);
    const res = await signInWithEmail(emailInput.trim(), passwordInput);
    if (!res.ok && res.error) {
      setAuthFeedback(res.error);
    } else {
      setPasswordInput('');
    }
    setAuthLoading(false);
  };

  const handleSignOut = async () => {
    setAuthLoading(true);
    setAuthFeedback(null);
    await signOutFirebase();
    clearFirestoreMemoryCache();
    setCacheEntries(0);
    setAuthLoading(false);
  };

  const handleSeedClick = async () => {
    setSeeding(true);
    setSeedFeedback(null);
    try {
      const res = await onSeedFirestore();
      await runUsageCheck();
      setSeedFeedback(
        `อัปโหลดข้อมูลลง Firestore (${activeFirebaseConfig?.projectId ?? ''}) สำเร็จ: เพิ่มใหม่ ${res.postsResult.inserted} โพสต์, อัปเดต ${res.postsResult.updated} โพสต์, ข้ามซ้ำ ${res.postsResult.skipped} โพสต์ และบันทึกผลวิเคราะห์ ${res.analysesWritten} รายการ`
      );
    } catch (err) {
      setSeedFeedback(
        `ไม่สามารถบันทึกข้อมูลขึ้น Firestore ได้: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    } finally {
      setSeeding(false);
    }
  };

  const canSeed =
    authSession.isAuthenticated && authSession.role === 'admin';

  return (
    <div className="space-y-6">
      {/* Firebase Spark Plan Usage & Connection Monitor */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-3 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <HardDrive className="h-4.5 w-4.5 text-blue-600" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                ตรวจสอบสถานะ Firebase Cloud Firestore และการใช้งาน (Spark Plan)
              </h2>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              สถาปัตยกรรม Firebase BaaS ({configSource !== 'none' ? `เชื่อมต่อ Config จาก ${configSource}` : 'ยังไม่พบ Config'}) ไม่ใช้ Real-time Listener และไม่จำลองตัวเลข Usage
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 self-start sm:self-auto">
            {canSeed && (
              <button
                type="button"
                onClick={() => void handleSeedClick()}
                disabled={seeding}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-50 whitespace-nowrap"
              >
                <UploadCloud className="h-3.5 w-3.5" />
                {seeding ? 'กำลังซิงค์ข้อมูล...' : 'นำเข้าข้อมูลชุดเริ่มต้นขึ้น Firestore'}
              </button>
            )}
            <button
              type="button"
              onClick={() => {
                clearFirestoreMemoryCache();
                setCacheEntries(0);
              }}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 whitespace-nowrap"
            >
              <Trash2 className="h-3.5 w-3.5" />
              ล้าง Cache ({cacheEntries})
            </button>
            <button
              type="button"
              onClick={() => {
                void runUsageCheck();
                if (authSession.isAuthenticated) {
                  void onRefreshFirestore();
                }
              }}
              disabled={checkingUsage}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${checkingUsage ? 'animate-spin' : ''}`} />
              {checkingUsage ? 'กำลังตรวจสอบ...' : 'ตรวจสอบสถานะอีกครั้ง'}
            </button>
          </div>
        </div>

        {/* Honest Connection Notice */}
        <div
          className={`flex items-start gap-3 p-3.5 rounded-lg border text-xs leading-relaxed ${
            usage?.isConnected
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-amber-50 border-amber-200 text-amber-900'
          }`}
        >
          {usage?.isConnected ? (
            <ShieldCheck className="h-4.5 w-4.5 text-emerald-700 shrink-0 mt-0.5" />
          ) : (
            <AlertTriangle className="h-4.5 w-4.5 text-amber-700 shrink-0 mt-0.5" />
          )}
          <div>
            <div className="font-semibold">
              {usage?.isConnected
                ? `เชื่อมต่อ Firebase Project: ${usage.projectId} สำเร็จ (Database: ${
                    activeFirebaseConfig?.databaseId ?? '(default)'
                  })`
                : activeFirebaseConfig
                  ? `พร้อมเชื่อมต่อ Firebase Project: ${activeFirebaseConfig.projectId} — กรุณาเข้าสู่ระบบ Firebase Authentication ด้านล่าง`
                  : 'ยังไม่ได้เชื่อมต่อ Firebase Cloud Firestore — ระบบกำลังแสดงผลด้วย Mock Data'}
            </div>
            {!usage?.isConnected && (
              <p className="mt-0.5">
                {usage?.reasonIfUnavailable ??
                  'ยังไม่พบการตั้งค่า Firebase Credentials จึงไม่สามารถดึงจำนวนเอกสารจริงจาก Firestore ได้'}
              </p>
            )}
            {usage?.isConnected && usage.storedDocumentsCount === 0 && (
              <p className="mt-0.5">
                ฐานข้อมูล Firestore ในโปรเจกต์ {usage.projectId} ยังว่างอยู่ (0 เอกสาร) — สามารถกดปุ่ม &quot;นำเข้าข้อมูลชุดเริ่มต้นขึ้น Firestore&quot; ด้านบนเพื่อบันทึกชุดข้อมูลเริ่มต้นได้
              </p>
            )}
          </div>
        </div>

        {seedFeedback && (
          <div className="p-3 rounded-lg bg-blue-50 border border-blue-200 text-xs text-blue-900">
            {seedFeedback}
          </div>
        )}

        {/* Usage Metrics Grid (Never fabricates Firestore numbers!) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-xs text-slate-500 block">สถานะการเชื่อมต่อ Firebase</span>
            <span
              className={`mt-1 block text-sm font-semibold ${
                usage?.isConnected ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {usage?.isConnected ? 'เชื่อมต่อแล้ว (Connected)' : 'รอการเข้าสู่ระบบ / เชื่อมต่อ'}
            </span>
            <span className="mt-1 block text-[11px] text-slate-500 font-mono truncate">
              Project: {activeFirebaseConfig?.projectId ?? '-'}
            </span>
          </div>

          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-xs text-slate-500 block">โหมดข้อมูลที่ใช้งาน</span>
            <span className="mt-1 block text-sm font-semibold text-slate-900">
              {isUsingLiveFirestore
                ? 'Real Data (Firebase Cloud Firestore)'
                : 'Mock Data (ข้อมูลตัวอย่างในเครื่อง)'}
            </span>
            <span className="mt-1 block text-[11px] text-slate-500">
              Firebase Storage: ปิดใช้งาน (เก็บเฉพาะ URL)
            </span>
          </div>

          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-xs text-slate-500 block">จำนวนเอกสารที่จัดเก็บ (Firestore)</span>
            <span className="mt-1 block text-sm font-semibold text-slate-900 tabular-nums">
              {usage?.storedDocumentsCount !== null &&
              usage?.storedDocumentsCount !== undefined
                ? `${formatNumber(usage.storedDocumentsCount)} เอกสาร`
                : 'ไม่สามารถตรวจสอบได้'}
            </span>
            <span className="mt-1 block text-[11px] text-slate-500">
              {usage?.isConnected
                ? 'นับรวมจาก Collections หลักด้วย getCountFromServer'
                : 'ต้องเข้าสู่ระบบ Firebase ก่อนจึงจะอ่านจำนวนเอกสารได้'}
            </span>
          </div>

          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-xs text-slate-500 block">จำนวนโพสต์ทั้งหมด</span>
            <span className="mt-1 block text-sm font-semibold text-slate-900 tabular-nums">
              {usage?.totalPostsInFirestore !== null &&
              usage?.totalPostsInFirestore !== undefined
                ? `${formatNumber(usage.totalPostsInFirestore)} โพสต์ (Firestore)`
                : 'ไม่สามารถตรวจสอบได้ (Firestore)'}
            </span>
            <span className="mt-1 block text-[11px] text-slate-500 tabular-nums">
              ข้อมูลที่แสดงบนหน้าจอตอนนี้: {formatNumber(mockPostsCount)} โพสต์
            </span>
          </div>

          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-xs text-slate-500 block">จำนวน Pages ที่เชื่อมต่อ</span>
            <span className="mt-1 block text-sm font-semibold text-slate-900 tabular-nums">
              {usage?.connectedPagesInFirestore !== null &&
              usage?.connectedPagesInFirestore !== undefined
                ? `${formatNumber(usage.connectedPagesInFirestore)} เพจ (Firestore)`
                : 'ไม่สามารถตรวจสอบได้ (Firestore)'}
            </span>
            <span className="mt-1 block text-[11px] text-slate-500 tabular-nums">
              ข้อมูลที่แสดงบนหน้าจอตอนนี้: {formatNumber(mockPagesCount)} เพจ
            </span>
          </div>

          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-xs text-slate-500 block">วันที่ Sync ล่าสุด</span>
            <span className="mt-1 block text-sm font-semibold text-slate-900 tabular-nums">
              {usage?.isConnected
                ? usage.lastFirestoreSyncAt
                  ? formatThaiDate(usage.lastFirestoreSyncAt, true)
                  : 'ยังไม่มีประวัติ Sync'
                : 'ไม่สามารถตรวจสอบได้ (Firestore)'}
            </span>
            <span className="mt-1 block text-[11px] text-slate-500 tabular-nums">
              {mockLastSyncAt
                ? `เวลาซิงค์ล่าสุดในชุดข้อมูล: ${formatThaiDate(mockLastSyncAt, true)}`
                : 'ไม่มีข้อมูลเวลาซิงค์'}
            </span>
          </div>
        </div>
      </section>

      {/* Firebase Authentication & Environment Checklist */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
          <div className="flex items-center justify-between gap-2 pb-3 border-b border-slate-100">
            <div className="flex items-center gap-2">
              <KeyRound className="h-4.5 w-4.5 text-blue-600" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Firebase Authentication (Google Login พร้อมใช้งาน)
              </h2>
            </div>
            <span className="text-xs font-medium text-slate-500">
              {authSession.isAuthenticated
                ? `Role: ${authSession.role ?? 'viewer'}`
                : authSession.isFirebaseAuthAvailable
                  ? 'พร้อมเข้าสู่ระบบ'
                  : 'ยังไม่ตั้งค่า SDK'}
            </span>
          </div>

          {!authSession.isFirebaseAuthAvailable ? (
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
              ยังไม่พบ Firebase Config จึงปิดปุ่มเข้าสู่ระบบไว้
            </div>
          ) : authSession.isAuthenticated ? (
            <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200 flex items-center justify-between gap-4">
              <div className="text-xs space-y-1 min-w-0">
                <div className="font-semibold text-emerald-900 truncate">
                  เข้าสู่ระบบแล้ว: {authSession.displayName}
                </div>
                <div className="text-emerald-800 font-mono truncate">
                  UID: {authSession.uid} · สิทธิ์: {authSession.role ?? 'viewer'}
                </div>
              </div>
              <button
                type="button"
                onClick={() => void handleSignOut()}
                disabled={authLoading}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-emerald-300 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 shrink-0"
              >
                <LogOut className="h-3.5 w-3.5" />
                ออกจากระบบ
              </button>
            </div>
          ) : (
            <div className="space-y-3">
              <button
                type="button"
                onClick={() => void handleGoogleLogin()}
                disabled={authLoading}
                className="w-full h-10 rounded-lg bg-blue-600 text-white text-xs font-semibold hover:bg-blue-700 disabled:opacity-50"
              >
                เข้าสู่ระบบด้วย Google (แนะนำ — พร้อมใช้งานทันที)
              </button>

              <form onSubmit={handleEmailLogin} className="grid grid-cols-1 sm:grid-cols-12 gap-2">
                <input
                  type="email"
                  value={emailInput}
                  onChange={(e) => setEmailInput(e.target.value)}
                  placeholder="อีเมลผู้ใช้ Firebase"
                  className="sm:col-span-5 h-9 px-3 rounded-lg border border-slate-200 text-xs focus:outline-none focus:border-blue-600"
                />
                <input
                  type="password"
                  value={passwordInput}
                  onChange={(e) => setPasswordInput(e.target.value)}
                  placeholder="รหัสผ่าน"
                  className="sm:col-span-4 h-9 px-3 rounded-lg border border-slate-200 text-xs focus:outline-none focus:border-blue-600"
                />
                <button
                  type="submit"
                  disabled={authLoading}
                  className="sm:col-span-3 h-9 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 disabled:opacity-50"
                >
                  เข้าสู่ระบบ
                </button>
              </form>
              <p className="text-[11px] text-slate-500">
                หมายเหตุ: การเข้าสู่ระบบด้วย Email/Password ต้องเปิดใช้งาน Provider ใน Firebase Authentication Console ก่อน
              </p>
            </div>
          )}

          {authFeedback && (
            <p className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded-lg px-3 py-2">
              {authFeedback}
            </p>
          )}
        </div>

        {/* Config & Vercel Checklist */}
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Globe className="h-4.5 w-4.5 text-blue-600" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              สถานะ Firebase Config &amp; Vercel Environment
            </h2>
          </div>

          <div className="divide-y divide-slate-100 text-xs">
            {envChecklist.map((item) => (
              <div
                key={item.key}
                className="py-2 flex items-center justify-between gap-2"
              >
                <span className="font-mono text-slate-800">{item.key}</span>
                <span
                  className={`inline-flex items-center gap-1 font-medium ${
                    item.present ? 'text-emerald-700' : 'text-slate-400'
                  }`}
                >
                  {item.present ? (
                    <>
                      <CheckCircle2 className="h-3.5 w-3.5" />
                      {item.fromFallback ? 'พร้อมใช้ (Applet Config)' : 'ตั้งค่าแล้ว (Env)'}
                    </>
                  ) : (
                    'ยังไม่ได้ตั้งค่า'
                  )}
                </span>
              </div>
            ))}
          </div>

          <p className="text-[11px] text-slate-500 leading-relaxed pt-1 border-t border-slate-100">
            โปรเจกต์ปัจจุบัน: <span className="font-mono">{activeFirebaseConfig?.projectId ?? '-'}</span> ·
            Database: <span className="font-mono">{activeFirebaseConfig?.databaseId ?? '(default)'}</span>
          </p>
        </div>
      </section>

      <form onSubmit={handleSubmit} className="space-y-6">
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          {/* Meta Graph API & Spark Plan Retention Config */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
            <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
              <Facebook className="h-4.5 w-4.5 text-blue-600" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                ตั้งค่า Meta Graph API และนโยบาย Spark Plan
              </h2>
            </div>

            <div className="space-y-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Graph API Base URL
                  </label>
                  <input
                    type="text"
                    value={form.metaApiBaseUrl}
                    onChange={(e) =>
                      setForm({ ...form, metaApiBaseUrl: e.target.value })
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm font-mono focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    API Version
                  </label>
                  <input
                    type="text"
                    value={form.metaGraphApiVersion}
                    onChange={(e) =>
                      setForm({ ...form, metaGraphApiVersion: e.target.value })
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm font-mono focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    รอบ Sync (นาที)
                  </label>
                  <input
                    type="number"
                    min={15}
                    max={1440}
                    value={form.syncIntervalMinutes}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        syncIntervalMinutes: Number(e.target.value) || 60,
                      })
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    เก็บโพสต์สูงสุด (เดือน)
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={12}
                    value={form.postRetentionMonths}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        postRetentionMonths: Math.min(
                          12,
                          Math.max(1, Number(e.target.value) || 12)
                        ),
                      })
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    เก็บ Sync Logs (วัน)
                  </label>
                  <input
                    type="number"
                    min={7}
                    max={90}
                    value={form.syncLogRetentionDays}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        syncLogRetentionDays: Math.min(
                          90,
                          Math.max(7, Number(e.target.value) || 90)
                        ),
                      })
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.autoDeduplicateByPostId}
                  onChange={(e) =>
                    setForm({ ...form, autoDeduplicateByPostId: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  ตรวจ Post ID ซ้ำก่อน Batch Write และเขียนเฉพาะโพสต์ใหม่หรือโพสต์ที่มีการเปลี่ยนแปลง
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.useSummaryCollectionsForDashboard}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      useSummaryCollectionsForDashboard: e.target.checked,
                    })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  ให้ Dashboard อ่านจาก <span className="font-mono">daily_stats</span> และ{' '}
                  <span className="font-mono">monthly_stats</span> เพื่อลด Reads บน Spark Plan
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.enableMemoryCache}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      enableMemoryCache: e.target.checked,
                    })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  เปิดใช้งาน In-Memory Cache ใน Frontend เพื่อลดการอ่าน Firestore ซ้ำเมื่อสลับหน้าจอ
                </span>
              </label>
            </div>
          </section>

          {/* Ollama & Optional Future Backend Config */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
            <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
              <Cpu className="h-4.5 w-4.5 text-blue-600" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                Local AI (Ollama) และ Self-Hosted Backend ในอนาคต (Optional)
              </h2>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Future Self-Hosted Backend URL (เว้นว่างได้เมื่อใช้ Firebase BaaS โดยตรง)
                </label>
                <input
                  type="text"
                  value={form.futureBackendApiBaseUrl}
                  placeholder="เช่น http://localhost:8080 (ยังไม่จำเป็นต้องเปิดใช้งาน)"
                  onChange={(e) =>
                    setForm({ ...form, futureBackendApiBaseUrl: e.target.value })
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm font-mono placeholder:text-slate-400 focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Ollama Endpoint
                  </label>
                  <input
                    type="text"
                    value={form.ollamaEndpoint}
                    onChange={(e) =>
                      setForm({ ...form, ollamaEndpoint: e.target.value })
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm font-mono focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-600 mb-1">
                    Ollama Model
                  </label>
                  <select
                    value={form.ollamaModel}
                    onChange={(e) =>
                      setForm({ ...form, ollamaModel: e.target.value })
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm font-mono focus:outline-none focus:border-blue-600"
                  >
                    <option value="llama3.1:8b">llama3.1:8b</option>
                    <option value="typhoon-v2:8b">typhoon-v2:8b</option>
                    <option value="qwen2.5:7b">qwen2.5:7b</option>
                    <option value="gemma2:9b">gemma2:9b</option>
                  </select>
                </div>
              </div>

              <label className="flex items-start gap-2.5 pt-1 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.ollamaEnabled}
                  onChange={(e) =>
                    setForm({ ...form, ollamaEnabled: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  วิเคราะห์ด้วย Ollama เฉพาะโพสต์ใหม่ (<span className="font-mono">analyzed=false</span>) และบันทึกผลลง{' '}
                  <span className="font-mono">post_analysis</span>
                </span>
              </label>

              <p className="text-[11px] text-slate-500 leading-relaxed pt-1">
                ปัจจุบันระบบทำงานแบบ Firebase BaaS ({activeFirebaseConfig?.projectId ?? 'Spark Plan'}) โดยตรง
                และสามารถเพิ่ม Server สำหรับ Meta Graph API + Ollama ภายหลังได้ทันทีผ่านตัวแปร{' '}
                <span className="font-mono">VITE_BACKEND_API_URL</span>
              </p>
            </div>
          </section>
        </div>

        <div className="flex items-center justify-end gap-3">
          {saved && (
            <span className="inline-flex items-center gap-1 text-xs font-medium text-emerald-700">
              <Check className="h-4 w-4" />
              บันทึกการตั้งค่าเรียบร้อยแล้ว
            </span>
          )}
          <button
            type="submit"
            className="px-5 py-2.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors"
          >
            บันทึกการตั้งค่า
          </button>
        </div>
      </form>

      {/* Composite Indexes & Firestore Collections Schema */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
          <div>
            <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
              <Server className="h-4.5 w-4.5 text-blue-600" />
              <h3 className="font-display text-base font-semibold text-slate-900">
                Composite Indexes ที่ต้องสร้างใน Firestore (firestore.indexes.json)
              </h3>
            </div>
            <div className="divide-y divide-slate-100 text-xs mt-1">
              {REQUIRED_COMPOSITE_INDEXES.map((idx) => (
                <div key={idx.fields.join(',')} className="py-2.5 space-y-0.5">
                  <div className="font-mono text-slate-900 font-medium">
                    {idx.collection}: [{idx.fields.join(' , ')}]
                  </div>
                  <div className="text-slate-600">{idx.reason}</div>
                </div>
              ))}
            </div>
          </div>

          <div className="pt-3 border-t border-slate-100">
            <h4 className="text-xs font-semibold text-slate-700 mb-2">
              Optional Future Self-Hosted Backend Endpoints (Meta Graph API + Ollama)
            </h4>
            <div className="divide-y divide-slate-100 text-xs">
              {FUTURE_BACKEND_ENDPOINTS.map((ep) => (
                <div key={ep.path} className="py-2 space-y-0.5">
                  <div className="flex items-center gap-2 font-mono">
                    <span
                      className={`font-semibold w-10 shrink-0 ${
                        ep.method === 'GET' ? 'text-blue-700' : 'text-emerald-700'
                      }`}
                    >
                      {ep.method}
                    </span>
                    <span className="text-slate-900 font-medium">{ep.path}</span>
                  </div>
                  <div className="text-slate-600 pl-12">{ep.purpose}</div>
                </div>
              ))}
            </div>
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-3">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Database className="h-4.5 w-4.5 text-blue-600" />
            <h3 className="font-display text-base font-semibold text-slate-900">
              โครงสร้าง Cloud Firestore Collections (8 Collections)
            </h3>
          </div>
          <pre className="p-4 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto leading-relaxed max-h-[460px]">
            {FIRESTORE_COLLECTION_SPEC}
          </pre>
        </div>
      </section>
    </div>
  );
}
