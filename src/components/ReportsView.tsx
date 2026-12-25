import { useEffect, useMemo, useState } from 'react';
import {
  Download,
  FileSpreadsheet,
  Printer,
} from 'lucide-react';
import {
  AnalysisReport,
  CategoryName,
  DailyStat,
  FacebookPage,
  MonthlyStat,
  Post,
} from '../types/analytics';
import {
  deduplicatePostsByPostId,
  formatNumber,
  formatThaiDate,
  getDaySpanInclusive,
  POST_TYPE_META,
} from '../services/postAnalyzer';
import {
  exportReportToExcel,
  exportReportToHtmlSnapshot,
} from '../services/exportService';
import { getWeeklyDateWindow } from '../services/dateOnly';
import type { ReportType, ReportsQueryParams } from '../types/api';

interface ReportsViewProps {
  posts: Post[];
  pages: FacebookPage[];
  reportsHistory: AnalysisReport[];
  dailyStats: DailyStat[];
  monthlyStats: MonthlyStat[];
  statsError: string | null;
  isStatsLoading: boolean;
  onRetryStats: () => void;
  statsStartDate: string;
  statsEndDate: string;
  onPreviewQueryChange: (query: ReportsQueryParams) => void;
}

type ReportTab = 'daily' | 'weekly' | 'monthly';

function todayDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

export default function ReportsView({
  posts,
  pages,
  reportsHistory,
  dailyStats,
  monthlyStats,
  statsError,
  isStatsLoading,
  onRetryStats,
  statsStartDate,
  statsEndDate,
  onPreviewQueryChange,
}: ReportsViewProps) {
  const [reportType, setReportType] = useState<ReportTab>('weekly');
  const [dailyDate, setDailyDate] = useState<string>(todayDate());
  const [weeklyEndDate, setWeeklyEndDate] = useState<string>(todayDate());
  const [monthlyMonth, setMonthlyMonth] = useState<string>(
    todayDate().slice(0, 7)
  );

  const { uniquePosts } = useMemo(() => deduplicatePostsByPostId(posts), [posts]);
  const pageNameMap = useMemo(
    () => new Map(pages.map((p) => [p.pageId, p.pageName])),
    [pages]
  );

  // Compute startDate & endDate based on reportType
  const dateWindow = useMemo(() => {
    if (reportType === 'daily') {
      return { startDate: dailyDate, endDate: dailyDate };
    }
    if (reportType === 'weekly') {
      return getWeeklyDateWindow(weeklyEndDate);
    }
    // monthly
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

  const scopedPosts = useMemo(() => {
    return uniquePosts
      .filter((post) => {
        const d = post.createdTime.slice(0, 10);
        if (d < dateWindow.startDate || d > dateWindow.endDate) return false;
        return true;
      })
      .sort((a, b) => b.createdTime.localeCompare(a.createdTime));
  }, [uniquePosts, dateWindow]);

  const scopedDailyStats = useMemo(
    () => dailyStats.filter((stat) => stat.date >= dateWindow.startDate && stat.date <= dateWindow.endDate),
    [dailyStats, dateWindow]
  );
  const reportTotalPosts = useMemo(() => {
    if (reportType === 'monthly') {
      return monthlyStats.find((stat) => stat.month === monthlyMonth)?.totalPosts ?? 0;
    }
    return scopedDailyStats.reduce((sum, stat) => sum + stat.totalPosts, 0);
  }, [reportType, monthlyStats, monthlyMonth, scopedDailyStats]);

  // Previous month calculation for Monthly comparison
  const prevMonthStats = useMemo(() => {
    if (reportType !== 'monthly') return null;
    const [yStr, mStr] = monthlyMonth.split('-');
    const d = new Date(Number(yStr), Number(mStr) - 2, 1);
    const prevYm = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(
      2,
      '0'
    )}`;
    const prevCount = monthlyStats.find((stat) => stat.month === prevYm)?.totalPosts ?? 0;

    const diff = reportTotalPosts - prevCount;
    const pctChange =
      prevCount > 0 ? Number(((diff / prevCount) * 100).toFixed(1)) : null;

    return { prevYm, prevCount, diff, pctChange };
  }, [reportType, monthlyMonth, monthlyStats, reportTotalPosts]);

  const analytics = useMemo(() => {
    const spanDays = getDaySpanInclusive(dateWindow.startDate, dateWindow.endDate);
    const avgPerDay = Number((reportTotalPosts / spanDays).toFixed(2));

    // Category distribution
    const catCount = new Map<CategoryName, number>();
    for (const stat of scopedDailyStats) {
      for (const [name, count] of Object.entries(stat.categorySummary)) {
        const categoryName = name as CategoryName;
        catCount.set(categoryName, (catCount.get(categoryName) ?? 0) + (count ?? 0));
      }
    }
    const sortedCategories = Array.from(catCount.entries()).sort(
      (a, b) => b[1] - a[1]
    );
    const topCategory: CategoryName | '-' = sortedCategories[0]?.[0] ?? '-';

    // Peak day for weekly
    const dayCount = new Map<string, number>();
    for (const stat of scopedDailyStats) {
      dayCount.set(stat.date, stat.totalPosts);
    }
    const topDayEntry = Array.from(dayCount.entries()).sort((a, b) => b[1] - a[1])[0];

    // Keywords frequency
    const kwCount = new Map<string, number>();
    // Stats documents do not store topic keywords; do not infer them from a partial Posts page.
    const frequentTopics = Array.from(kwCount.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([kw, count]) => `${kw} (${count})`);

    // Build dynamic Thai narrative summary
    let narrative = '';
    if (reportTotalPosts === 0) {
      narrative = 'ไม่พบโพสต์ในช่วงเวลาและเพจที่เลือก';
    } else if (reportType === 'daily') {
      const topicsList = sortedCategories
        .map(([cat, count]) => `${cat} (${count})`)
        .join(', ');
      narrative = `ประจำวันที่ ${formatThaiDate(
        dateWindow.startDate
      )} มีการเผยแพร่ทั้งหมด ${reportTotalPosts} โพสต์ หัวข้อที่เผยแพร่ ได้แก่ ${topicsList}`;
    } else if (reportType === 'weekly') {
      narrative = `ช่วงวันที่ ${formatThaiDate(
        dateWindow.startDate
      )} – ${formatThaiDate(dateWindow.endDate)} มีโพสต์รวม ${
        reportTotalPosts
      } โพสต์ เฉลี่ย ${avgPerDay} โพสต์/วัน วันที่โพสต์มากที่สุดคือ ${
        topDayEntry ? `${formatThaiDate(topDayEntry[0])} (${topDayEntry[1]} โพสต์)` : '-'
      } โดยหมวดหมู่เด่นคือ ${topCategory}`;
    } else {
      const cmpText =
        prevMonthStats && prevMonthStats.pctChange !== null
          ? ` (${prevMonthStats.diff >= 0 ? 'เพิ่มขึ้น' : 'ลดลง'} ${Math.abs(
              prevMonthStats.pctChange
            )}% เทียบกับเดือนก่อนที่มี ${prevMonthStats.prevCount} โพสต์)`
          : '';
      narrative = `ภาพรวมเดือนนี้มีโพสต์รวม ${reportTotalPosts} โพสต์ เฉลี่ย ${avgPerDay} โพสต์/วัน${cmpText} หมวดหมู่ที่มีการโพสต์มากที่สุดคือ ${topCategory}`;
    }

    return {
      avgPerDay,
      sortedCategories,
      topCategory,
      topDayEntry,
      frequentTopics,
      narrative,
    };
  }, [scopedDailyStats, reportTotalPosts, dateWindow, reportType, prevMonthStats]);

  const reportTitle =
    reportType === 'daily'
      ? 'รายงานสรุปรายวัน (Daily Report)'
      : reportType === 'weekly'
      ? 'รายงานสรุปรายสัปดาห์ (Weekly Report)'
      : 'รายงานสรุปรายเดือน (Monthly Report)';

  const pageLabel = 'ทุกเพจ';

  const periodLabel =
    reportType === 'daily'
      ? formatThaiDate(dateWindow.startDate)
      : `${formatThaiDate(dateWindow.startDate)} – ${formatThaiDate(
          dateWindow.endDate
        )}`;

  const handleExportExcel = () => {
    exportReportToExcel({
      reportTitle,
      periodLabel,
      pageLabel,
      totalPosts: reportTotalPosts,
      averagePostsPerDay: analytics.avgPerDay,
      topCategory: analytics.topCategory,
      narrativeSummary: analytics.narrative,
      postListNote: `รายการโพสต์เป็นข้อมูลที่โหลดอยู่ในหน้าปัจจุบัน (สูงสุด 50 รายการ); ตัวเลขสรุปคำนวณจาก Stats ของ Firestore`,
      posts: scopedPosts,
      pages,
    });
  };

  const handlePrintPdf = () => {
    window.print();
  };

  const handleDownloadHtml = () => {
    exportReportToHtmlSnapshot({
      reportTitle,
      periodLabel,
      pageLabel,
      totalPosts: reportTotalPosts,
      averagePostsPerDay: analytics.avgPerDay,
      topCategory: analytics.topCategory,
      narrativeSummary: analytics.narrative,
      postListNote: `รายการโพสต์เป็นข้อมูลที่โหลดอยู่ในหน้าปัจจุบัน (สูงสุด 50 รายการ); ตัวเลขสรุปคำนวณจาก Stats ของ Firestore`,
      posts: scopedPosts,
      pages,
    });
  };

  if (isStatsLoading) {
    return <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-5 py-6 text-center text-sm text-blue-800">กำลังโหลด Stats จาก Firestore...</div>;
  }
  if (statsError) {
    return <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"><p>โหลด Stats จาก Firestore ไม่สำเร็จ: {statsError}</p><button type="button" onClick={onRetryStats} className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100">ลองโหลดอีกครั้ง</button></div>;
  }
  if ((reportType === 'monthly' && monthlyStats.length === 0) || (reportType !== 'monthly' && dailyStats.length === 0)) {
    return <div role="status" className="rounded-xl border border-slate-200 bg-white px-5 py-10 text-center text-sm text-slate-600">ยังไม่มี {reportType === 'monthly' ? 'Monthly' : 'Daily'} Stats ที่ยืนยัน Page ID ของเพจนี้ จึงยังสร้างรายงานไม่ได้</div>;
  }

  return (
    <div className="space-y-6">
      {statsError ? (
        <div role="alert" className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
          <span>โหลด Stats จาก Firestore ไม่สำเร็จ: {statsError}</span>
          <button type="button" onClick={onRetryStats} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100">ลองโหลดอีกครั้ง</button>
        </div>
      ) : dailyStats.length === 0 && monthlyStats.length === 0 ? (
        <div role="status" className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-center text-sm text-slate-600">
          ยังไม่มี Stats จริงใน Firestore สำหรับสร้างรายงาน
        </div>
      ) : null}
      {/* Controls & Export Actions (hidden on print) */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4 no-print">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          {/* Segmented report type switcher */}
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

          {/* Export Buttons */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg border border-emerald-600/30 bg-emerald-50 text-xs font-medium text-emerald-800 hover:bg-emerald-100 transition-colors whitespace-nowrap"
            >
              <FileSpreadsheet className="h-3.5 w-3.5" />
              Export Excel (.xlsx)
            </button>

            <button
              type="button"
              onClick={handlePrintPdf}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors whitespace-nowrap"
            >
              <Printer className="h-3.5 w-3.5" />
              Export PDF (พิมพ์รายงาน)
            </button>

            <button
              type="button"
              onClick={handleDownloadHtml}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 transition-colors whitespace-nowrap"
              title="ดาวน์โหลดไฟล์เอกสารรายงาน HTML สำหรับเปิดดูหรือพิมพ์ภายหลัง"
            >
              <Download className="h-3.5 w-3.5" />
              ดาวน์โหลดเอกสาร
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4 pt-3 border-t border-slate-100">
          {reportType === 'daily' && (
            <div>
              <label
                htmlFor="rep-daily-date"
                className="block text-xs font-medium text-slate-600 mb-1.5"
              >
                เลือกวันที่
              </label>
              <input
                id="rep-daily-date"
                type="date"
                value={dailyDate}
                min={statsStartDate}
                max={statsEndDate}
                onChange={(e) => setDailyDate(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
              />
            </div>
          )}

          {reportType === 'weekly' && (
            <div>
              <label
                htmlFor="rep-week-end"
                className="block text-xs font-medium text-slate-600 mb-1.5"
              >
                วันสิ้นสุดสัปดาห์ (ย้อนหลัง 7 วัน)
              </label>
              <input
                id="rep-week-end"
                type="date"
                value={weeklyEndDate}
                min={statsStartDate}
                max={statsEndDate}
                onChange={(e) => setWeeklyEndDate(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
              />
            </div>
          )}

          {reportType === 'monthly' && (
            <div>
              <label
                htmlFor="rep-month"
                className="block text-xs font-medium text-slate-600 mb-1.5"
              >
                เลือกเดือน
              </label>
              <input
                id="rep-month"
                type="month"
                value={monthlyMonth}
                min={statsStartDate.slice(0, 7)}
                max={statsEndDate.slice(0, 7)}
                onChange={(e) => setMonthlyMonth(e.target.value)}
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:border-blue-600"
              />
            </div>
          )}

        </div>
      </section>

      {/* Printable Report Sheet */}
      <section className="bg-white border border-slate-200 rounded-xl p-6 shadow-2xs space-y-6 print-container">
        <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-2 pb-4 border-b border-slate-200">
          <div>
            <p className="text-xs font-medium text-blue-700">
              Social Media Analytics · เอกสารรายงานสรุป
            </p>
            <h2 className="font-display text-xl font-bold text-slate-900 mt-0.5">
              {reportTitle}
            </h2>
          </div>
          <div className="text-xs text-slate-600 sm:text-right space-y-0.5">
            <div className="tabular-nums">ช่วงเวลา: {periodLabel}</div>
            <div>ขอบเขต: {pageLabel}</div>
          </div>
        </div>

        {/* Report Specific KPI Strip */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <p className="text-xs text-slate-500">จำนวนโพสต์ทั้งหมด</p>
            <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
              {formatNumber(reportTotalPosts)}
            </p>
          </div>

          {reportType !== 'daily' && (
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">ค่าเฉลี่ยโพสต์ต่อวัน</p>
              <p className="mt-1 font-display text-2xl font-bold text-slate-900 tabular-nums">
                {analytics.avgPerDay}
              </p>
            </div>
          )}

          {reportType === 'weekly' && (
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">วันที่มีโพสต์มากที่สุด</p>
              <p className="mt-1 font-display text-lg font-bold text-slate-900 tabular-nums">
                {analytics.topDayEntry
                  ? `${formatThaiDate(analytics.topDayEntry[0])} (${
                      analytics.topDayEntry[1]
                    })`
                  : '-'}
              </p>
            </div>
          )}

          {reportType === 'monthly' && prevMonthStats && (
            <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
              <p className="text-xs text-slate-500">เปรียบเทียบกับเดือนก่อน</p>
              <p className="mt-1 font-display text-lg font-bold text-slate-900 tabular-nums">
                {prevMonthStats.pctChange === null
                  ? `เดือนก่อน ${prevMonthStats.prevCount} โพสต์`
                  : `${prevMonthStats.diff >= 0 ? '+' : ''}${
                      prevMonthStats.pctChange
                    }% (${prevMonthStats.diff >= 0 ? '+' : ''}${
                      prevMonthStats.diff
                    })`}
              </p>
            </div>
          )}

          <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
            <p className="text-xs text-slate-500">
              {reportType === 'daily'
                ? 'หัวข้อที่เผยแพร่มากสุด'
                : 'หมวดหมู่ที่มีการโพสต์มากที่สุด'}
            </p>
            <p className="mt-1 font-display text-base font-bold text-blue-700">
              {analytics.topCategory}
            </p>
          </div>
        </div>

        {/* Summary Narrative & Frequent Keywords */}
        <div className="p-4 rounded-lg bg-slate-50 border border-slate-200 space-y-2">
          <h3 className="text-xs font-semibold text-slate-800">
            สรุปภาพรวมเนื้อหา
          </h3>
          <p className="text-sm text-slate-700 leading-relaxed">
            {analytics.narrative}
          </p>
          {analytics.frequentTopics.length > 0 && (
            <p className="text-xs text-slate-600 pt-1">
              <strong className="text-slate-800">คำสำคัญที่ถูกพูดถึงบ่อย:</strong>{' '}
              {analytics.frequentTopics.join(' · ')}
            </p>
          )}
        </div>

        {/* Published Topics Breakdown & Post List */}
        <div>
          <h3 className="font-display text-sm font-semibold text-slate-900 mb-3">
            โพสต์ในช่วงรายงานที่โหลดไว้ (สูงสุด 50 รายการ · ทั้งช่วงมี {reportTotalPosts} โพสต์จาก Stats)
          </h3>

          {scopedPosts.length === 0 ? (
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
                  {scopedPosts.map((post, idx) => (
                    <tr key={post.id} className="align-top">
                      <td className="py-2.5 px-3 tabular-nums text-slate-500">
                        {idx + 1}
                      </td>
                      <td className="py-2.5 px-3 font-medium text-slate-900 whitespace-nowrap">
                        {pageNameMap.get(post.pageId) ?? post.pageId}
                      </td>
                      <td className="py-2.5 px-3 text-slate-600 whitespace-nowrap">
                        {POST_TYPE_META[post.postType].label}
                      </td>
                      <td className="py-2.5 px-3 text-slate-800 whitespace-nowrap">
                        {post.category}
                      </td>
                      <td className="py-2.5 px-3 tabular-nums text-slate-600 whitespace-nowrap">
                        {formatThaiDate(post.createdTime, true)}
                      </td>
                      <td className="py-2.5 px-3 text-slate-700 max-w-md">
                        {post.aiSummary}
                      </td>
                      <td className="py-2.5 px-3 text-right tabular-nums text-slate-700 whitespace-nowrap">
                        {formatNumber(post.likeCount)} / {formatNumber(post.shareCount)} / {formatNumber(post.commentCount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      </section>

      {/* Saved Reports History (hidden on print) */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden no-print">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display text-base font-semibold text-slate-900">
            ประวัติรายงานสรุป
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse text-sm">
            <thead>
              <tr className="bg-slate-50/70 border-b border-slate-200 text-xs font-medium text-slate-600">
                <th className="py-3 pl-5 pr-3">ประเภทรายงาน</th>
                <th className="py-3 px-3">ช่วงวันที่</th>
                <th className="py-3 px-3 text-right">จำนวนโพสต์</th>
                <th className="py-3 px-3 text-right">เฉลี่ย/วัน</th>
                <th className="py-3 px-3">สรุปผล</th>
                <th className="py-3 pl-3 pr-5 text-right">สร้างเมื่อ</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {reportsHistory.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-5 py-8 text-center text-sm text-slate-500">
                    ยังไม่มีระบบบันทึกประวัติรายงานใน Firestore
                  </td>
                </tr>
              ) : reportsHistory.map((rep) => (
                <tr key={rep.id} className="hover:bg-slate-50/60">
                  <td className="py-3 pl-5 pr-3 font-medium text-slate-900 whitespace-nowrap">
                    {rep.reportType === 'daily'
                      ? 'รายวัน'
                      : rep.reportType === 'weekly'
                      ? 'รายสัปดาห์'
                      : 'รายเดือน'}
                  </td>
                  <td className="py-3 px-3 text-xs text-slate-600 tabular-nums whitespace-nowrap">
                    {formatThaiDate(rep.startDate)} – {formatThaiDate(rep.endDate)}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums font-semibold text-slate-900">
                    {formatNumber(rep.totalPosts)}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums text-slate-700">
                    {rep.averagePostsPerDay}
                  </td>
                  <td className="py-3 px-3 text-xs text-slate-600 max-w-md">
                    {rep.summary}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-right text-xs text-slate-500 tabular-nums whitespace-nowrap">
                    {formatThaiDate(rep.createdAt, true)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
