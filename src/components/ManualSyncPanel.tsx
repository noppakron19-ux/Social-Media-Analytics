import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Pause,
  Play,
  RefreshCw,
  XCircle,
} from 'lucide-react';
import {
  ApiClientError,
  cancelManualSync,
  getManualSyncStatus,
  pauseManualSync,
  startManualSync,
} from '../services/apiClient';
import type { ManualSyncJobDto, ManualSyncStatus, ManualSyncStatusData } from '../types/api';

const POLL_INTERVAL_MS = 2_000;

const STATUS_META: Record<ManualSyncStatus, { label: string; className: string; dotClassName: string }> = {
  idle: {
    label: 'Idle — ยังไม่ได้เริ่ม',
    className: 'bg-slate-100 text-slate-700 border-slate-200',
    dotClassName: 'bg-slate-400',
  },
  running: {
    label: 'Running — กำลัง Sync',
    className: 'bg-blue-50 text-blue-800 border-blue-200',
    dotClassName: 'bg-blue-500 animate-pulse',
  },
  paused: {
    label: 'Paused — หยุดชั่วคราว (Checkpoint ถูกเก็บไว้)',
    className: 'bg-amber-50 text-amber-900 border-amber-200',
    dotClassName: 'bg-amber-500',
  },
  completed: {
    label: 'Completed — Sync ครบสมบูรณ์',
    className: 'bg-emerald-50 text-emerald-900 border-emerald-200',
    dotClassName: 'bg-emerald-500',
  },
  failed: {
    label: 'Failed — หยุดเพราะข้อผิดพลาด',
    className: 'bg-red-50 text-red-900 border-red-200',
    dotClassName: 'bg-red-500',
  },
  cancelled: {
    label: 'Cancelled — ยกเลิกแล้ว (Checkpoint เดิมยังอยู่)',
    className: 'bg-orange-50 text-orange-900 border-orange-200',
    dotClassName: 'bg-orange-500',
  },
};

const ERROR_LABELS: Record<string, string> = {
  SYNC_ALREADY_RUNNING: 'มีงาน Sync กำลังทำงานอยู่แล้ว กรุณารอให้จบก่อน',
  NO_ACTIVE_SYNC: 'ไม่มีงาน Sync ที่กำลังทำงานอยู่',
  ORIGIN_NOT_ALLOWED: 'Origin ของหน้าเว็บนี้ไม่ได้รับอนุญาตให้สั่ง Sync',
  INVALID_REQUEST: 'คำขอไม่ถูกต้อง',
  SYNC_START_FAILED: 'เริ่มงาน Sync ไม่สำเร็จ',
  SYNC_PAUSE_FAILED: 'ส่งคำขอหยุดไม่สำเร็จ',
  SYNC_CANCEL_FAILED: 'ส่งคำขอยกเลิกไม่สำเร็จ',
  DATABASE_UNAVAILABLE: 'ฐานข้อมูลไม่พร้อมใช้งาน',
};

function formatDateTime(value: string | null | undefined): string {
  if (!value) return '-';
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return '-';
  return date.toLocaleString('th-TH', { dateStyle: 'medium', timeStyle: 'medium' });
}

function formatCount(value: number | null | undefined): string {
  return typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString('th-TH') : '0';
}

function describeStatus(data: ManualSyncStatusData | null): { status: ManualSyncStatus; label: string; className: string; dotClassName: string } {
  const status = data?.status ?? 'idle';
  const base = STATUS_META[status];
  const job = data?.job;
  if (status === 'running' && job?.cancelRequested) {
    return { status, ...base, label: 'Running — กำลังยกเลิก...' };
  }
  if (status === 'running' && job?.pauseRequested) {
    return { status, ...base, label: 'Running — กำลังหยุดหลังจบ Batch ปัจจุบัน' };
  }
  if (status === 'paused' && job?.stopReason === 'BATCH_LIMIT_REACHED') {
    return { status, ...base, label: 'Paused — ครบ Batch สูงสุด (กด Sync Now เพื่อ Resume)' };
  }
  return { status, ...base };
}

function describeError(error: unknown): string {
  if (error instanceof ApiClientError) {
    if (error.code && ERROR_LABELS[error.code]) return ERROR_LABELS[error.code];
    if (error.kind === 'network') return 'ไม่สามารถติดต่อ Backend ได้ กรุณาตรวจสอบว่า server รันอยู่ที่เครื่องนี้';
    if (error.kind === 'configuration') return 'ยังไม่ได้ตั้งค่า Backend URL สำหรับ Frontend นี้';
    return error.message;
  }
  return 'เกิดข้อผิดพลาดในการเชื่อมต่อ Backend';
}

function MetricCard({ label, value, hint }: { label: string; value: string; hint?: string }) {
  return (
    <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
      <span className="text-[11px] text-slate-500 block">{label}</span>
      <span className="mt-1 block text-sm font-semibold text-slate-900 tabular-nums">{value}</span>
      {hint && <span className="mt-0.5 block text-[10px] text-slate-500">{hint}</span>}
    </div>
  );
}

export default function ManualSyncPanel() {
  const [data, setData] = useState<ManualSyncStatusData | null>(null);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [action, setAction] = useState<'start' | 'pause' | 'cancel' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const requestInFlightRef = useRef(false);

  const refreshStatus = useCallback(async (silent = false) => {
    if (requestInFlightRef.current) return;
    requestInFlightRef.current = true;
    if (!silent) setRefreshing(true);
    try {
      const response = await getManualSyncStatus();
      if (!mountedRef.current) return;
      setData(response.data);
      setError(null);
    } catch (caught) {
      if (!mountedRef.current) return;
      setError(describeError(caught));
    } finally {
      requestInFlightRef.current = false;
      if (!mountedRef.current) return;
      if (!silent) setRefreshing(false);
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    void refreshStatus();
    return () => {
      mountedRef.current = false;
    };
  }, [refreshStatus]);

  useEffect(() => {
    if (data?.status !== 'running') return undefined;
    const timer = window.setInterval(() => {
      void refreshStatus(true);
    }, POLL_INTERVAL_MS);
    return () => window.clearInterval(timer);
  }, [data?.status, refreshStatus]);

  const runAction = useCallback(async (kind: 'start' | 'pause' | 'cancel') => {
    if (action !== null) return;
    setAction(kind);
    setError(null);
    try {
      const response = kind === 'start'
        ? await startManualSync()
        : kind === 'pause'
          ? await pauseManualSync()
          : await cancelManualSync();
      if (!mountedRef.current) return;
      setData(response.data);
    } catch (caught) {
      if (!mountedRef.current) return;
      setError(describeError(caught));
      if (caught instanceof ApiClientError && caught.kind === 'http') {
        void refreshStatus(true);
      }
    } finally {
      if (mountedRef.current) setAction(null);
    }
  }, [action, refreshStatus]);

  const job: ManualSyncJobDto | null = data?.job ?? null;
  const statusInfo = describeStatus(data);
  const isRunning = statusInfo.status === 'running';
  const busy = action !== null || refreshing;
  const batchPercent =
    job && job.maxBatches > 0
      ? Math.min(100, Math.max(0, Math.round((job.batchesCompleted / job.maxBatches) * 100)))
      : 0;

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 pb-3 border-b border-slate-100">
        <div>
          <div className="flex items-center gap-2">
            <Activity className="h-4.5 w-4.5 text-blue-600" />
            <h2 className="font-display text-base font-semibold text-slate-900">
              Manual Facebook Sync Management (Sync Now)
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-0.5 leading-relaxed">
            สั่งดึงโพสต์ย้อนหลังจาก Checkpoint เดิมต่อเนื่องเป็น Batch โดย Backend เรียก SyncService เดิม
            และไม่เปิด Scheduler
          </p>
        </div>
        <span className={`inline-flex items-center gap-1.5 self-start px-2.5 py-1 rounded-full border text-[11px] font-medium whitespace-nowrap ${statusInfo.className}`}>
          <span className={`h-2 w-2 rounded-full ${statusInfo.dotClassName}`} />
          {statusInfo.label}
        </span>
      </div>

      {error && (
        <div className="flex items-start gap-2.5 p-3 rounded-lg bg-red-50 border border-red-200 text-red-900 text-xs leading-relaxed">
          <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => { void runAction('start'); }}
          disabled={isRunning || action !== null}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
        >
          <Play className="h-3.5 w-3.5" />
          {action === 'start' ? 'กำลังเริ่ม...' : 'Sync Now'}
        </button>
        <button
          type="button"
          onClick={() => { void runAction('pause'); }}
          disabled={!isRunning || Boolean(job?.pauseRequested) || action !== null}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-amber-200 bg-amber-50 text-amber-900 text-xs font-medium hover:bg-amber-100 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
        >
          <Pause className="h-3.5 w-3.5" />
          {job?.pauseRequested && isRunning ? 'กำลังหยุด...' : 'Pause'}
        </button>
        <button
          type="button"
          onClick={() => { void runAction('cancel'); }}
          disabled={!isRunning || Boolean(job?.cancelRequested) || action !== null}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-red-200 bg-red-50 text-red-900 text-xs font-medium hover:bg-red-100 disabled:opacity-50 disabled:cursor-not-allowed whitespace-nowrap"
        >
          <XCircle className="h-3.5 w-3.5" />
          {job?.cancelRequested && isRunning ? 'กำลังยกเลิก...' : 'Cancel'}
        </button>
        <button
          type="button"
          onClick={() => { void refreshStatus(); }}
          disabled={refreshing}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
          {refreshing ? 'กำลังตรวจสอบ...' : 'รีเฟรชสถานะ'}
        </button>
      </div>

      {loading ? (
        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-500">
          กำลังตรวจสอบสถานะ Manual Sync จาก Backend...
        </div>
      ) : !job ? (
        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 text-xs text-slate-600 leading-relaxed">
          ยังไม่มีงาน Manual Sync ในเซสชัน Backend นี้ — กด <span className="font-medium">Sync Now</span> เพื่อเริ่มจาก Checkpoint ล่าสุด
          (ประวัติ Sync Log ล่าสุดยังดูได้จากฐานข้อมูล และปุ่ม Sync Now จะดึงต่อจาก Checkpoint เดิมโดยไม่ reset)
        </div>
      ) : (
        <>
          {statusInfo.status === 'paused' && job.stopReason === 'BATCH_LIMIT_REACHED' && (
            <div
              role="status"
              className="flex items-start gap-2.5 p-3 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs leading-relaxed"
            >
              <AlertTriangle className="h-4 w-4 shrink-0 mt-0.5" />
              <span>
                ครบ {formatCount(job.maxBatches)} Batch แล้วแต่ยังมี continuation — หยุดที่สถานะ Paused และเก็บ Checkpoint เดิมไว้
                กด <span className="font-semibold">Sync Now</span> เพื่อ Resume ต่อจาก Checkpoint ได้ทันที
              </span>
            </div>
          )}

          <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
              <span>
                ความคืบหน้า Batch:{' '}
                <span className="font-semibold text-slate-900 tabular-nums">
                  Batch {formatCount(job.batchesCompleted)}/{formatCount(job.maxBatches)}
                </span>
              </span>
              <span>
                Posts ที่ดึงได้:{' '}
                <span className="font-semibold text-slate-900 tabular-nums">
                  {formatCount(job.fetchedCount)}
                </span>
              </span>
            </div>
            <div
              className="mt-2 h-2 rounded-full bg-slate-200 overflow-hidden"
              role="progressbar"
              aria-label="ความคืบหน้า Manual Sync"
              aria-valuemin={0}
              aria-valuemax={Math.max(0, job.maxBatches)}
              aria-valuenow={Math.min(job.batchesCompleted, Math.max(0, job.maxBatches))}
            >
              <div
                className="h-full rounded-full bg-blue-600 transition-all"
                style={{ width: `${batchPercent}%` }}
              />
            </div>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3">
            <MetricCard label="โพสต์ที่เพิ่ม (Inserted)" value={formatCount(job.insertedCount)} />
            <MetricCard label="โพสต์ที่อัปเดต (Updated)" value={formatCount(job.updatedCount)} />
            <MetricCard label="ล้มเหลว (Failed)" value={formatCount(job.failedCount)} />
            <MetricCard label="Posts ที่ดึงได้ (Fetched)" value={formatCount(job.fetchedCount)} />
            <MetricCard
              label="Batch ที่ทำเสร็จ"
              value={`Batch ${formatCount(job.batchesCompleted)}/${formatCount(job.maxBatches)}`}
              hint={`สูงสุด ${formatCount(job.maxPagesPerBatch)} หน้าต่อ Batch`}
            />
            <MetricCard label="Pages ที่ดึง" value={formatCount(job.pagesFetched)} />
            <MetricCard label="เวลาเริ่ม" value={formatDateTime(job.startedAt)} />
            <MetricCard
              label="เวลาสิ้นสุด"
              value={job.finishedAt ? formatDateTime(job.finishedAt) : '-'}
              hint={`อัปเดตล่าสุด: ${formatDateTime(job.updatedAt)}`}
            />
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3 text-xs">
            <div className="p-3.5 rounded-lg bg-slate-50 border border-slate-200 space-y-1.5">
              <div className="flex items-center gap-1.5 font-medium text-slate-700">
                <Clock className="h-3.5 w-3.5 text-slate-500" />
                รายละเอียดงานล่าสุด
              </div>
              <div className="text-slate-600 break-all">
                <span className="text-slate-500">Job ID:</span>{' '}
                <span className="font-mono">{job.jobId}</span>
              </div>
              <div className="text-slate-600 break-all">
                <span className="text-slate-500">Sync Log ล่าสุด:</span>{' '}
                <span className="font-mono">{job.lastSyncLogId ?? '-'}</span>
              </div>
              <div className="text-slate-600">
                <span className="text-slate-500">Batch ล่าสุด:</span>{' '}
                <span className="font-mono">{job.lastBatchStatus ?? '-'}</span>
                {job.stopReason && (
                  <>
                    {' · '}
                    <span className="text-slate-500">Stop reason:</span>{' '}
                    <span className="font-mono">{job.stopReason}</span>
                  </>
                )}
              </div>
              {job.errorCode && (
                <div className="flex items-center gap-1.5 text-red-700">
                  <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                  <span className="font-mono break-all">{job.errorCode}</span>
                </div>
              )}
              {job.blockers.length > 0 && (
                <div className="text-amber-800 break-all">
                  <span className="text-slate-500">Blockers:</span>{' '}
                  <span className="font-mono">{job.blockers.join(', ')}</span>
                </div>
              )}
            </div>

            <div className="p-3.5 rounded-lg bg-blue-50/60 border border-blue-100 space-y-1.5 text-[11px] text-slate-600 leading-relaxed">
              <div className="flex items-center gap-1.5 font-medium text-slate-700 text-xs">
                <CheckCircle2 className="h-3.5 w-3.5 text-blue-600" />
                กติกาความปลอดภัยของ Manual Sync
              </div>
              <p>
                ใช้ Checkpoint เดิมต่อ ไม่ reset/ลบเอง · พักระหว่าง Batch {formatCount(job.batchDelayMs)} ms ·
                ตรวจ Readiness และสถานะก่อนเริ่มทุก Batch · หยุดเมื่อครบ {formatCount(job.maxBatches)} Batch หรือเมื่อไม่มี continuation
              </p>
              <p>
                Meta Token อยู่ที่ Backend เท่านั้น (ไม่ส่งไป Frontend) · Scheduler ยัง disabled ·
                ปุ่ม Pause จะรอให้ Batch ปัจจุบันจบ ส่วน Cancel จะยกเลิก Batch ที่กำลังทำงานอย่างปลอดภัย
              </p>
              <p className="text-slate-500">
                โปรเจกต์นี้ยังไม่มีระบบ Authentication — Backend รับเฉพาะเครื่อง Local (127.0.0.1) และตรวจ Origin ของคำสั่ง POST
              </p>
            </div>
          </div>
        </>
      )}
    </section>
  );
}
