import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Line,
  LineChart,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  CalendarRange,
  Clock,
  FilterX,
  Layers,
  TrendingUp,
} from 'lucide-react';
import {
  Category,
  DailyStat,
  DashboardFilterState,
  MonthlyStat,
  Post,
  PostType,
  TimeGranularity,
} from '../types/analytics';
import {
  filterPosts,
  formatNumber,
  formatThaiDate,
  getDaySpanInclusive,
  POST_TYPE_META,
  POST_TYPE_ORDER,
} from '../services/postAnalyzer';
import {
  mergeCategorySummariesFromDailyStats,
  queryDailyStatsRange,
  queryMonthlyStatsRange,
  sumPostTypeCountFromDailyStat,
} from '../services/statsAggregationService';

interface DashboardViewProps {
  posts: Post[];
  dailyStats: DailyStat[];
  monthlyStats: MonthlyStat[];
  categories: Category[];
  filters: DashboardFilterState;
  onChangeFilters: (next: DashboardFilterState) => void;
  onResetFilters: () => void;
  onOpenPostsWithFilter: (postType?: PostType | 'all') => void;
  isStatsLoading: boolean;
  statsError: string | null;
  onRetryStats: () => void;
  statsStartDate: string;
  statsEndDate: string;
}

const GRANULARITY_OPTIONS: Array<{ value: TimeGranularity; label: string }> = [
  { value: 'daily', label: 'รายวัน' },
  { value: 'weekly', label: 'รายสัปดาห์' },
  { value: 'monthly', label: 'รายเดือน' },
  { value: 'yearly', label: 'รายปี' },
];

function todayDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

export default function DashboardView({
  posts,
  dailyStats,
  monthlyStats,
  categories,
  filters,
  onChangeFilters,
  onResetFilters,
  onOpenPostsWithFilter,
  isStatsLoading,
  statsError,
  onRetryStats,
  statsStartDate,
  statsEndDate,
}: DashboardViewProps) {
  const isAllPages = filters.pageId === 'all';
  const scopedDailyStats = useMemo(
    () => queryDailyStatsRange(dailyStats, filters.startDate, filters.endDate),
    [dailyStats, filters.startDate, filters.endDate]
  );
  const scopedMonthlyStats = useMemo(
    () => queryMonthlyStatsRange(monthlyStats, filters.startDate, filters.endDate),
    [monthlyStats, filters.startDate, filters.endDate]
  );

  const filteredPosts = useMemo(() => filterPosts(posts, filters), [posts, filters]);

  // Summary card metrics: reads from daily_stats when pageId === 'all' (Spark Plan Read Optimization)
  const kpiMetrics = useMemo(() => {
    const today = todayDate();
    const todayObj = new Date(`${today}T00:00:00`);
    const weekStartObj = new Date(todayObj);
    weekStartObj.setDate(todayObj.getDate() - 6);
    const weekStartStr = weekStartObj.toISOString().slice(0, 10);
    const spanDays = getDaySpanInclusive(filters.startDate, filters.endDate);

    if (isAllPages) {
      const totalPosts = scopedDailyStats.reduce(
        (sum, d) => sum + sumPostTypeCountFromDailyStat(d, filters.postType),
        0
      );
      const todayStat = dailyStats.find((d) => d.date === today);
      const todayPosts = todayStat
        ? sumPostTypeCountFromDailyStat(todayStat, filters.postType)
        : 0;
      const weekPosts = dailyStats
        .filter((d) => d.date >= weekStartStr && d.date <= today)
        .reduce(
          (sum, d) => sum + sumPostTypeCountFromDailyStat(d, filters.postType),
          0
        );

      return {
        totalPosts,
        todayPosts,
        weekPosts,
        avgPerDay: Number((totalPosts / spanDays).toFixed(2)),
        spanDays,
      };
    }

    return { totalPosts: 0, todayPosts: 0, weekPosts: 0, avgPerDay: 0, spanDays };
  }, [
    isAllPages,
    scopedDailyStats,
    dailyStats,
    posts,
    filteredPosts,
    filters,
  ]);

  // Post Type breakdown: reads directly from daily_stats summary when viewing all pages
  const postTypeStats = useMemo(() => {
    const counts = new Map<PostType, number>();
    for (const type of POST_TYPE_ORDER) counts.set(type, 0);

    if (isAllPages) {
      for (const d of scopedDailyStats) {
        for (const type of POST_TYPE_ORDER) {
          if (filters.postType === 'all' || filters.postType === type) {
            counts.set(
              type,
              (counts.get(type) ?? 0) + (d.postTypeSummary[type] ?? 0)
            );
          }
        }
      }
    } else {
      for (const post of filteredPosts) {
        counts.set(post.postType, (counts.get(post.postType) ?? 0) + 1);
      }
    }

    const total = Array.from(counts.values()).reduce((a, b) => a + b, 0);

    return POST_TYPE_ORDER.map((type) => ({
      type,
      label: POST_TYPE_META[type].label,
      thaiLabel: POST_TYPE_META[type].thaiLabel,
      count: counts.get(type) ?? 0,
      color: POST_TYPE_META[type].color,
      percentage:
        total > 0
          ? Number((((counts.get(type) ?? 0) / total) * 100).toFixed(1))
          : 0,
    }));
  }, [isAllPages, scopedDailyStats, filteredPosts, filters.postType]);

  // Primary Bar Chart data adapting to selected granularity (daily / weekly / monthly / yearly)
  const periodBarData = useMemo(() => {
    const bucket = new Map<string, { label: string; sortKey: string; count: number }>();

    for (const stat of scopedDailyStats) {
      const dateStr = stat.date;
      const count = sumPostTypeCountFromDailyStat(stat, filters.postType);
      const d = new Date(`${dateStr}T00:00:00`);

      let sortKey = dateStr;
      let label = dateStr;

      if (filters.granularity === 'daily') {
        sortKey = dateStr;
        label = `${d.getDate()}/${d.getMonth() + 1}`;
      } else if (filters.granularity === 'weekly') {
        // Group by Monday start of week
        const dayOfWeek = (d.getDay() + 6) % 7; // Mon=0
        const weekStart = new Date(d);
        weekStart.setDate(d.getDate() - dayOfWeek);
        sortKey = weekStart.toISOString().slice(0, 10);
        label = `สัปดาห์ ${weekStart.getDate()}/${weekStart.getMonth() + 1}`;
      } else if (filters.granularity === 'monthly') {
        const ym = dateStr.slice(0, 7);
        sortKey = ym;
        const thaiMonths = [
          'ม.ค.',
          'ก.พ.',
          'มี.ค.',
          'เม.ย.',
          'พ.ค.',
          'มิ.ย.',
          'ก.ค.',
          'ส.ค.',
          'ก.ย.',
          'ต.ค.',
          'พ.ย.',
          'ธ.ค.',
        ];
        label = `${thaiMonths[d.getMonth()]} ${(d.getFullYear() + 543)
          .toString()
          .slice(-2)}`;
      } else {
        const y = String(d.getFullYear());
        sortKey = y;
        label = `พ.ศ. ${d.getFullYear() + 543}`;
      }

      const existing = bucket.get(sortKey);
      if (existing) {
        existing.count += count;
      } else {
        bucket.set(sortKey, { sortKey, label, count });
      }
    }

    const sorted = Array.from(bucket.values()).sort((a, b) =>
      a.sortKey.localeCompare(b.sortKey)
    );

    // Keep chart readable if daily spans many days
    return filters.granularity === 'daily' && sorted.length > 18
      ? sorted.slice(-18)
      : sorted;
  }, [scopedDailyStats, filters.granularity, filters.postType]);

  // Monthly Trend Line Chart: uses monthly_stats summary docs when viewing all pages
  const monthlyTrendData = useMemo(() => {
    const thaiMonths = [
      'ม.ค.',
      'ก.พ.',
      'มี.ค.',
      'เม.ย.',
      'พ.ค.',
      'มิ.ย.',
      'ก.ค.',
      'ส.ค.',
      'ก.ย.',
      'ต.ค.',
      'พ.ย.',
      'ธ.ค.',
    ];

    if (isAllPages) {
      return scopedMonthlyStats.map((m) => {
        const d = new Date(`${m.month}-01T00:00:00`);
        const label = `${thaiMonths[d.getMonth()]} ${(d.getFullYear() + 543)
          .toString()
          .slice(-2)}`;
        const count =
          filters.postType === 'all'
            ? m.totalPosts
            : m.postTypeSummary[filters.postType] ?? 0;
        return {
          sortKey: m.month,
          month: label,
          posts: count,
        };
      });
    }

    return [];
  }, [isAllPages, scopedMonthlyStats, filteredPosts, filters.postType]);

  // Pie Chart: Category share (uses daily_stats categorySummary when viewing all pages & all types)
  const categoryPieData = useMemo(() => {
    const colorMap = new Map<string, string>(categories.map((c) => [c.categoryName, c.color]));

    if (isAllPages && filters.postType === 'all') {
      const merged = mergeCategorySummariesFromDailyStats(scopedDailyStats);
      const total = merged.reduce((sum, item) => sum + item.value, 0);
      return merged
        .map(({ name, value }) => ({
          name,
          value,
          color: colorMap.get(name) ?? '#64748B',
          percent: total > 0 ? Number(((value / total) * 100).toFixed(1)) : 0,
        }))
        .sort((a, b) => b.value - a.value);
    }

    return [];
  }, [isAllPages, filters.postType, scopedDailyStats, filteredPosts, categories]);

  // Peak Posting Time Slots (3-hour intervals)
  const peakTimeStats = useMemo(() => {
    const slots = [
      { key: '06-09', label: '06:00-08:59', start: 6, end: 8, count: 0 },
      { key: '09-12', label: '09:00-11:59', start: 9, end: 11, count: 0 },
      { key: '12-15', label: '12:00-14:59', start: 12, end: 14, count: 0 },
      { key: '15-18', label: '15:00-17:59', start: 15, end: 17, count: 0 },
      { key: '18-21', label: '18:00-20:59', start: 18, end: 20, count: 0 },
      { key: '21-06', label: '21:00-05:59', start: 21, end: 29, count: 0 },
    ];

    return { slots: [] as typeof slots, peakLabel: '-', peakCount: 0 };
  }, [filteredPosts]);

  if (isStatsLoading) {
    return <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-6 text-center text-sm text-blue-800">กำลังโหลด Daily/Monthly Stats จาก Firestore...</div>;
  }
  if (statsError) {
    return <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"><p>โหลดสถิติจาก Firestore ไม่สำเร็จ: {statsError}</p><button type="button" onClick={onRetryStats} className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100">ลองโหลดสถิติอีกครั้ง</button></div>;
  }
  if (dailyStats.length === 0 || monthlyStats.length === 0) {
    return <div role="status" className="rounded-xl border border-slate-200 bg-white px-5 py-10 text-center text-sm text-slate-600">ยังไม่มี Daily และ Monthly Stats ที่ยืนยัน Page ID ของเพจนี้ จึงยังไม่แสดง Dashboard</div>;
  }

  return (
    <div className="space-y-6">
      {isStatsLoading ? (
        <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          กำลังโหลด Daily/Monthly Stats จาก Firestore...
        </div>
      ) : statsError ? (
        <div role="alert" className="flex flex-col gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900 sm:flex-row sm:items-center sm:justify-between">
          <span>โหลดสถิติจาก Firestore ไม่สำเร็จ: {statsError}</span>
          <button type="button" onClick={onRetryStats} className="rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100">ลองโหลดสถิติอีกครั้ง</button>
        </div>
      ) : dailyStats.length === 0 && monthlyStats.length === 0 ? (
        <div role="status" className="rounded-xl border border-slate-200 bg-white px-4 py-6 text-center text-sm text-slate-600">
          ยังไม่มี Daily/Monthly Stats ใน Firestore สำหรับสร้าง Dashboard
        </div>
      ) : null}
      {/* Filter Toolbar */}
      <section
        aria-label="ตัวกรองข้อมูล Dashboard"
        className="bg-white border border-slate-200 rounded-xl p-4 sm:p-5 shadow-2xs"
      >
        <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 flex-1">
            <div>
              <label
                htmlFor="dash-start-date"
                className="block text-xs font-medium text-slate-600 mb-1.5"
              >
                วันที่เริ่มต้น
              </label>
              <input
                id="dash-start-date"
                type="date"
                value={filters.startDate}
                min={statsStartDate}
                max={statsEndDate}
                onChange={(e) =>
                  onChangeFilters({ ...filters, startDate: e.target.value })
                }
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="dash-end-date"
                className="block text-xs font-medium text-slate-600 mb-1.5"
              >
                วันที่สิ้นสุด
              </label>
              <input
                id="dash-end-date"
                type="date"
                value={filters.endDate}
                min={filters.startDate < statsStartDate ? statsStartDate : filters.startDate}
                max={statsEndDate}
                onChange={(e) =>
                  onChangeFilters({ ...filters, endDate: e.target.value })
                }
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 tabular-nums focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              />
            </div>

            <div>
              <label
                htmlFor="dash-post-type"
                className="block text-xs font-medium text-slate-600 mb-1.5"
              >
                ประเภทโพสต์
              </label>
              <select
                id="dash-post-type"
                value={filters.postType}
                onChange={(e) =>
                  onChangeFilters({
                    ...filters,
                    postType: e.target.value as PostType | 'all',
                  })
                }
                className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
              >
                <option value="all">ทุกประเภทโพสต์</option>
                {POST_TYPE_ORDER.map((type) => (
                  <option key={type} value={type}>
                    {POST_TYPE_META[type].label} ({POST_TYPE_META[type].thaiLabel})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div
              className="inline-flex items-center p-1 bg-slate-100 rounded-lg"
              role="group"
              aria-label="มุมมองช่วงเวลา"
            >
              {GRANULARITY_OPTIONS.map((opt) => {
                const active = filters.granularity === opt.value;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    onClick={() =>
                      onChangeFilters({ ...filters, granularity: opt.value })
                    }
                    className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-white text-slate-900 shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onResetFilters}
              className="inline-flex items-center gap-1.5 h-9 px-3 rounded-lg border border-slate-200 bg-white text-xs font-medium text-slate-600 hover:bg-slate-50 hover:text-slate-900 transition-colors whitespace-nowrap shrink-0"
            >
              <FilterX className="h-3.5 w-3.5" />
              รีเซ็ต
            </button>
          </div>
        </div>

        <div className="mt-3 pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
          <span>
            {isAllPages
              ? 'โหมดประหยัด Reads: ดึงภาพรวมจากเอกสารสรุป daily_stats และ monthly_stats'
              : 'โหมดกรองรายเพจ: คำนวณข้อมูลเฉพาะเพจที่เลือก'}
          </span>
          <span className="tabular-nums">
            เอกสารสรุปในช่วง: {scopedDailyStats.length} วัน · {scopedMonthlyStats.length} เดือน
          </span>
        </div>
      </section>

      {/* Summary KPI Cards */}
      <section
        aria-label="สรุปตัวเลขสำคัญ"
        className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
      >
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <p className="text-xs font-medium text-slate-500">จำนวนโพสต์ทั้งหมด</p>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="font-display text-3xl font-bold text-slate-900 tabular-nums">
              {formatNumber(kpiMetrics.totalPosts)}
            </span>
            <span className="text-xs text-blue-600 font-medium">
              1 Post ID = 1 โพสต์
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            ช่วง {formatThaiDate(filters.startDate)} – {formatThaiDate(filters.endDate)}
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <p className="text-xs font-medium text-slate-500">จำนวนโพสต์วันนี้</p>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="font-display text-3xl font-bold text-slate-900 tabular-nums">
              {formatNumber(kpiMetrics.todayPosts)}
            </span>
            <span className="text-xs text-emerald-700 font-medium">
              วันที่ {formatThaiDate(todayDate())}
            </span>
          </div>
          <p className="mt-2 text-xs text-slate-500">
            รวมทุกประเภทโพสต์ (นับตามเพจและประเภทที่เลือก)
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <p className="text-xs font-medium text-slate-500">จำนวนโพสต์ในสัปดาห์นี้</p>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="font-display text-3xl font-bold text-slate-900 tabular-nums">
              {formatNumber(kpiMetrics.weekPosts)}
            </span>
            <span className="text-xs text-slate-500">7 วันล่าสุด</span>
          </div>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            เฉลี่ย {(kpiMetrics.weekPosts / 7).toFixed(1)} โพสต์/วัน ในรอบสัปดาห์
          </p>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <p className="text-xs font-medium text-slate-500">ค่าเฉลี่ยโพสต์ต่อวัน</p>
          <div className="mt-2 flex items-baseline justify-between gap-2">
            <span className="font-display text-3xl font-bold text-slate-900 tabular-nums">
              {kpiMetrics.avgPerDay.toFixed(2)}
            </span>
            <span className="text-xs text-amber-700 font-medium">โพสต์ / วัน</span>
          </div>
          <p className="mt-2 text-xs text-slate-500 tabular-nums">
            คำนวณจากระยะเวลาทั้งหมด {formatNumber(kpiMetrics.spanDays)} วัน
          </p>
        </div>
      </section>

      {/* Post Type Analytics Section */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <Layers className="h-4.5 w-4.5 text-blue-600" />
              <h2 className="font-display text-base font-semibold text-slate-900">
                สถิติแยกตามประเภทโพสต์ (Post Type Analytics)
              </h2>
            </div>
            <p className="mt-0.5 text-xs text-slate-500">
              นับรวมข้อความ รูปภาพเดี่ยว/หลายรูป วิดีโอ Reels ลิงก์ แชร์ และไม่ระบุประเภท (คลิกเพื่อกรองเฉพาะประเภท)
            </p>
          </div>

          <button
            type="button"
            onClick={() => onOpenPostsWithFilter(filters.postType)}
            className="text-xs font-medium text-blue-600 hover:text-blue-700 whitespace-nowrap self-start sm:self-auto"
          >
            ดูรายการโพสต์ทั้งหมด →
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 lg:grid-cols-12 gap-6 items-center">
          {/* Post Type Horizontal Comparison Chart */}
          <div className="lg:col-span-7 h-64">
            {postTypeStats.every((item) => item.count === 0) ? (
              <div className="h-full flex items-center justify-center text-sm text-slate-500">
                ไม่พบข้อมูลโพสต์ตามตัวกรองที่เลือก
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={postTypeStats}
                  layout="vertical"
                  margin={{ top: 4, right: 20, left: 8, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" horizontal={false} />
                  <XAxis
                    type="number"
                    allowDecimals={false}
                    tick={{ fontSize: 12, fill: '#64748B' }}
                    axisLine={{ stroke: '#E2E8F0' }}
                    tickLine={false}
                  />
                  <YAxis
                    type="category"
                    dataKey="label"
                    width={118}
                    tick={{ fontSize: 12, fill: '#334155' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    formatter={(value) => [`${value ?? 0} โพสต์`, 'จำนวน']}
                    contentStyle={{
                      borderRadius: 8,
                      border: '1px solid #E2E8F0',
                      fontSize: 12,
                    }}
                  />
                  <Bar
                    dataKey="count"
                    radius={[0, 6, 6, 0]}
                    barSize={18}
                    onClick={(entry) => {
                      const clicked = entry?.type as PostType | undefined;
                      if (clicked) {
                        onChangeFilters({
                          ...filters,
                          postType: filters.postType === clicked ? 'all' : clicked,
                        });
                      }
                    }}
                    className="cursor-pointer"
                  >
                    {postTypeStats.map((entry) => (
                      <Cell
                        key={entry.type}
                        fill={entry.color}
                        fillOpacity={
                          filters.postType === 'all' || filters.postType === entry.type
                            ? 1
                            : 0.3
                        }
                      />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>

          {/* Clickable Type Breakdown Table (zero pill clutter) */}
          <div className="lg:col-span-5 divide-y divide-slate-100">
            {postTypeStats.map((item) => {
              const isSelected = filters.postType === item.type;
              return (
                <button
                  key={item.type}
                  type="button"
                  onClick={() =>
                    onChangeFilters({
                      ...filters,
                      postType: isSelected ? 'all' : item.type,
                    })
                  }
                  className={`w-full flex items-center justify-between py-2.5 px-2.5 rounded-lg text-left transition-colors ${
                    isSelected ? 'bg-blue-50' : 'hover:bg-slate-50'
                  }`}
                >
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span
                      className="h-2.5 w-2.5 rounded-xs shrink-0"
                      style={{ backgroundColor: item.color }}
                    />
                    <span className="text-sm font-medium text-slate-800 truncate">
                      {item.label}
                    </span>
                    <span className="text-xs text-slate-400 truncate">
                      · {item.thaiLabel}
                    </span>
                  </div>
                  <div className="flex items-center gap-3 shrink-0 tabular-nums">
                    <span className="text-sm font-semibold text-slate-900">
                      {item.count}
                    </span>
                    <span className="text-xs text-slate-500 w-12 text-right">
                      {item.percentage}%
                    </span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </section>

      {/* Main Charts Row 1: Period Bar Chart + Monthly Trend Line Chart */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Bar Chart by Selected Granularity */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2">
                <CalendarRange className="h-4 w-4 text-blue-600" />
                <h2 className="font-display text-base font-semibold text-slate-900">
                  จำนวนโพสต์ ({GRANULARITY_OPTIONS.find((g) => g.value === filters.granularity)?.label})
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                ปรับเปลี่ยนตามตัวกรองรายวัน รายสัปดาห์ รายเดือน และรายปี
              </p>
            </div>
          </div>

          <div className="mt-4 h-72">
            {periodBarData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-sm text-slate-500">
                ไม่มีข้อมูลในช่วงเวลาที่เลือก
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <BarChart
                  data={periodBarData}
                  margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                  <XAxis
                    dataKey="label"
                    tick={{ fontSize: 11, fill: '#64748B' }}
                    axisLine={{ stroke: '#E2E8F0' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 12, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    formatter={(val) => [`${val ?? 0} โพสต์`, 'จำนวนโพสต์']}
                    contentStyle={{
                      borderRadius: 8,
                      border: '1px solid #E2E8F0',
                      fontSize: 12,
                    }}
                  />
                  <Bar
                    dataKey="count"
                    fill="#2563EB"
                    radius={[6, 6, 0, 0]}
                    maxBarSize={40}
                  />
                </BarChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>

        {/* Line Chart: Monthly Trend */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <div className="flex items-center justify-between gap-2 pb-4 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2">
                <TrendingUp className="h-4 w-4 text-blue-600" />
                <h2 className="font-display text-base font-semibold text-slate-900">
                  แนวโน้มจำนวนโพสต์รายเดือน
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                แสดงทิศทางปริมาณการเผยแพร่ข้อมูลรายเดือนในช่วงวันที่เลือก
              </p>
            </div>
          </div>

          <div className="mt-4 h-72">
            {monthlyTrendData.length === 0 ? (
              <div className="h-full flex items-center justify-center text-sm text-slate-500">
                ไม่มีข้อมูลสำหรับแสดงแนวโน้ม
              </div>
            ) : (
              <ResponsiveContainer width="100%" height="100%">
                <LineChart
                  data={monthlyTrendData}
                  margin={{ top: 8, right: 16, left: -12, bottom: 4 }}
                >
                  <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                  <XAxis
                    dataKey="month"
                    tick={{ fontSize: 12, fill: '#64748B' }}
                    axisLine={{ stroke: '#E2E8F0' }}
                    tickLine={false}
                  />
                  <YAxis
                    allowDecimals={false}
                    tick={{ fontSize: 12, fill: '#64748B' }}
                    axisLine={false}
                    tickLine={false}
                  />
                  <Tooltip
                    formatter={(val) => [`${val ?? 0} โพสต์`, 'จำนวนโพสต์']}
                    contentStyle={{
                      borderRadius: 8,
                      border: '1px solid #E2E8F0',
                      fontSize: 12,
                    }}
                  />
                  <Line
                    type="monotone"
                    dataKey="posts"
                    stroke="#2563EB"
                    strokeWidth={2.5}
                    dot={{ r: 4, fill: '#2563EB', strokeWidth: 2, stroke: '#FFFFFF' }}
                    activeDot={{ r: 6 }}
                  />
                </LineChart>
              </ResponsiveContainer>
            )}
          </div>
        </div>
      </section>

      {/* Main Charts Row 2: Category Pie Chart + Peak Posting Hours */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Pie Chart: Content Category Proportion */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <div className="pb-4 border-b border-slate-100">
            <h2 className="font-display text-base font-semibold text-slate-900">
              สัดส่วนประเภทเนื้อหาและหมวดหมู่
            </h2>
            <p className="mt-0.5 text-xs text-slate-500">
              แสดงสัดส่วนหมวดหมู่จาก daily_stats ที่มีอยู่จริงใน Firestore
            </p>
          </div>

          {categoryPieData.length === 0 ? (
            <div className="h-72 flex items-center justify-center text-sm text-slate-500">
              ไม่มีข้อมูลหมวดหมู่
            </div>
          ) : (
            <div className="mt-4 grid grid-cols-1 sm:grid-cols-12 gap-4 items-center">
              <div className="sm:col-span-6 h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <PieChart>
                    <Pie
                      data={categoryPieData}
                      dataKey="value"
                      nameKey="name"
                      cx="50%"
                      cy="50%"
                      innerRadius={52}
                      outerRadius={86}
                      paddingAngle={2}
                    >
                      {categoryPieData.map((entry) => (
                        <Cell key={entry.name} fill={entry.color} />
                      ))}
                    </Pie>
                    <Tooltip
                      formatter={(value, name) => [
                        `${value ?? 0} โพสต์`,
                        String(name ?? ''),
                      ]}
                      contentStyle={{
                        borderRadius: 8,
                        border: '1px solid #E2E8F0',
                        fontSize: 12,
                      }}
                    />
                  </PieChart>
                </ResponsiveContainer>
              </div>

              <div className="sm:col-span-6 space-y-2 max-h-64 overflow-y-auto pr-1">
                {categoryPieData.map((item) => (
                  <div
                    key={item.name}
                    className="flex items-center justify-between gap-2 text-xs py-1"
                  >
                    <div className="flex items-center gap-2 min-w-0">
                      <span
                        className="h-2.5 w-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: item.color }}
                      />
                      <span className="text-slate-700 truncate">{item.name}</span>
                    </div>
                    <span className="font-mono tabular-nums text-slate-900 font-medium shrink-0">
                      {item.value} ({item.percent}%)
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Peak Posting Hours Chart */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pb-4 border-b border-slate-100">
            <div>
              <div className="flex items-center gap-2">
                <Clock className="h-4 w-4 text-blue-600" />
                <h2 className="font-display text-base font-semibold text-slate-900">
                  ช่วงเวลาที่มีการโพสต์มากที่สุด
                </h2>
              </div>
              <p className="mt-0.5 text-xs text-slate-500">
                ความถี่ของการเผยแพร่โพสต์แบ่งตามช่วงเวลาในรอบวัน (24 ชั่วโมง)
              </p>
            </div>
            <div className="text-right shrink-0">
              <span className="text-xs text-slate-500">ช่วงเวลาสูงสุด: </span>
              <span className="text-xs font-semibold text-blue-700 tabular-nums">
                ไม่มีข้อมูลเวลาจาก daily_stats
              </span>
            </div>
          </div>

          <div className="mt-4 h-64">
            {peakTimeStats.slots.length === 0 ? (
              <div className="h-64 flex items-center justify-center text-sm text-slate-500">
                ยังไม่มีข้อมูลสรุปตามช่วงเวลาใน Firestore
              </div>
            ) : <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={peakTimeStats.slots}
                margin={{ top: 8, right: 12, left: -12, bottom: 4 }}
              >
                <CartesianGrid strokeDasharray="3 3" stroke="#F1F5F9" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: '#64748B' }}
                  axisLine={{ stroke: '#E2E8F0' }}
                  tickLine={false}
                />
                <YAxis
                  allowDecimals={false}
                  tick={{ fontSize: 12, fill: '#64748B' }}
                  axisLine={false}
                  tickLine={false}
                />
                <Tooltip
                  formatter={(val) => [`${val ?? 0} โพสต์`, 'จำนวนโพสต์']}
                  contentStyle={{
                    borderRadius: 8,
                    border: '1px solid #E2E8F0',
                    fontSize: 12,
                  }}
                />
                <Bar dataKey="count" radius={[6, 6, 0, 0]} maxBarSize={42}>
                  {peakTimeStats.slots.map((slot) => (
                    <Cell
                      key={slot.key}
                      fill={
                        slot.label === peakTimeStats.peakLabel && slot.count > 0
                          ? '#2563EB'
                          : '#93C5FD'
                      }
                    />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>}
          </div>
        </div>
      </section>
    </div>
  );
}
