import { useMemo } from 'react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  FileText,
  Hash,
  Info,
  Layers,
  Tags,
} from 'lucide-react';
import type { TopicsApiViewModel } from '../services/topicsApiMapper';
import { formatNumber, formatThaiDate } from '../services/postAnalyzer';

interface TopicsViewProps {
  data: TopicsApiViewModel | null;
  isLoading: boolean;
  error: string | null;
  onRetry: () => void;
  onPageChange: (page: number) => void;
}

const THAI_MONTHS = [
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

function formatMonthLabel(month: string): string {
  const [year, monthIndex] = month.split('-').map(Number);
  if (!year || !monthIndex || monthIndex < 1 || monthIndex > 12) return month;
  return `${THAI_MONTHS[monthIndex - 1]} ${(year + 543).toString().slice(-2)}`;
}

function formatDayLabel(date: string): string {
  const [, month, day] = date.split('-').map(Number);
  if (!month || !day || month < 1 || month > 12) return date;
  return `${day} ${THAI_MONTHS[month - 1]}`;
}

export default function TopicsView({
  data,
  isLoading,
  error,
  onRetry,
  onPageChange,
}: TopicsViewProps) {
  const distribution = useMemo(() => {
    if (!data) return [];
    return [...data.categorySummary]
      .filter((category) => category.count > 0)
      .sort((a, b) => b.count - a.count || a.categoryName.localeCompare(b.categoryName));
  }, [data]);

  const topCategories = useMemo(() => distribution.slice(0, 5), [distribution]);

  const dailyTrend = useMemo(() => {
    if (!data) return [];
    return data.dailyTrend.map((bucket) => ({
      ...bucket,
      label: formatDayLabel(bucket.date),
    }));
  }, [data]);

  const monthlyTrend = useMemo(() => {
    if (!data) return [];
    return data.contentMonthlyTrend.map((bucket) => ({
      ...bucket,
      label: formatMonthLabel(bucket.month),
    }));
  }, [data]);

  const keywords = data?.keywordsSummary ?? [];
  const keywordMax = keywords.reduce((max, item) => Math.max(max, item.postCount), 0);
  const categoryKeywords = useMemo(
    () =>
      (data?.categorySummary ?? []).filter((category) => category.topKeywords.length > 0),
    [data]
  );

  const isEmpty = data !== null && data.totalPosts === 0;
  const viewState = isLoading
    ? 'loading'
    : error
      ? 'error'
      : !data
        ? 'idle'
        : isEmpty
          ? 'empty'
          : 'success';

  return (
    <div className="space-y-6" data-topics-view-state={viewState}>
      <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
        <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-xl font-semibold text-slate-900">
              Content Intelligence
            </h2>
            <p className="text-sm text-slate-600 mt-1">
              วิเคราะห์เนื้อหาและรูปแบบการสื่อสารขององค์การบริหารส่วนตำบลท่าตูม
            </p>
          </div>
          <div className="text-xs text-slate-500 sm:text-right">
            <p className="inline-flex items-center gap-1.5 rounded-full border border-slate-200 bg-slate-50 px-2.5 py-1 font-medium text-slate-600">
              <BarChart3 className="h-3.5 w-3.5" />
              PostgreSQL Backend API
            </p>
            {data && (
              <p className="mt-2 tabular-nums">
                หน้า {data.filters.page} จาก {Math.max(data.contentPosts.pagination.totalPages, 1)} ·{' '}
                {formatNumber(data.filters.limit)} โพสต์/หน้า
              </p>
            )}
          </div>
        </div>
      </section>

      {viewState === 'loading' && (
        <div
          role="status"
          className="rounded-xl border border-blue-200 bg-blue-50 px-5 py-6 text-center text-sm text-blue-800"
        >
          กำลังโหลดข้อมูล Content Intelligence จาก PostgreSQL Backend API...
        </div>
      )}

      {viewState === 'error' && (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"
        >
          <p>โหลดข้อมูล Content Intelligence จาก Backend API ไม่สำเร็จ: {error}</p>
          <button
            type="button"
            onClick={onRetry}
            className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100"
          >
            ลองโหลดอีกครั้ง
          </button>
        </div>
      )}

      {viewState === 'idle' && (
        <div
          role="status"
          className="rounded-xl border border-slate-200 bg-white px-5 py-10 text-center text-sm text-slate-600"
        >
          ยังไม่ได้โหลดข้อมูล Content Intelligence จาก PostgreSQL Backend API
        </div>
      )}

      {viewState === 'empty' && (
        <div
          role="status"
          className="rounded-xl border border-slate-200 bg-white px-5 py-10 text-center text-sm text-slate-600"
        >
          ยังไม่มีข้อมูลโพสต์สำหรับวิเคราะห์เนื้อหาจาก PostgreSQL Backend API
        </div>
      )}

      {viewState === 'success' && data && (
        <>
          {/* A. Content Overview KPI */}
          <section
            aria-label="Content Overview"
            className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4"
          >
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-500">จำนวนโพสต์ทั้งหมด</p>
                <FileText className="h-4 w-4 text-slate-400" />
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-slate-900 tabular-nums">
                {formatNumber(data.overview.totalPosts)}
              </p>
              <p className="mt-2 text-xs text-slate-500">จาก posts ใน PostgreSQL</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-500">โพสต์ที่วิเคราะห์แล้ว</p>
                <CheckCircle2 className="h-4 w-4 text-emerald-500" />
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-emerald-700 tabular-nums">
                {formatNumber(data.overview.analyzedPosts)}
              </p>
              <p className="mt-2 text-xs text-slate-500">analysis_status = completed</p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-500">โพสต์ที่รอวิเคราะห์</p>
                <Clock className="h-4 w-4 text-amber-500" />
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-amber-700 tabular-nums">
                {formatNumber(data.overview.pendingPosts)}
              </p>
              <p className="mt-2 text-xs text-slate-500">
                {data.overview.failedPosts > 0
                  ? `ไม่สำเร็จ ${formatNumber(data.overview.failedPosts)} โพสต์`
                  : 'ยังไม่มีผลวิเคราะห์ใน post_analysis'}
              </p>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
              <div className="flex items-center justify-between gap-2">
                <p className="text-xs font-medium text-slate-500">จำนวนหมวดหมู่ที่พบ</p>
                <Layers className="h-4 w-4 text-blue-500" />
              </div>
              <p className="mt-2 font-display text-3xl font-bold text-blue-700 tabular-nums">
                {formatNumber(data.overview.categoriesFound)}
              </p>
              <p className="mt-2 text-xs text-slate-500">หมวดหมู่ที่มีโพสต์ในขอบเขตนี้</p>
            </div>
          </section>

          {/* B. Topic Distribution */}
          <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
              <div className="pb-4 border-b border-slate-100">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Topic Distribution
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  จำนวนโพสต์แยกตามหมวดหมู่ เรียงจากมากไปน้อย
                </p>
              </div>
              {distribution.length === 0 ? (
                <p className="mt-6 text-center text-sm text-slate-500">
                  ยังไม่มีข้อมูลหมวดหมู่สำหรับแสดงการกระจายตัว
                </p>
              ) : (
                <>
                  <div className="mt-4 h-80">
                    <ResponsiveContainer width="100%" height="100%">
                      <BarChart
                        data={distribution}
                        layout="vertical"
                        margin={{ top: 4, right: 20, left: 10, bottom: 4 }}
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
                          dataKey="categoryName"
                          width={175}
                          tick={{ fontSize: 11, fill: '#334155' }}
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
                        <Bar dataKey="count" radius={[0, 6, 6, 0]} barSize={18}>
                          {distribution.map((entry) => (
                            <Cell key={entry.categoryId ?? entry.categoryName} fill={entry.color} />
                          ))}
                        </Bar>
                      </BarChart>
                    </ResponsiveContainer>
                  </div>
                  <ul className="mt-4 divide-y divide-slate-100 text-sm">
                    {distribution.map((category) => (
                      <li
                        key={category.categoryId ?? category.categoryName}
                        className="flex items-center justify-between gap-3 py-2"
                      >
                        <span className="flex items-center gap-2 text-slate-700 min-w-0">
                          <span
                            className="h-2.5 w-2.5 rounded-xs shrink-0"
                            style={{ backgroundColor: category.color }}
                          />
                          <span className="truncate">{category.categoryName}</span>
                        </span>
                        <span className="text-xs text-slate-600 tabular-nums whitespace-nowrap">
                          {formatNumber(category.count)} โพสต์ · {category.percentage}%
                        </span>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </div>

            {/* C. Top Topics: Categories vs AI-Derived Topics */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
              <div className="pb-4 border-b border-slate-100">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Top Topics
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  แยก Top Categories ที่กำหนดจาก Category Taxonomy ออกจาก AI-Derived Topics อย่างชัดเจน
                </p>
              </div>

              <div className="mt-4 grid grid-cols-1 md:grid-cols-2 gap-4">
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-4">
                  <h4 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                    <Tags className="h-4 w-4 text-blue-600" />
                    Top Categories
                  </h4>
                  <p className="mt-1 text-xs text-slate-500">
                    หมวดหมู่โพสต์จาก categories (ไม่ใช่หัวข้อจาก AI)
                  </p>
                  {topCategories.length === 0 ? (
                    <p className="mt-4 text-xs text-slate-500">ยังไม่มีหมวดหมู่ที่มีโพสต์</p>
                  ) : (
                    <ol className="mt-3 space-y-2">
                      {topCategories.map((category, index) => (
                        <li
                          key={category.categoryId ?? category.categoryName}
                          className="flex items-start justify-between gap-2 text-sm"
                        >
                          <span className="flex items-start gap-2 min-w-0">
                            <span className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-white border border-slate-200 text-[11px] font-semibold text-slate-600 tabular-nums">
                              {index + 1}
                            </span>
                            <span className="truncate text-slate-700">{category.categoryName}</span>
                          </span>
                          <span className="text-xs text-slate-600 tabular-nums whitespace-nowrap">
                            {formatNumber(category.count)} โพสต์ · {category.percentage}%
                          </span>
                        </li>
                      ))}
                    </ol>
                  )}
                </div>

                <div className="rounded-xl border border-dashed border-slate-300 bg-white p-4">
                  <h4 className="flex items-center gap-1.5 text-sm font-semibold text-slate-900">
                    <Info className="h-4 w-4 text-slate-500" />
                    AI-Derived Topics
                  </h4>
                  <p className="mt-1 text-xs text-slate-500">
                    หัวข้อที่สกัดโดย AI จาก post_analysis (ไม่ใช่ Category)
                  </p>
                  <p className="mt-4 text-sm text-slate-600">
                    ยังไม่มีข้อมูลหัวข้อจาก AI
                  </p>
                  <p className="mt-1 text-xs text-slate-500">
                    ยังไม่มีฟิลด์หัวข้อที่สกัดโดย AI ใน post_analysis จึงไม่นำ Category หรือ Keyword
                    มาแสดงแทนหัวข้อจาก AI
                  </p>
                </div>
              </div>
            </div>
          </section>

          {/* D. Keyword Insights */}
          <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
            <div className="pb-4 border-b border-slate-100">
              <h3 className="font-display text-base font-semibold text-slate-900">
                Keyword Insights
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                คำสำคัญและความถี่จาก post_analysis.keywords ของโพสต์ที่วิเคราะห์แล้ว
              </p>
            </div>

            {keywords.length === 0 ? (
              <div
                role="status"
                className="mt-5 rounded-xl border border-slate-200 bg-slate-50 px-5 py-10 text-center"
              >
                <Hash className="mx-auto h-6 w-6 text-slate-400" />
                <p className="mt-2 text-sm font-medium text-slate-700">
                  ยังไม่มีข้อมูลวิเคราะห์เนื้อหา
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  ยังไม่มีคำสำคัญจาก post_analysis.keywords ในขอบเขตข้อมูลนี้
                </p>
              </div>
            ) : (
              <div className="mt-4 grid grid-cols-1 lg:grid-cols-2 gap-6">
                <div>
                  <p className="text-xs font-medium text-slate-500 mb-2">
                    คำสำคัญที่พบบ่อย (ความถี่ = จำนวนโพสต์)
                  </p>
                  <ul className="space-y-2.5">
                    {keywords.map((keyword) => (
                      <li key={keyword.keyword}>
                        <div className="flex items-center justify-between gap-2 text-sm">
                          <span className="text-slate-700 truncate">{keyword.keyword}</span>
                          <span className="text-xs font-semibold text-slate-600 tabular-nums shrink-0">
                            {formatNumber(keyword.postCount)} โพสต์
                          </span>
                        </div>
                        <div className="mt-1 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                          <div
                            className="h-full rounded-full bg-blue-500"
                            style={{
                              width: `${keywordMax > 0 ? Math.max((keyword.postCount / keywordMax) * 100, 4) : 0}%`,
                            }}
                          />
                        </div>
                      </li>
                    ))}
                  </ul>
                </div>
                {categoryKeywords.length > 0 && (
                  <div>
                    <p className="text-xs font-medium text-slate-500 mb-2">
                      คำสำคัญรายหมวดหมู่
                    </p>
                    <ul className="space-y-3">
                      {categoryKeywords.map((category) => (
                        <li
                          key={category.categoryId ?? category.categoryName}
                          className="rounded-lg border border-slate-200 bg-slate-50/70 px-3 py-2"
                        >
                          <p className="text-xs font-medium text-slate-700">
                            {category.categoryName}
                          </p>
                          <div className="mt-1.5 flex flex-wrap gap-1.5">
                            {category.topKeywords.map((keyword) => (
                              <span
                                key={`${category.categoryName}-${keyword}`}
                                className="rounded-full bg-white border border-slate-200 px-2 py-0.5 text-[11px] text-slate-600"
                              >
                                {keyword}
                              </span>
                            ))}
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            )}
          </section>

          {/* E. Content Trend (daily & monthly from PostgreSQL) */}
          <section className="grid grid-cols-1 xl:grid-cols-2 gap-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
              <div className="pb-4 border-b border-slate-100">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Content Trend — รายวัน
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  จำนวนโพสต์ทั้งหมดและโพสต์ที่วิเคราะห์แล้วแยกตามวัน (Asia/Bangkok)
                </p>
              </div>
              {dailyTrend.length === 0 ? (
                <p className="mt-6 text-center text-sm text-slate-500">
                  ยังไม่มีข้อมูลแนวโน้มรายวัน
                </p>
              ) : (
                <div className="mt-4 h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={dailyTrend} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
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
                        contentStyle={{
                          borderRadius: 8,
                          border: '1px solid #E2E8F0',
                          fontSize: 12,
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line
                        type="monotone"
                        dataKey="totalPosts"
                        name="โพสต์ทั้งหมด"
                        stroke="#2563EB"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="analyzedPosts"
                        name="วิเคราะห์แล้ว"
                        stroke="#059669"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
              <div className="pb-4 border-b border-slate-100">
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Content Trend — รายเดือน
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  จำนวนโพสต์ทั้งหมดและโพสต์ที่วิเคราะห์แล้วแยกตามเดือน (Asia/Bangkok)
                </p>
              </div>
              {monthlyTrend.length === 0 ? (
                <p className="mt-6 text-center text-sm text-slate-500">
                  ยังไม่มีข้อมูลแนวโน้มรายเดือน
                </p>
              ) : (
                <div className="mt-4 h-72">
                  <ResponsiveContainer width="100%" height="100%">
                    <LineChart data={monthlyTrend} margin={{ top: 8, right: 16, left: -12, bottom: 4 }}>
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
                        contentStyle={{
                          borderRadius: 8,
                          border: '1px solid #E2E8F0',
                          fontSize: 12,
                        }}
                      />
                      <Legend wrapperStyle={{ fontSize: 11 }} />
                      <Line
                        type="monotone"
                        dataKey="totalPosts"
                        name="โพสต์ทั้งหมด"
                        stroke="#2563EB"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                      />
                      <Line
                        type="monotone"
                        dataKey="analyzedPosts"
                        name="วิเคราะห์แล้ว"
                        stroke="#059669"
                        strokeWidth={2}
                        dot={{ r: 3 }}
                      />
                    </LineChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>
          </section>

          {/* F. Content Analysis Table (paginated) */}
          <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="font-display text-base font-semibold text-slate-900">
                  Content Analysis Table
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  รายการโพสต์แบบแบ่งหน้า พร้อมสถานะการวิเคราะห์จาก post_analysis
                </p>
              </div>
              <p className="text-xs text-slate-500 tabular-nums">
                ทั้งหมด {formatNumber(data.contentPosts.pagination.totalItems)} โพสต์
              </p>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                    <th className="py-3 pl-5 pr-3 whitespace-nowrap">วันที่เผยแพร่</th>
                    <th className="py-3 px-3">ข้อความโพสต์</th>
                    <th className="py-3 px-3 whitespace-nowrap">หมวดหมู่</th>
                    <th className="py-3 px-3 whitespace-nowrap">สถานะการวิเคราะห์</th>
                    <th className="py-3 pl-3 pr-5 text-right whitespace-nowrap">รายละเอียด</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 text-sm">
                  {data.contentPosts.items.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-5 py-10 text-center text-sm text-slate-500">
                        ไม่พบโพสต์ในหน้านี้
                      </td>
                    </tr>
                  ) : (
                    data.contentPosts.items.map((post) => {
                      const excerpt =
                        post.messageExcerpt.length > 0
                          ? `${post.messageExcerpt}${post.messageLength > post.messageExcerpt.length ? '…' : ''}`
                          : '—';
                      return (
                        <tr key={post.id} className="hover:bg-slate-50/70 align-top">
                          <td className="py-3 pl-5 pr-3 text-xs text-slate-600 whitespace-nowrap tabular-nums">
                            {formatThaiDate(post.createdTime)}
                          </td>
                          <td className="py-3 px-3 min-w-[240px] max-w-xl">
                            <p className="text-sm text-slate-700 line-clamp-2" title={excerpt}>
                              {excerpt}
                            </p>
                            <p className="mt-0.5 text-[11px] text-slate-400 tabular-nums">
                              Post ID: {post.postId}
                            </p>
                          </td>
                          <td className="py-3 px-3 text-xs text-slate-600 whitespace-nowrap">
                            {post.categoryName ?? 'ยังไม่จัดหมวด'}
                          </td>
                          <td className="py-3 px-3 whitespace-nowrap">
                            <span
                              title={`analysis_status: ${post.analysisStatus}`}
                              className={`inline-flex items-center rounded-full px-2 py-0.5 text-[11px] font-medium ${
                                post.analyzed
                                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                  : 'bg-amber-50 text-amber-700 border border-amber-200'
                              }`}
                            >
                              {post.analyzed ? 'Analyzed' : 'Pending Analysis'}
                            </span>
                          </td>
                          <td className="py-3 pl-3 pr-5 text-right whitespace-nowrap">
                            {post.permalinkUrl ? (
                              <a
                                href={post.permalinkUrl}
                                target="_blank"
                                rel="noopener noreferrer"
                                className="inline-flex items-center gap-1 text-xs font-medium text-blue-700 hover:underline"
                              >
                                ดูรายละเอียดโพสต์
                                <ExternalLink className="h-3.5 w-3.5" />
                              </a>
                            ) : (
                              <button
                                type="button"
                                disabled
                                className="inline-flex items-center gap-1 text-xs font-medium text-slate-400 cursor-not-allowed"
                              >
                                ดูรายละเอียดโพสต์
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>

            <div className="px-5 py-3 border-t border-slate-200 flex flex-col sm:flex-row items-center justify-between gap-2">
              <p className="text-xs text-slate-500 tabular-nums">
                หน้า {data.contentPosts.pagination.page} /{' '}
                {Math.max(data.contentPosts.pagination.totalPages, 1)} · แสดง{' '}
                {formatNumber(data.contentPosts.items.length)} จาก{' '}
                {formatNumber(data.contentPosts.pagination.totalItems)} โพสต์
              </p>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => onPageChange(data.contentPosts.pagination.page - 1)}
                  disabled={!data.contentPosts.pagination.hasPreviousPage || isLoading}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="h-3.5 w-3.5" />
                  ก่อนหน้า
                </button>
                <button
                  type="button"
                  onClick={() => onPageChange(data.contentPosts.pagination.page + 1)}
                  disabled={!data.contentPosts.pagination.hasNextPage || isLoading}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed"
                >
                  ถัดไป
                  <ChevronRight className="h-3.5 w-3.5" />
                </button>
              </div>
            </div>
          </section>
        </>
      )}
    </div>
  );
}
