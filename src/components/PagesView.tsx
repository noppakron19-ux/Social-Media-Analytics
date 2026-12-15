import { FormEvent, useMemo, useState } from 'react';
import {
  AlertCircle,
  ExternalLink,
  Eye,
  Pencil,
  Plus,
  RefreshCw,
  ShieldAlert,
  Trash2,
  X,
} from 'lucide-react';
import {
  FacebookPage,
  PageConnectionStatus,
  Post,
  SyncLog,
} from '../types/analytics';
import {
  deduplicatePostsByPostId,
  formatNumber,
  formatThaiDate,
  POST_TYPE_META,
  POST_TYPE_ORDER,
} from '../services/postAnalyzer';

interface PagesViewProps {
  pages: FacebookPage[];
  posts: Post[];
  syncLogs: SyncLog[];
  onAddPage: (page: Omit<FacebookPage, 'id'>) => void;
  onUpdatePage: (id: string, updates: Partial<FacebookPage>) => void;
  onDeletePage: (id: string) => void;
  onRecordSyncLog: (log: Omit<SyncLog, 'id'>) => void;
}

const STATUS_META: Record<
  PageConnectionStatus,
  { label: string; textClass: string }
> = {
  mock_demo: {
    label: 'ข้อมูลตัวอย่าง (Mock)',
    textClass: 'text-amber-700',
  },
  awaiting_api: {
    label: 'รอเชื่อม Meta Graph API',
    textClass: 'text-slate-600',
  },
  paused: {
    label: 'หยุดชั่วคราว',
    textClass: 'text-slate-500',
  },
};

export default function PagesView({
  pages,
  posts,
  syncLogs,
  onAddPage,
  onUpdatePage,
  onDeletePage,
  onRecordSyncLog,
}: PagesViewProps) {
  const [modalMode, setModalMode] = useState<'add' | 'edit' | null>(null);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [deleteTarget, setDeleteTarget] = useState<FacebookPage | null>(null);
  const [detailPage, setDetailPage] = useState<FacebookPage | null>(null);
  const [syncNotice, setSyncNotice] = useState<string | null>(null);

  // Form states
  const [pageName, setPageName] = useState('');
  const [pageId, setPageId] = useState('');
  const [pageUrl, setPageUrl] = useState('');
  const [categoryLabel, setCategoryLabel] = useState('หน่วยงานภาครัฐ / ท้องถิ่น');
  const [followersCount, setFollowersCount] = useState('10000');
  const [status, setStatus] = useState<PageConnectionStatus>('awaiting_api');
  const [formError, setFormError] = useState<string | null>(null);

  const { uniquePosts } = useMemo(() => deduplicatePostsByPostId(posts), [posts]);

  const postCountByPage = useMemo(() => {
    const counts = new Map<string, number>();
    for (const p of uniquePosts) {
      counts.set(p.pageId, (counts.get(p.pageId) ?? 0) + 1);
    }
    return counts;
  }, [uniquePosts]);

  const openAddModal = () => {
    setModalMode('add');
    setEditingId(null);
    setPageName('');
    setPageId('');
    setPageUrl('https://www.facebook.com/');
    setCategoryLabel('หน่วยงานภาครัฐ / ท้องถิ่น');
    setFollowersCount('10000');
    setStatus('awaiting_api');
    setFormError(null);
  };

  const openEditModal = (page: FacebookPage) => {
    setModalMode('edit');
    setEditingId(page.id);
    setPageName(page.pageName);
    setPageId(page.pageId);
    setPageUrl(page.pageUrl);
    setCategoryLabel(page.categoryLabel);
    setFollowersCount(String(page.followersCount));
    setStatus(page.status);
    setFormError(null);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    const trimmedPageId = pageId.trim();
    const trimmedPageName = pageName.trim();
    if (!trimmedPageName || !trimmedPageId) {
      setFormError('กรุณากรอกชื่อเพจและ Facebook Page ID ให้ครบถ้วน');
      return;
    }

    if (!/^[a-zA-Z0-9_-]{1,64}$/.test(trimmedPageId)) {
      setFormError(
        'Page ID ต้องประกอบด้วยตัวอักษรภาษาอังกฤษ ตัวเลข _ หรือ - เท่านั้น (ไม่เกิน 64 ตัวอักษร)'
      );
      return;
    }

    if (trimmedPageName.length > 255) {
      setFormError('ชื่อเพจต้องมีความยาวไม่เกิน 255 ตัวอักษร');
      return;
    }

    const finalPageUrl = (
      pageUrl.trim() || `https://www.facebook.com/${trimmedPageId}`
    ).slice(0, 512);
    const parsedFollowers = Math.max(0, Number(followersCount) || 0);

    if (modalMode === 'add') {
      const duplicate = pages.some((p) => p.pageId === trimmedPageId);
      if (duplicate) {
        setFormError('Page ID นี้มีอยู่ในระบบแล้ว');
        return;
      }
      onAddPage({
        pageId: trimmedPageId,
        pageName: trimmedPageName,
        pageUrl: finalPageUrl,
        isActive: status !== 'paused',
        accessTokenConfiguredOnBackend: false,
        lastSyncAt: null,
        createdAt: new Date().toISOString(),
        status,
        categoryLabel: categoryLabel.trim() || 'เพจองค์กร',
        followersCount: parsedFollowers,
      });
    } else if (modalMode === 'edit' && editingId) {
      onUpdatePage(editingId, {
        pageName: trimmedPageName,
        pageUrl: finalPageUrl,
        isActive: status !== 'paused',
        categoryLabel: categoryLabel.trim(),
        followersCount: parsedFollowers,
        status,
      });
    }
    setModalMode(null);
  };

  const handleSyncMock = (page: FacebookPage) => {
    const nowIso = new Date().toISOString();
    onUpdatePage(page.id, { lastSyncAt: nowIso });
    onRecordSyncLog({
      pageId: page.pageId,
      syncStatus: 'mock_only',
      newPosts: 0,
      updatedPosts: 0,
      errorMessage:
        'ยังไม่ได้เชื่อม Meta Graph API / Firestore จริง — บันทึกสถานะเฉพาะโหมด Mock Data',
      syncedAt: nowIso,
    });
    setSyncNotice(
      `อัปเดตเวลาตรวจสอบข้อมูลตัวอย่างของเพจ "${page.pageName}" แล้ว (การดึงโพสต์จริงจาก Meta Graph API และบันทึกลง Cloud Firestore ต้องเชื่อมต่อ Self-Hosted Backend ในอนาคต)`
    );
  };

  const detailPosts = useMemo(() => {
    if (!detailPage) return [];
    return uniquePosts
      .filter((p) => p.pageId === detailPage.pageId)
      .sort((a, b) => b.createdTime.localeCompare(a.createdTime));
  }, [detailPage, uniquePosts]);

  return (
    <div className="space-y-6">
      {/* Honest API / Security Disclosure Banner */}
      <section className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-2xs flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex items-start gap-3">
          <ShieldAlert className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <h2 className="text-sm font-semibold text-slate-900">
              สถานะการเชื่อมต่อ Meta Graph API
            </h2>
            <p className="text-xs text-slate-600 leading-relaxed">
              ขณะนี้ระบบทำงานด้วยข้อมูลตัวอย่าง (Mock Data) เพื่อความปลอดภัยจะไม่มีการเก็บ{' '}
              <span className="font-mono">Access Token</span> ไว้ในฝั่ง Frontend
              และยังไม่เชื่อมต่อกับ Facebook จริงจนกว่าจะตั้งค่า Self-Hosted Backend สำหรับ Meta Graph API (ปัจจุบันใช้ Firebase BaaS + Mock Data)
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={openAddModal}
          className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0 self-start sm:self-center"
        >
          <Plus className="h-4 w-4" />
          เพิ่ม Facebook Page
        </button>
      </section>

      {syncNotice && (
        <div className="flex items-start justify-between gap-3 p-4 rounded-xl bg-blue-50 border border-blue-200 text-xs text-blue-900">
          <div className="flex items-start gap-2.5">
            <AlertCircle className="h-4 w-4 text-blue-600 shrink-0 mt-0.5" />
            <span>{syncNotice}</span>
          </div>
          <button
            type="button"
            onClick={() => setSyncNotice(null)}
            className="text-blue-700 hover:text-blue-900 font-medium shrink-0"
          >
            ปิด
          </button>
        </div>
      )}

      {/* Facebook Pages Table */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                <th className="py-3 pl-5 pr-3">ชื่อ Facebook Page</th>
                <th className="py-3 px-3 whitespace-nowrap">Page ID</th>
                <th className="py-3 px-3 whitespace-nowrap">สถานะการเชื่อมต่อ</th>
                <th className="py-3 px-3 whitespace-nowrap">วันที่ Sync ล่าสุด</th>
                <th className="py-3 px-3 text-right whitespace-nowrap">
                  จำนวนโพสต์ที่รวบรวม
                </th>
                <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">จัดการ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {pages.map((page) => {
                const count = postCountByPage.get(page.pageId) ?? 0;
                const statusInfo = STATUS_META[page.status];
                return (
                  <tr key={page.id} className="hover:bg-slate-50/70 transition-colors">
                    <td className="py-3.5 pl-5 pr-3">
                      <div className="font-semibold text-slate-900">
                        {page.pageName}
                      </div>
                      <div className="text-xs text-slate-500 mt-0.5 flex items-center gap-2">
                        <span>{page.categoryLabel}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">
                          ผู้ติดตาม {formatNumber(page.followersCount)}
                        </span>
                      </div>
                    </td>
                    <td className="py-3.5 px-3 font-mono text-xs text-slate-700 tabular-nums whitespace-nowrap">
                      {page.pageId}
                    </td>
                    <td className="py-3.5 px-3 whitespace-nowrap">
                      <span className={`text-xs font-medium ${statusInfo.textClass}`}>
                        {statusInfo.label}
                      </span>
                    </td>
                    <td className="py-3.5 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                      {page.lastSyncAt
                        ? formatThaiDate(page.lastSyncAt, true)
                        : 'ยังไม่เคย Sync'}
                    </td>
                    <td className="py-3.5 px-3 text-right font-semibold text-slate-900 tabular-nums">
                      {formatNumber(count)}
                    </td>
                    <td className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleSyncMock(page)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                          title="ตรวจสอบและอัปเดตข้อมูลล่าสุด"
                        >
                          <RefreshCw className="h-3.5 w-3.5" />
                          Sync ข้อมูล
                        </button>
                        <button
                          type="button"
                          onClick={() => setDetailPage(page)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-md border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-100 transition-colors"
                          title="ดูรายละเอียดเพจ"
                        >
                          <Eye className="h-3.5 w-3.5" />
                          รายละเอียด
                        </button>
                        <button
                          type="button"
                          onClick={() => openEditModal(page)}
                          className="p-1.5 rounded-md border border-slate-200 text-slate-600 hover:bg-slate-100 hover:text-slate-900"
                          aria-label={`แก้ไข ${page.pageName}`}
                        >
                          <Pencil className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeleteTarget(page)}
                          className="p-1.5 rounded-md border border-slate-200 text-red-600 hover:bg-red-50"
                          aria-label={`ลบ ${page.pageName}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>

      {/* Sync Logs (sync_logs collection preview, 90-day retention) */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              บันทึกการ Sync ข้อมูล (Collection: sync_logs)
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              นโยบายจัดเก็บ: เก็บย้อนหลังไม่เกิน 90 วัน และลบข้อมูลเก่าเป็นรอบโดย Backend (ไม่ใช้ Firestore TTL)
            </p>
          </div>
          <span className="text-xs text-slate-500 tabular-nums shrink-0">
            ล่าสุด {Math.min(10, syncLogs.length)} รายการ
          </span>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-xs">
            <thead>
              <tr className="bg-slate-50/70 border-b border-slate-200 text-slate-600 font-medium">
                <th className="py-2.5 pl-5 pr-3">Page ID</th>
                <th className="py-2.5 px-3">สถานะ</th>
                <th className="py-2.5 px-3 text-right">โพสต์ใหม่</th>
                <th className="py-2.5 px-3 text-right">อัปเดต</th>
                <th className="py-2.5 px-3">หมายเหตุ</th>
                <th className="py-2.5 pl-3 pr-5 text-right">เวลา Sync</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {syncLogs.slice(0, 10).map((log) => (
                <tr key={log.id} className="hover:bg-slate-50/60">
                  <td className="py-2.5 pl-5 pr-3 font-mono text-slate-700 tabular-nums whitespace-nowrap">
                    {log.pageId}
                  </td>
                  <td className="py-2.5 px-3 font-medium text-amber-700 whitespace-nowrap">
                    {log.syncStatus === 'mock_only' ? 'โหมด Mock Data' : log.syncStatus}
                  </td>
                  <td className="py-2.5 px-3 text-right tabular-nums text-slate-900">
                    {log.newPosts}
                  </td>
                  <td className="py-2.5 px-3 text-right tabular-nums text-slate-900">
                    {log.updatedPosts}
                  </td>
                  <td className="py-2.5 px-3 text-slate-600 max-w-md">
                    {log.errorMessage ?? '-'}
                  </td>
                  <td className="py-2.5 pl-3 pr-5 text-right tabular-nums text-slate-500 whitespace-nowrap">
                    {formatThaiDate(log.syncedAt, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Add / Edit Modal */}
      {modalMode && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setModalMode(null)}
            aria-hidden="true"
          />
          <form
            onSubmit={handleSubmit}
            className="relative z-10 w-full max-w-lg bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4"
          >
            <div className="flex items-center justify-between pb-3 border-b border-slate-200">
              <h3 className="font-display text-base font-semibold text-slate-900">
                {modalMode === 'add' ? 'เพิ่ม Facebook Page ใหม่' : 'แก้ไขข้อมูล Facebook Page'}
              </h3>
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="p-1.5 rounded-md text-slate-500 hover:bg-slate-100"
              >
                <X className="h-4.5 w-4.5" />
              </button>
            </div>

            {formError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-700">
                {formError}
              </div>
            )}

            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  ชื่อ Facebook Page *
                </label>
                <input
                  type="text"
                  required
                  value={pageName}
                  onChange={(e) => setPageName(e.target.value)}
                  placeholder="เช่น เทศบาลตำบลสุเทพ"
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Facebook Page ID *
                  </label>
                  <input
                    type="text"
                    required
                    value={pageId}
                    onChange={(e) => setPageId(e.target.value)}
                    placeholder="เช่น 10293847561009"
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm font-mono focus:outline-none focus:border-blue-600"
                  />
                </div>

                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    สถานะ
                  </label>
                  <select
                    value={status}
                    onChange={(e) =>
                      setStatus(e.target.value as PageConnectionStatus)
                    }
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:outline-none focus:border-blue-600"
                  >
                    <option value="awaiting_api">รอเชื่อม Meta Graph API</option>
                    <option value="mock_demo">ข้อมูลตัวอย่าง (Mock)</option>
                    <option value="paused">หยุดชั่วคราว</option>
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  ลิงก์ Facebook Page (URL)
                </label>
                <input
                  type="url"
                  value={pageUrl}
                  onChange={(e) => setPageUrl(e.target.value)}
                  placeholder="https://www.facebook.com/..."
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:outline-none focus:border-blue-600"
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    ประเภทหน่วยงาน
                  </label>
                  <input
                    type="text"
                    value={categoryLabel}
                    onChange={(e) => setCategoryLabel(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm focus:outline-none focus:border-blue-600"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    จำนวนผู้ติดตามโดยประมาณ
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={followersCount}
                    onChange={(e) => setFollowersCount(e.target.value)}
                    className="w-full h-10 px-3 rounded-lg border border-slate-200 text-sm tabular-nums focus:outline-none focus:border-blue-600"
                  />
                </div>
              </div>

              <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600">
                หมายเหตุความปลอดภัย: ระบบไม่รับหรือจัดเก็บ Page Access Token บนหน้าเว็บ
                (Frontend) โดย Access Token จะถูกจัดการผ่าน Environment / Backend เท่านั้น
              </div>
            </div>

            <div className="flex items-center justify-end gap-2 pt-3 border-t border-slate-200">
              <button
                type="button"
                onClick={() => setModalMode(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                ยกเลิก
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700"
              >
                {modalMode === 'add' ? 'เพิ่มเพจ' : 'บันทึกการแก้ไข'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deleteTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setDeleteTarget(null)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full max-w-md bg-white rounded-xl border border-slate-200 shadow-xl p-6 space-y-4">
            <h3 className="font-display text-base font-semibold text-slate-900">
              ยืนยันการลบ Facebook Page
            </h3>
            <p className="text-sm text-slate-600">
              ต้องการลบเพจ{' '}
              <strong className="text-slate-900">{deleteTarget.pageName}</strong>{' '}
              (ID: {deleteTarget.pageId}) ออกจากรายการติดตามหรือไม่?
            </p>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                ยกเลิก
              </button>
              <button
                type="button"
                onClick={() => {
                  onDeletePage(deleteTarget.id);
                  setDeleteTarget(null);
                }}
                className="px-4 py-2 rounded-lg bg-red-600 text-white text-xs font-medium hover:bg-red-700"
              >
                ยืนยันลบเพจ
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Page Detail Drawer */}
      {detailPage && (
        <div className="fixed inset-0 z-50 flex justify-end">
          <div
            className="fixed inset-0 bg-slate-900/40"
            onClick={() => setDetailPage(null)}
            aria-hidden="true"
          />
          <div className="relative z-10 w-full max-w-lg bg-white h-full overflow-y-auto shadow-xl border-l border-slate-200 flex flex-col">
            <div className="flex items-center justify-between px-6 py-4 border-b border-slate-200 sticky top-0 bg-white">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  {detailPage.pageName}
                </h3>
                <p className="text-xs font-mono text-slate-500">
                  Page ID: {detailPage.pageId}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailPage(null)}
                className="p-2 rounded-lg text-slate-500 hover:bg-slate-100"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-6 space-y-6 flex-1">
              <div className="grid grid-cols-2 gap-3 text-sm">
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="text-xs text-slate-500 block">โพสต์ที่รวบรวม</span>
                  <span className="text-xl font-bold text-slate-900 tabular-nums">
                    {formatNumber(detailPosts.length)}
                  </span>
                </div>
                <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
                  <span className="text-xs text-slate-500 block">ผู้ติดตาม</span>
                  <span className="text-xl font-bold text-slate-900 tabular-nums">
                    {formatNumber(detailPage.followersCount)}
                  </span>
                </div>
              </div>

              <div className="space-y-2 text-xs">
                <div className="font-semibold text-slate-800">
                  สัดส่วนประเภทโพสต์ของเพจนี้
                </div>
                <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                  {POST_TYPE_ORDER.map((type) => {
                    const cnt = detailPosts.filter(
                      (p) => p.postType === type
                    ).length;
                    return (
                      <div
                        key={type}
                        className="flex items-center justify-between px-3.5 py-2"
                      >
                        <span className="text-slate-700">
                          {POST_TYPE_META[type].label}
                        </span>
                        <span className="font-semibold text-slate-900 tabular-nums">
                          {cnt} โพสต์
                        </span>
                      </div>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-800">
                  โพสต์ล่าสุดจากเพจ ({Math.min(5, detailPosts.length)} รายการ)
                </div>
                {detailPosts.length === 0 ? (
                  <p className="text-xs text-slate-500 py-4">
                    ยังไม่มีข้อมูลโพสต์สำหรับเพจนี้ในชุดข้อมูลตัวอย่าง
                  </p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {detailPosts.slice(0, 5).map((p) => (
                      <div key={p.id} className="p-3.5 space-y-1">
                        <div className="flex items-center justify-between text-[11px] text-slate-500">
                          <span>
                            {POST_TYPE_META[p.postType].label} · {p.category}
                          </span>
                          <span className="tabular-nums">
                            {formatThaiDate(p.createdTime)}
                          </span>
                        </div>
                        <p className="text-xs text-slate-800 line-clamp-2">
                          {p.message}
                        </p>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            </div>

            <div className="px-6 py-4 border-t border-slate-200 bg-slate-50 flex items-center justify-between">
              <a
                href={detailPage.pageUrl}
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 text-xs font-medium text-blue-600 hover:text-blue-700"
              >
                เปิดหน้าเพจบน Facebook
                <ExternalLink className="h-3.5 w-3.5" />
              </a>
              <button
                type="button"
                onClick={() => setDetailPage(null)}
                className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-100"
              >
                ปิด
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
