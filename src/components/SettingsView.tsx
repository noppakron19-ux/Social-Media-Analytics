import { FormEvent, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  Cpu,
  Database,
  Facebook,
  HardDrive,
  RefreshCw,
  Server,
  ShieldCheck,
} from 'lucide-react';
import { SystemSettings } from '../types/analytics';
import { FirebaseUsageStatus } from '../types/firestore';
import { checkFirebaseUsageStatus } from '../services/firestoreService';
import { SPRING_BOOT_API_ENDPOINTS } from '../services/apiClient';
import { formatNumber, formatThaiDate } from '../services/postAnalyzer';

interface SettingsViewProps {
  settings: SystemSettings;
  onSaveSettings: (next: SystemSettings) => void;
  mockPostsCount: number;
  mockPagesCount: number;
  mockLastSyncAt: string | null;
}

const FIRESTORE_COLLECTION_SPEC = `// Firebase Cloud Firestore Collections (Spark Plan / Free Tier)
1. facebook_pages/{pageId}
   - pageId, pageName, pageUrl, isActive, lastSyncAt, createdAt

2. posts/{postId}  // ใช้ Facebook Post ID เป็น Document ID ป้องกันข้อมูลซ้ำ
   - postId, pageId, message, createdTime, postType
   - permalinkUrl, mediaUrl (เก็บเฉพาะ URL ห้ามเก็บไฟล์ภาพ/วิดีโอ)
   - categoryId, aiSummary, analyzed, analysisStatus, updatedAt
   * Retention: ลบโพสต์ที่อายุเกิน 12 เดือนโดย Backend (ไม่ใช้ Firestore TTL)

3. categories/{categoryId}
   - categoryId, categoryName, description

4. daily_stats/{YYYY-MM-DD}  // เอกสารสรุปรายวันสำหรับ Dashboard
   - date, totalPosts, textPosts, photoPosts, videoPosts,
     reelsPosts, linkPosts, sharedPosts, unknownPosts

5. monthly_stats/{YYYY-MM}  // เอกสารสรุปรายเดือนสำหรับแนวโน้ม Dashboard
   - month, totalPosts, postTypeSummary, categorySummary

6. sync_logs/{logId}
   - pageId, syncStatus, newPosts, updatedPosts, errorMessage, syncedAt
   * Retention: ลบ Log ที่อายุเกิน 90 วันโดย Backend`;

export default function SettingsView({
  settings,
  onSaveSettings,
  mockPostsCount,
  mockPagesCount,
  mockLastSyncAt,
}: SettingsViewProps) {
  const [form, setForm] = useState<SystemSettings>(settings);
  const [saved, setSaved] = useState(false);
  const [usage, setUsage] = useState<FirebaseUsageStatus | null>(null);
  const [checkingUsage, setCheckingUsage] = useState(false);

  const runUsageCheck = async () => {
    setCheckingUsage(true);
    try {
      const status = await checkFirebaseUsageStatus();
      setUsage(status);
    } finally {
      setCheckingUsage(false);
    }
  };

  useEffect(() => {
    void runUsageCheck();
  }, []);

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    onSaveSettings(form);
    setSaved(true);
    setTimeout(() => setSaved(false), 2500);
  };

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
              ตรวจสอบสิทธิ์การเชื่อมต่อจริงโดยไม่ใช้ Real-time Listener และไม่สร้างตัวเลขจำลองแทนค่าจริงจาก Firestore
            </p>
          </div>
          <button
            type="button"
            onClick={() => void runUsageCheck()}
            disabled={checkingUsage}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap self-start sm:self-auto"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${checkingUsage ? 'animate-spin' : ''}`} />
            {checkingUsage ? 'กำลังตรวจสอบ...' : 'ตรวจสอบสถานะอีกครั้ง'}
          </button>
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
                ? `เชื่อมต่อ Firebase Project: ${usage.projectId} สำเร็จ (Spark Plan)`
                : 'ยังไม่ได้เชื่อมต่อ Firebase Cloud Firestore — ระบบกำลังแสดงผลด้วย Mock Data'}
            </div>
            {!usage?.isConnected && (
              <p className="mt-0.5">
                {usage?.reasonIfUnavailable ??
                  'ยังไม่พบการตั้งค่า Firebase Credentials และ Backend Service จึงไม่สามารถดึง Usage จาก Firestore ได้'}
              </p>
            )}
          </div>
        </div>

        {/* Usage Metrics Grid (Never fabricates Firestore numbers!) */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-xs text-slate-500 block">สถานะการเชื่อมต่อ Firebase</span>
            <span
              className={`mt-1 block text-sm font-semibold ${
                usage?.isConnected ? 'text-emerald-700' : 'text-amber-700'
              }`}
            >
              {usage?.isConnected ? 'เชื่อมต่อแล้ว (Connected)' : 'ยังไม่ได้เชื่อมต่อ'}
            </span>
            <span className="mt-1 block text-[11px] text-slate-500">
              แผนเป้าหมาย: Firebase Spark Plan (Free Plan)
            </span>
          </div>

          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <span className="text-xs text-slate-500 block">โหมดข้อมูลที่ใช้งาน</span>
            <span className="mt-1 block text-sm font-semibold text-slate-900">
              {usage?.dataSourceMode === 'spring_boot_firestore'
                ? 'Real Data (Firestore via Backend)'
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
                : 'ต้องเชื่อมต่อ Firestore จริงก่อนจึงจะอ่านจำนวนเอกสารได้'}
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
              ข้อมูลในโหมด Mock ปัจจุบัน: {formatNumber(mockPostsCount)} โพสต์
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
              ข้อมูลในโหมด Mock ปัจจุบัน: {formatNumber(mockPagesCount)} เพจ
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
                ? `อ้างอิงเวลาตัวอย่างใน Mock: ${formatThaiDate(mockLastSyncAt, true)}`
                : 'ไม่มีข้อมูลเวลาตัวอย่าง'}
            </span>
          </div>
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
            </div>
          </section>

          {/* Ollama & Spring Boot Config */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
            <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
              <Cpu className="h-4.5 w-4.5 text-blue-600" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                ตั้งค่า Local AI (Ollama) และ Spring Boot Backend
              </h2>
            </div>

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-600 mb-1">
                  Spring Boot REST API Base URL
                </label>
                <input
                  type="text"
                  value={form.springBootApiBaseUrl}
                  onChange={(e) =>
                    setForm({ ...form, springBootApiBaseUrl: e.target.value })
                  }
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm font-mono focus:outline-none focus:border-blue-600"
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
                  checked={form.useBackendProxyForFirestore}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      useBackendProxyForFirestore: e.target.checked,
                    })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  ให้ Java Spring Boot Backend เป็นผู้จัดการอ่าน/เขียน Firestore (ไม่เก็บ Service Account Key ใน Frontend)
                </span>
              </label>

              <label className="flex items-start gap-2.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.ollamaEnabled}
                  onChange={(e) =>
                    setForm({ ...form, ollamaEnabled: e.target.checked })
                  }
                  className="mt-1 h-4 w-4 rounded border-slate-300 text-blue-600 focus:ring-blue-500"
                />
                <span className="text-xs text-slate-700 leading-relaxed">
                  วิเคราะห์ด้วย Ollama เฉพาะโพสต์ใหม่ (<span className="font-mono">analyzed=false</span>) และบันทึกผลลง Firestore
                </span>
              </label>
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

      {/* Spring Boot REST Endpoints & Firestore Collections Schema */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-3">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Server className="h-4.5 w-4.5 text-blue-600" />
            <h3 className="font-display text-base font-semibold text-slate-900">
              โครงสร้าง REST API (Java Spring Boot)
            </h3>
          </div>
          <div className="divide-y divide-slate-100 text-xs">
            {SPRING_BOOT_API_ENDPOINTS.map((ep) => (
              <div key={ep.path} className="py-2.5 space-y-0.5">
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
                <div className="text-slate-600 pl-12">
                  {ep.purpose} · <span className="text-slate-500">{ep.sparkOptimization}</span>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="lg:col-span-6 bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-3">
          <div className="flex items-center gap-2 pb-3 border-b border-slate-100">
            <Database className="h-4.5 w-4.5 text-blue-600" />
            <h3 className="font-display text-base font-semibold text-slate-900">
              โครงสร้าง Cloud Firestore Collections (6 Collections)
            </h3>
          </div>
          <pre className="p-4 rounded-lg bg-slate-900 text-slate-100 text-[11px] font-mono overflow-x-auto leading-relaxed max-h-96">
            {FIRESTORE_COLLECTION_SPEC}
          </pre>
        </div>
      </section>
    </div>
  );
}
