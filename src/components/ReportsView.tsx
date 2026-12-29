import { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ChevronLeft,
  ChevronRight,
  Database,
  Download,
  Eye,
  FileSpreadsheet,
  Info,
  Printer,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  ReportType,
  ReportsQueryParams,
  SavedReportStatus,
  SavedReportsQueryParams,
} from '../types/api';
import type {
  ReportsApiViewModel,
  SavedReportDetailApiViewModel,
  SavedReportsApiViewModel,
} from '../services/reportsApiMapper';
import {
  formatNumber,
  formatThaiDate,
  POST_TYPE_META,
} from '../services/postAnalyzer';
import {
  exportReportPreviewToExcel,
  exportReportPreviewToHtmlSnapshot,
  type ReportPreviewExportPayload,
} from '../services/exportService';
import { getWeeklyDateWindow } from '../services/dateOnly';

export interface ReportsViewProps {
  data: ReportsApiViewModel | null;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onPreviewQueryChange: (filters: ReportsQueryParams) => void;
  savedReports: SavedReportsApiViewModel | null;
  isSavedReportsLoading: boolean;
  savedReportsError: string | null;
  onRetrySavedReports: () => void;
  onSavedReportsFiltersChange: (filters: SavedReportsQueryParams) => void;
  savedReportDetail: SavedReportDetailApiViewModel | null;
  isSavedReportDetailLoading: boolean;
  savedReportDetailError: string | null;
  onViewSavedReport: (id: string) => void;
  onRetrySavedReportDetail: () => void;
  onCloseSavedReportDetail: () => void;
}

type PreviewTab = 'daily' | 'weekly' | 'monthly';

interface SavedFiltersState {
  reportType: '' | ReportType;
  startDate: string;
  endDate: string;
  status: '' | SavedReportStatus;
  page: number;
}

const SAVED_REPORTS_PAGE_LIMIT = 10;

const DEFAULT_SAVED_FILTERS: SavedFiltersState = {
  reportType: '',
  startDate: '',
  endDate: '',
  status: '',
  page: 1,
};

function todayDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

function reportTypeLabel(type: ReportType): string {
  if (type === 'daily') return 'รายงานรายวัน';
  if (type === 'weekly') return 'รายงานรายสัปดาห์';
  return 'รายงานรายเดือน';
}

function reportTypeShortLabel(type: ReportType): string {
  if (type === 'daily') return 'รายวัน';
  if (type === 'weekly') return 'รายสัปดาห์';
  return 'รายเดือน';
}

function savedStatusLabel(status: SavedReportStatus): string {
  return status === 'snapshot_available' ? 'มี Snapshot' : 'ไม่มี Snapshot';
}

function formatJsonBlock(value: unknown): string {
  if (value === null || value === undefined) return '—';
  try {
    return JSON.stringify(value, null, 2);
  } catch {
    return String(value);
  }
}

function toSavedQueryParams(filters: SavedFiltersState): SavedReportsQueryParams {
  const params: SavedReportsQueryParams = {
    page: filters.page,
    limit: SAVED_REPORTS_PAGE_LIMIT,
  };
  if (filters.reportType) params.reportType = filters.reportType;
  if (filters.startDate) params.startDate = filters.startDate;
  if (filters.endDate) params.endDate = filters.endDate;
  if (filters.status) params.status = filters.status;
  return params;
}

function buildNarrative(preview: ReportsApiViewModel['preview']): string {
  const totalPosts = preview.overview.totalPosts;
  const topCategory = preview.categoryBreakdown[0]?.name ?? '—';
  const period = `${formatThaiDate(preview.dateRange.startDate)} – ${formatThaiDate(preview.dateRange.endDate)}`;
  if (totalPosts === 0) {
    return `ไม่พบโพสต์ในช่วง ${period} ของเพจ ${preview.page.name}`;
  }
  const peak = preview.peakDay
    ? ` วันที่โพสต์มากที่สุดคือ ${formatThaiDate(preview.peakDay.date)} (${formatNumber(preview.peakDay.totalPosts)} โพสต์)`
    : '';
  const comparison = preview.previousMonthComparison
    ? ` เทียบกับเดือน ${preview.previousMonthComparison.month} (${formatNumber(preview.previousMonthComparison.totalPosts)} โพสต์) มีการเปลี่ยนแปลง ${preview.previousMonthComparison.difference >= 0 ? '+' : ''}${formatNumber(preview.previousMonthComparison.difference)} โพสต์`
    : '';
  return `ช่วง ${period} มีโพสต์รวม ${formatNumber(totalPosts)} โพสต์ เฉลี่ย ${preview.overview.averagePostsPerDay} โพสต์/วัน${peak} หมวดหมู่ที่มีมากที่สุดคือ ${topCategory}${comparison}`;
}

function buildExportPayload(data: ReportsApiViewModel): ReportPreviewExportPayload {
  const { preview, meta } = data;
  return {
    reportTitle: reportTypeLabel(preview.reportType),
    periodLabel: `${formatThaiDate(preview.dateRange.startDate)} – ${formatThaiDate(preview.dateRange.endDate)}`,
    pageLabel: preview.page.name,
    totalPosts: preview.overview.totalPosts,
    averagePostsPerDay: preview.overview.averagePostsPerDay,
    topCategory: preview.categoryBreakdown[0]?.name ?? '—',
    narrativeSummary: buildNarrative(preview),
    postListNote: `รายการโพสต์เป็น Preview สูงสุด ${meta.postListLimit} รายการจาก PostgreSQL (แสดง ${meta.postListCount} รายการ)${meta.postListTruncated ? ' และมีโพสต์เกินขอบเขตที่แสดง' : ''}`,
    posts: preview.posts,
  };
}

export default function ReportsView({
  data,
  isLoading,
  error,
  onRetry,
  onPreviewQueryChange,
  savedReports,
  isSavedReportsLoading,
  savedReportsError,
  onRetrySavedReports,
  onSavedReportsFiltersChange,
  savedReportDetail,
  isSavedReportDetailLoading,
  savedReportDetailError,
  onViewSavedReport,
  onRetrySavedReportDetail,
  onCloseSavedReportDetail,
}: ReportsViewProps) {
  const [reportType, setReportType] = useState<PreviewTab>('weekly');
  const [dailyDate, setDailyDate] = useState<string>(todayDate());
  const [weeklyEndDate, setWeeklyEndDate] = useState<string>(todayDate());
  const [monthlyMonth, setMonthlyMonth] = useState<string>(todayDate().slice(0, 7));
  const [savedFilters, setSavedFilters] = useState<SavedFiltersState>(DEFAULT_SAVED_FILTERS);

  const dateWindow = useMemo(() => {
    if (reportType === 'daily') {
      return { startDate: dailyDate, endDate: dailyDate };
    }
    if (reportType === 'weekly') {
      return getWeeklyDateWindow(weeklyEndDate);
    }
    const [yStr, mStr] = monthlyMonth.split('-');
    const year = Number(yStr);
    const monthIdx = Number(mStr) - 1;
    const lastDay = new Date(year, monthIdx + 1, 0).getDate();
    return {
      startDate: `${monthlyMonth}-01`,
      endDate: `${monthlyMonth}-${String(lastDay).padStart(2, '0')}`,
    };
  }, [reportType, dailyDate, weeklyEndDate, monthlyMonth]);

  useEffect(() => {
    onPreviewQueryChange({
      reportType: reportType as ReportType,
      startDate: dateWindow.startDate,
      endDate: dateWindow.endDate,
    });
  }, [dateWindow, onPreviewQueryChange, reportType]);

  useEffect(() => {
    onSavedReportsFiltersChange(toSavedQueryParams(savedFilters));
  }, [onSavedReportsFiltersChange, savedFilters]);

  const previewState = isLoading
    ? 'loading'
    : error
      ? 'error'
      : !data
        ? 'idle'
        : data.preview.overview.totalPosts === 0
          ? 'empty'
          : 'success';

  const savedState = isSavedReportsLoading
    ? 'loading'
    : savedReportsError
      ? 'error'
      : !savedReports
        ? 'idle'
        : savedReports.items.length === 0
          ? 'empty'
          : 'success';

  const detailState = isSavedReportDetailLoading
    ? 'loading'
    : savedReportDetailError
      ? 'error'
      : savedReportDetail
        ? 'success'
        : 'idle';

  const narrative = data ? buildNarrative(data.preview) : '';
  const periodLabel = data
    ? `${formatThaiDate(data.preview.dateRange.startDate)} – ${formatThaiDate(data.preview.dateRange.endDate)}`
    : '—';

  const handleExportExcel = () => {
    if (!data) return;
    exportReportPreviewToExcel(buildExportPayload(data));
  };

  const handleExportHtml = () => {
    if (!data) return;
    exportReportPreviewToHtmlSnapshot(buildExportPayload(data));
  };

  const handlePrint = () => {
    window.print();
  };

  const updateSavedFilters = (patch: Partial<SavedFiltersState>, resetPage = true) => {
    setSavedFilters((current) => ({
      ...current,
      ...patch,
      page: resetPage ? 1 : (patch.page ?? current.page),
    }));
  };

  return (
    <div className="space-y-6" data-reports-view-state={previewState}>
      {/* Header */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-semibold text-slate-900">
              รายงานสรุป
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              รายงานและสถิติจากข้อมูลจริงใน PostgreSQL Backend API สำหรับรายวัน รายสัปดาห์ และรายเดือน
            </p>
          </div>
          <div className="text-xs text-slate-500 sm:text-right">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-600">
              <Database className="h-3.5 w-3.5" />
              PostgreSQL Backend API
            </p>
            {data && (
              <p className="mt-2 tabular-nums">
                {reportTypeShortLabel(data.preview.reportType)} · {periodLabel}
              </p>
            )}
          </div>
        </div>
      </section>

      {/* A. Report Overview */}
      <section
        className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4"
        data-reports-overview="true"
      >
        <div>
          <h3 className="font-display text-base font-semibold text-slate-900">
            Report Overview · ภาพรวมรายงาน
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            สรุปจากข้อมูลจริงใน PostgreSQL Backend API และตาราง reports
          </p>
        </div>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <p className="text-xs text-slate-500">จำนวนรายงาน</p>
            <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
              {formatNumber(savedReports?.overview.totalReports ?? 0)}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              รายงานที่บันทึกไว้ใน PostgreSQL
            </p>
          </div>
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <p className="text-xs text-slate-500">จำนวนโพสต์ที่เกี่ยวข้อง</p>
            <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
              {formatNumber(data?.preview.overview.totalPosts ?? 0)}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              โพสต์ในช่วงเวลาของรายงาน Preview
            </p>
          </div>
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <p className="text-xs text-slate-500">ช่วงเวลาของรายงาน</p>
            <p className="mt-1 font-display text-base font-bold text-slate-900 tabular-nums">
              {periodLabel}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {data ? `${data.preview.dateRange.timeZone} · ${data.preview.overview.spanDays} วัน` : 'ยังไม่มีข้อมูล'}
            </p>
          </div>
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <p className="text-xs text-slate-500">สถานะข้อมูล</p>
            <p className="mt-1 font-display text-sm font-bold text-blue-700">
              {data ? 'PostgreSQL' : 'ยังไม่ได้โหลด'}
            </p>
            <p className="mt-1 text-[11px] text-slate-500">
              {data
                ? `${data.meta.previewOnly ? 'Preview only' : 'Saved'} · ${data.meta.snapshotSaved ? 'บันทึก Snapshot แล้ว' : 'ยังไม่บันทึก Snapshot'}`
                : 'กำลังรอข้อมูลจาก Backend API'}
            </p>
          </div>
        </div>
      </section>

      {/* Preview Filters + Export Controls */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4 no-print">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Report Preview · รายงานจากข้อมูลจริง
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              เลือกประเภทรายงานและช่วงเวลา ระบบจะดึงข้อมูลจาก PostgreSQL Backend API โดยตรง
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={!data || isLoading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-600/30 bg-emerald-50 text-xs font-medium text-emerald-800 hover:bg-emerald-100 transition-colors whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Export Excel (.xlsx)
            </button>
            <button
              type="button"
              onClick={handlePrint}
              disabled={!data || isLoading}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
            >
              <Printer className="h-3.5 w-3.5" />
              Export PDF (พิมพ์รายงาน)
            </button>
            <button
              type="button"
              onClick={handleExportHtml}
              disabled={!data || isLoading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors whitespace-nowrap disabled:cursor-not-allowed disabled:opacity-50"
              title="ดาวน์โหลดไฟล์เอกสารรายงาน HTML สำหรับเปิดดูหรือพิมพ์ภายหลัง"
            >
              <Download className="h-3.5 w-3.5" />
              ดาวน์โหลดเอกสาร
            </button>
          </div>
        </div>

        <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 pt-3 border-t border-slate-100">
          <div
            className="inline-flex items-center p-1 bg-slate-100 rounded-lg self-start"
            role="tablist"
            aria-label="ประเภทรายงาน"
          >
            {(
              [
                { id: 'daily', label: 'รายงานรายวัน' },
                { id: 'weekly', label: 'รายงานรายสัปดาห์' },
                { id: 'monthly', label: 'รายงานรายเดือน' },
              ] as const
            ).map((tab) => (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={reportType === tab.id}
                onClick={() => setReportType(tab.id)}
                className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                  reportType === tab.id
                    ? 'bg-white text-slate-900 shadow-xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 w-full lg:w-auto lg:min-w-[320px]">
            {reportType === 'daily' && (
              <div>
                <label htmlFor="rep-daily-date" className="block text-xs font-medium text-slate-600 mb-1.5">
                  เลือกวันที่
                </label>
                <input
                  id="rep-daily-date"
                  type="date"
                  value={dailyDate}
                  max={todayDate()}
                  onChange={(e) => setDailyDate(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
                />
              </div>
            )}
            {reportType === 'weekly' && (
              <div>
                <label htmlFor="rep-week-end" className="block text-xs font-medium text-slate-600 mb-1.5">
                  วันสิ้นสุดสัปดาห์ (ย้อนหลัง 7 วัน)
                </label>
                <input
                  id="rep-week-end"
                  type="date"
                  value={weeklyEndDate}
                  max={todayDate()}
                  onChange={(e) => setWeeklyEndDate(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
                />
              </div>
            )}
            {reportType === 'monthly' && (
              <div>
                <label htmlFor="rep-month" className="block text-xs font-medium text-slate-600 mb-1.5">
                  เลือกเดือน
                </label>
                <input
                  id="rep-month"
                  type="month"
                  value={monthlyMonth}
                  onChange={(e) => setMonthlyMonth(e.target.value)}
                  className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
                />
              </div>
            )}
            <div className="flex items-end">
              <button
                type="button"
                onClick={onRetry}
                disabled={isLoading}
                className="inline-flex items-center gap-1.5 h-10 px-3.5 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                โหลด Preview ใหม่
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* Preview States */}
      {previewState === 'loading' && (
        <div
          role="status"
          className="rounded-xl border border-blue-200 bg-blue-50 px-5 py-6 text-center text-sm text-blue-800"
        >
          กำลังโหลดรายงานจาก PostgreSQL Backend API...
        </div>
      )}

      {previewState === 'error' && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"
        >
          <p>โหลดรายงานจาก Backend API ไม่สำเร็จ: {error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100"
          >
            ลองโหลดอีกครั้ง
          </button>
        </div>
      )}

      {previewState === 'idle' && (
        <div role="status" className="rounded-xl border border-slate-200 bg-white px-5 py-8 text-center text-sm text-slate-600">
          ยังไม่ได้โหลดรายงานจาก PostgreSQL Backend API
        </div>
      )}

      {previewState === 'empty' && data && (
        <div
          role="status"
          className="rounded-xl border border-slate-200 bg-white px-5 py-8 text-center text-sm text-slate-600 space-y-1"
        >
          <p>ไม่พบโพสต์ในช่วงเวลาที่เลือก ({periodLabel})</p>
          <p className="text-xs text-slate-500">
            ข้อมูลนี้มาจาก PostgreSQL Backend API โดยตรง ไม่มีการสร้างข้อมูลจำลอง
          </p>
        </div>
      )}

      {previewState === 'success' && data && (
        <section className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-6 print-container">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-4 border-b border-slate-200">
            <div>
              <p className="text-xs font-medium text-blue-700">
                Social Media Analytics · เอกสารรายงานสรุป
              </p>
              <h3 className="font-display text-xl font-bold text-slate-900 mt-0.5">
                {reportTypeLabel(data.preview.reportType)}
              </h3>
            </div>
            <div className="text-xs text-slate-600 sm:text-right space-y-0.5">
              <div className="tabular-nums">ช่วงเวลา: {periodLabel}</div>
              <div>เพจ: {data.preview.page.name}</div>
              <div>สถานะ: Preview from PostgreSQL (ยังไม่บันทึก Snapshot)</div>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">จำนวนโพสต์ทั้งหมด</p>
              <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                {formatNumber(data.preview.overview.totalPosts)}
              </p>
            </div>
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">ค่าเฉลี่ยโพสต์ต่อวัน</p>
              <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                {data.preview.overview.averagePostsPerDay}
              </p>
            </div>
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">จำนวนวันในช่วงรายงาน</p>
              <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                {formatNumber(data.preview.overview.spanDays)}
              </p>
            </div>
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">วันที่มีโพสต์มากที่สุด</p>
              <p className="mt-1 font-display text-lg font-bold text-slate-900 tabular-nums">
                {data.preview.peakDay
                  ? `${formatThaiDate(data.preview.peakDay.date)} (${formatNumber(data.preview.peakDay.totalPosts)})`
                  : '—'}
              </p>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
              <h4 className="text-xs font-semibold text-slate-800">สรุปภาพรวมเนื้อหา</h4>
              <p className="text-sm text-slate-700 leading-relaxed">{narrative}</p>
              {data.preview.previousMonthComparison && (
                <p className="text-xs text-slate-600">
                  เปรียบเทียบเดือนก่อน ({data.preview.previousMonthComparison.month}):{' '}
                  {formatNumber(data.preview.previousMonthComparison.totalPosts)} โพสต์ ·{' '}
                  {data.preview.previousMonthComparison.difference >= 0 ? '+' : ''}
                  {formatNumber(data.preview.previousMonthComparison.difference)} โพสต์
                  {data.preview.previousMonthComparison.percentageChange !== null
                    ? ` (${data.preview.previousMonthComparison.percentageChange}%)`
                    : ''}
                </p>
              )}
            </div>
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
              <h4 className="text-xs font-semibold text-slate-800 mb-2">
                Workload · การกระจายช่วงเวลาโพสต์
              </h4>
              <dl className="grid grid-cols-2 gap-2 text-xs">
                <div className="flex justify-between bg-white rounded-md border border-slate-200 px-3 py-2">
                  <dt className="text-slate-600">ในเวลาราชการ</dt>
                  <dd className="font-semibold tabular-nums">{formatNumber(data.preview.workload.normalWorkdayPosts)}</dd>
                </div>
                <div className="flex justify-between bg-white rounded-md border border-slate-200 px-3 py-2">
                  <dt className="text-slate-600">นอกเวลาราชการ</dt>
                  <dd className="font-semibold tabular-nums">{formatNumber(data.preview.workload.outsideOfficePosts)}</dd>
                </div>
                <div className="flex justify-between bg-white rounded-md border border-slate-200 px-3 py-2">
                  <dt className="text-slate-600">วันหยุดสุดสัปดาห์</dt>
                  <dd className="font-semibold tabular-nums">{formatNumber(data.preview.workload.weekendPosts)}</dd>
                </div>
                <div className="flex justify-between bg-white rounded-md border border-slate-200 px-3 py-2">
                  <dt className="text-slate-600">วันหยุดนักขัตฤกษ์</dt>
                  <dd className="font-semibold tabular-nums">{formatNumber(data.preview.workload.holidayPosts)}</dd>
                </div>
              </dl>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                <h4 className="text-xs font-semibold text-slate-800">Category Breakdown · หมวดหมู่</h4>
              </div>
              {data.preview.categoryBreakdown.length === 0 ? (
                <p className="px-4 py-6 text-center text-xs text-slate-500">ไม่มีข้อมูลหมวดหมู่</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {data.preview.categoryBreakdown.map((category) => (
                    <li key={`${category.categoryId ?? 'uncategorized'}-${category.name}`} className="flex items-center justify-between px-4 py-2.5 text-xs">
                      <span className="flex items-center gap-2 text-slate-700">
                        <span className="inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: category.color }} />
                        {category.name}
                      </span>
                      <span className="font-semibold tabular-nums">{formatNumber(category.count)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <div className="border border-slate-200 rounded-lg overflow-hidden">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                <h4 className="text-xs font-semibold text-slate-800">Post Type Breakdown · ประเภทโพสต์</h4>
              </div>
              {data.preview.postTypeBreakdown.length === 0 ? (
                <p className="px-4 py-6 text-center text-xs text-slate-500">ไม่มีข้อมูลประเภทโพสต์</p>
              ) : (
                <ul className="divide-y divide-slate-100">
                  {data.preview.postTypeBreakdown.map((item) => (
                    <li key={item.type} className="flex items-center justify-between px-4 py-2.5 text-xs">
                      <span className="text-slate-700">{POST_TYPE_META[item.type]?.label ?? item.type}</span>
                      <span className="font-semibold tabular-nums">{formatNumber(item.count)}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>

          <div>
            <h4 className="font-display text-sm font-semibold text-slate-900 mb-3">
              โพสต์ในช่วงรายงาน (Preview สูงสุด {data.meta.postListLimit} รายการ · แสดง {formatNumber(data.meta.postListCount)} รายการ จากทั้งหมด {formatNumber(data.preview.overview.totalPosts)} โพสต์)
            </h4>
            {data.preview.posts.length === 0 ? (
              <div className="py-10 text-center text-sm text-slate-500 border border-dashed border-slate-200 rounded-lg">
                ไม่พบข้อมูลโพสต์ในช่วงวันที่ที่เลือก
              </div>
            ) : (
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-slate-50 border-b border-slate-200 text-slate-600 font-medium">
                      <th className="py-2.5 px-3">#</th>
                      <th className="py-2.5 px-3">เพจ</th>
                      <th className="py-2.5 px-3">ประเภท</th>
                      <th className="py-2.5 px-3">หมวดหมู่</th>
                      <th className="py-2.5 px-3">วันที่</th>
                      <th className="py-2.5 px-3">สรุปเนื้อหา</th>
                      <th className="py-2.5 px-3 text-right">Like / Share / Comment</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {data.preview.posts.map((post, idx) => (
                      <tr key={post.id} className="align-top">
                        <td className="py-2.5 px-3 tabular-nums text-slate-500">{idx + 1}</td>
                        <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                          {data.preview.page.name}
                        </td>
                        <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                          {POST_TYPE_META[post.postType]?.label ?? post.postType}
                        </td>
                        <td className="py-2.5 px-3 text-slate-800 whitespace-nowrap">{post.category}</td>
                        <td className="py-2.5 px-3 tabular-nums text-slate-600 whitespace-nowrap">
                          {formatThaiDate(post.createdTime, true)}
                        </td>
                        <td className="py-2.5 px-3 text-slate-700 max-w-md">
                          {post.aiSummary ?? post.message ?? '—'}
                        </td>
                        <td className="py-2.5 px-3 text-right tabular-nums text-slate-700 whitespace-nowrap">
                          {post.likeCount === null ? '—' : formatNumber(post.likeCount)} / {post.shareCount === null ? '—' : formatNumber(post.shareCount)} / {post.commentCount === null ? '—' : formatNumber(post.commentCount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {data.meta.postListTruncated && (
              <p className="mt-2 text-xs text-amber-700">
                แสดงเฉพาะโพสต์ล่าสุด {data.meta.postListLimit} รายการแรกจากทั้งหมด {formatNumber(data.preview.overview.totalPosts)} โพสต์
              </p>
            )}
          </div>
        </section>
      )}

      {/* D. Report Filters + B. Report List (saved reports from public.reports) */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display text-base font-semibold text-slate-900">
            Report List · รายการรายงานที่บันทึกไว้ใน PostgreSQL
          </h3>
          <p className="text-xs text-slate-500 mt-0.5">
            อ่านข้อมูลจากตาราง reports แบบอ่านอย่างเดียว พร้อมตัวกรองและแบ่งหน้า
          </p>
        </div>

        {/* D. Report Filters */}
        <div className="px-5 py-4 border-b border-slate-100 bg-slate-50/60 no-print" data-reports-filters="true">
          <h4 className="text-xs font-semibold text-slate-700 mb-3">
            Report Filters · ตัวกรองรายงาน
          </h4>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label htmlFor="saved-filter-type" className="block text-xs font-medium text-slate-600 mb-1">
                ประเภทรายงาน
              </label>
              <select
                id="saved-filter-type"
                value={savedFilters.reportType}
                onChange={(e) => updateSavedFilters({ reportType: e.target.value as '' | ReportType })}
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="">ทั้งหมด</option>
                <option value="daily">รายวัน</option>
                <option value="weekly">รายสัปดาห์</option>
                <option value="monthly">รายเดือน</option>
              </select>
            </div>
            <div>
              <label htmlFor="saved-filter-status" className="block text-xs font-medium text-slate-600 mb-1">
                สถานะ
              </label>
              <select
                id="saved-filter-status"
                value={savedFilters.status}
                onChange={(e) => updateSavedFilters({ status: e.target.value as '' | SavedReportStatus })}
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs text-slate-900 focus:outline-none focus:border-blue-600"
              >
                <option value="">ทั้งหมด</option>
                <option value="snapshot_available">มี Snapshot</option>
                <option value="snapshot_missing">ไม่มี Snapshot</option>
              </select>
            </div>
            <div>
              <label htmlFor="saved-filter-start" className="block text-xs font-medium text-slate-600 mb-1">
                ช่วงวันที่เริ่มต้น
              </label>
              <input
                id="saved-filter-start"
                type="date"
                value={savedFilters.startDate}
                max={savedFilters.endDate || undefined}
                onChange={(e) => updateSavedFilters({ startDate: e.target.value })}
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs tabular-nums text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
            <div>
              <label htmlFor="saved-filter-end" className="block text-xs font-medium text-slate-600 mb-1">
                ช่วงวันที่สิ้นสุด
              </label>
              <input
                id="saved-filter-end"
                type="date"
                value={savedFilters.endDate}
                min={savedFilters.startDate || undefined}
                onChange={(e) => updateSavedFilters({ endDate: e.target.value })}
                className="w-full h-9 px-2.5 rounded-lg border border-slate-200 bg-white text-xs tabular-nums text-slate-900 focus:outline-none focus:border-blue-600"
              />
            </div>
            <div className="flex items-end">
              <button
                type="button"
                onClick={() => setSavedFilters(DEFAULT_SAVED_FILTERS)}
                className="w-full h-9 inline-flex items-center justify-center gap-1.5 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                ล้างตัวกรอง
              </button>
            </div>
          </div>
        </div>

        <div data-saved-reports-state={savedState}>
          {savedState === 'loading' && (
            <div role="status" className="px-5 py-8 text-center text-sm text-blue-800 bg-blue-50">
              กำลังโหลดรายการรายงานจาก PostgreSQL Backend API...
            </div>
          )}

          {savedState === 'error' && (
            <div role="alert" className="px-5 py-8 text-center text-sm text-amber-900 bg-amber-50">
              <p>โหลดรายการรายงานไม่สำเร็จ: {savedReportsError}</p>
              <button
                type="button"
                onClick={onRetrySavedReports}
                className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100"
              >
                ลองโหลดอีกครั้ง
              </button>
            </div>
          )}

          {savedState === 'idle' && (
            <div role="status" className="px-5 py-8 text-center text-sm text-slate-600">
              ยังไม่ได้โหลดรายการรายงาน
            </div>
          )}

          {savedState === 'empty' && (
            <div role="status" className="px-5 py-8 text-center text-sm text-slate-600">
              ยังไม่มีรายงานที่บันทึกไว้ใน PostgreSQL ตามเงื่อนไขที่เลือก
            </div>
          )}

          {savedState === 'success' && savedReports && (
            <div>
              <div className="px-5 py-3 text-xs text-slate-600 border-b border-slate-100">
                ทั้งหมด {formatNumber(savedReports.overview.totalReports)} รายงาน · มี Snapshot {formatNumber(savedReports.overview.withSnapshot)} · ไม่มี Snapshot {formatNumber(savedReports.overview.withoutSnapshot)}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-sm">
                  <thead>
                    <tr className="bg-slate-50/70 border-b border-slate-200 text-xs font-medium text-slate-600">
                      <th className="py-3 pl-5 pr-3">ชื่อรายงาน</th>
                      <th className="py-3 px-3">ประเภทรายงาน</th>
                      <th className="py-3 px-3">วันที่สร้าง</th>
                      <th className="py-3 px-3">ช่วงข้อมูล</th>
                      <th className="py-3 px-3">สถานะ</th>
                      <th className="py-3 pl-3 pr-5 text-right">รายละเอียด</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {savedReports.items.map((report) => (
                      <tr key={report.id} className="hover:bg-slate-50/60">
                        <td className="py-3 pl-5 pr-3 font-medium text-slate-900">
                          {report.title ?? '—'}
                          <div className="text-[11px] font-normal text-slate-400 font-mono">{report.id}</div>
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-700 whitespace-nowrap">
                          {reportTypeShortLabel(report.reportType)}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {formatThaiDate(report.generatedAt, true)}
                        </td>
                        <td className="py-3 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {formatThaiDate(report.startDate)} – {formatThaiDate(report.endDate)}
                        </td>
                        <td className="py-3 px-3 whitespace-nowrap">
                          <span
                            className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${
                              report.status === 'snapshot_available'
                                ? 'border-emerald-200 bg-emerald-50 text-emerald-700'
                                : 'border-amber-200 bg-amber-50 text-amber-700'
                            }`}
                          >
                            {savedStatusLabel(report.status)}
                          </span>
                        </td>
                        <td className="py-3 pl-3 pr-5 text-right">
                          <button
                            type="button"
                            onClick={() => onViewSavedReport(report.id)}
                            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-200 bg-blue-50 px-3 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                          >
                            <Eye className="h-3.5 w-3.5" />
                            ดูรายละเอียด
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex flex-col sm:flex-row items-center justify-between gap-2 px-5 py-3 border-t border-slate-100 text-xs text-slate-600">
                <span className="tabular-nums">
                  หน้า {savedReports.pagination.page} / {Math.max(savedReports.pagination.totalPages, 1)} · ทั้งหมด {formatNumber(savedReports.pagination.totalItems)} รายการ
                </span>
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    disabled={!savedReports.pagination.hasPreviousPage || isSavedReportsLoading}
                    onClick={() => updateSavedFilters({ page: savedReports.pagination.page - 1 }, false)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <ChevronLeft className="h-3.5 w-3.5" />
                    ก่อนหน้า
                  </button>
                  <button
                    type="button"
                    disabled={!savedReports.pagination.hasNextPage || isSavedReportsLoading}
                    onClick={() => updateSavedFilters({ page: savedReports.pagination.page + 1 }, false)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-medium text-slate-700 hover:bg-slate-50 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    ถัดไป
                    <ChevronRight className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>
            </div>
          )}
        </div>
      </section>

      {/* C. Report Details */}
      <section
        className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden no-print"
        data-report-details-state={detailState}
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
          <div>
            <h3 className="font-display text-base font-semibold text-slate-900">
              Report Details · รายละเอียดรายงาน
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              แสดงข้อมูลจริงของรายงานที่เลือกจากตาราง reports ใน PostgreSQL
            </p>
          </div>
          {savedReportDetail && (
            <button
              type="button"
              onClick={onCloseSavedReportDetail}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50"
            >
              <X className="h-3.5 w-3.5" />
              ปิด
            </button>
          )}
        </div>

        {detailState === 'loading' && (
          <div role="status" className="px-5 py-8 text-center text-sm text-blue-800 bg-blue-50">
            กำลังโหลดรายละเอียดรายงานจาก PostgreSQL Backend API...
          </div>
        )}

        {detailState === 'error' && (
          <div role="alert" className="px-5 py-8 text-center text-sm text-amber-900 bg-amber-50">
            <p>โหลดรายละเอียดรายงานไม่สำเร็จ: {savedReportDetailError}</p>
            <button
              type="button"
              onClick={onRetrySavedReportDetail}
              className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100"
            >
              ลองโหลดอีกครั้ง
            </button>
          </div>
        )}

        {detailState === 'idle' && (
          <div role="status" className="px-5 py-8 text-center text-sm text-slate-600">
            ยังไม่ได้เลือกรายงาน — กด "ดูรายละเอียด" จากรายการรายงานด้านบน
          </div>
        )}

        {detailState === 'success' && savedReportDetail && (
          <div className="p-5 space-y-4">
            <dl className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-slate-500">ชื่อรายงาน</dt>
                <dd className="mt-1 font-semibold text-slate-900">{savedReportDetail.title ?? '—'}</dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-slate-500">รหัสรายงาน</dt>
                <dd className="mt-1 font-mono text-slate-900 break-all">{savedReportDetail.id}</dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-slate-500">ประเภทรายงาน</dt>
                <dd className="mt-1 font-semibold text-slate-900">{reportTypeLabel(savedReportDetail.reportType)}</dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-slate-500">ช่วงข้อมูล</dt>
                <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
                  {formatThaiDate(savedReportDetail.startDate)} – {formatThaiDate(savedReportDetail.endDate)}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-slate-500">วันที่สร้าง</dt>
                <dd className="mt-1 font-semibold text-slate-900 tabular-nums">
                  {formatThaiDate(savedReportDetail.generatedAt, true)}
                </dd>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-3">
                <dt className="text-slate-500">สถานะ</dt>
                <dd className="mt-1 font-semibold text-slate-900">
                  {savedStatusLabel(savedReportDetail.status)}
                </dd>
              </div>
            </dl>
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              <div>
                <h4 className="text-xs font-semibold text-slate-800 mb-2">Filters ที่บันทึกไว้</h4>
                <pre className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-700 overflow-x-auto">
                  {formatJsonBlock(savedReportDetail.filters)}
                </pre>
              </div>
              <div>
                <h4 className="text-xs font-semibold text-slate-800 mb-2">
                  Result Snapshot {savedReportDetail.hasSnapshot ? '(มีข้อมูล)' : '(ไม่มีข้อมูล)'}
                </h4>
                <pre className="rounded-lg border border-slate-200 bg-slate-50 p-3 text-[11px] text-slate-700 overflow-x-auto max-h-80">
                  {formatJsonBlock(savedReportDetail.snapshot)}
                </pre>
              </div>
            </div>
          </div>
        )}
      </section>

      {/* E. Report Creation Limitation */}
      <section
        className="rounded-xl border border-slate-200 bg-slate-50 px-5 py-4 text-sm text-slate-700 no-print"
        data-report-creation-limitation="true"
      >
        <div className="flex items-start gap-3">
          <AlertTriangle className="h-4 w-4 text-amber-600 mt-0.5 shrink-0" />
          <div className="space-y-1">
            <h3 className="font-semibold text-slate-900 text-sm">ข้อจำกัดการสร้างรายงาน</h3>
            <p className="text-xs leading-relaxed">
              Backend ยังไม่มี API สำหรับสร้างหรือบันทึกรายงาน/Snapshot ใหม่ลง PostgreSQL (ไม่มี POST /api/v1/reports)
              หน้านี้จึงแสดงเฉพาะรายงานที่บันทึกไว้ในตาราง reports และ Preview รายงานจากข้อมูลจริงแบบอ่านอย่างเดียว
              โดยไม่มีการสร้างข้อมูลจำลองหรือบันทึกข้อมูลลงฐานข้อมูล
            </p>
          </div>
          <Info className="h-4 w-4 text-slate-400 mt-0.5 shrink-0" />
        </div>
      </section>
    </div>
  );
}
