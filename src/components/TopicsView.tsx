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
import { Tags } from 'lucide-react';
import { Category, FacebookPage, Post } from '../types/analytics';
import { deduplicatePostsByPostId, formatNumber } from '../services/postAnalyzer';

interface TopicsViewProps {
  posts: Post[];
  pages: FacebookPage[];
  categories: Category[];
  isAnalysisLoading: boolean;
  analysisError: string | null;
  onRetryAnalyses: () => void;
  isPostsLoading: boolean;
  postsError: string | null;
  onRetryPosts: () => void;
}

export default function TopicsView({
  posts,
  pages,
  categories,
  isAnalysisLoading,
  analysisError,
  onRetryAnalyses,
  isPostsLoading,
  postsError,
  onRetryPosts,
}: TopicsViewProps) {

  const { uniquePosts } = useMemo(() => deduplicatePostsByPostId(posts), [posts]);

  const scopedPosts = uniquePosts.filter((post) => post.analyzed);

  // Category breakdown across all 10 categories
  const categoryStats = useMemo(() => {
    const total = scopedPosts.length;

    return categories
      .map((cat) => {
        const catPosts = scopedPosts.filter((p) => p.category === cat.categoryName);
        const count = catPosts.length;
        const pct = total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0;
        const postsWithLikes = catPosts.filter((post) => typeof post.likeCount === 'number');
        const avgLikes = postsWithLikes.length > 0
          ? Math.round(postsWithLikes.reduce((sum, post) => sum + (post.likeCount ?? 0), 0) / postsWithLikes.length)
          : null;

        // Top keywords inside this category
        const kwFreq = new Map<string, number>();
        for (const p of catPosts) {
          for (const kw of p.keywords) {
            kwFreq.set(kw, (kwFreq.get(kw) ?? 0) + 1);
          }
        }
        const topKeywords = Array.from(kwFreq.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 3)
          .map(([k]) => k);

        return {
          ...cat,
          count,
          percentage: pct,
          avgLikes,
          topKeywords,
        };
      })
      .sort((a, b) => b.count - a.count);
  }, [scopedPosts, categories]);

  const topCategory = categoryStats[0];

  // Top 5 categories monthly trend
  const top5CategoryTrend = useMemo(() => {
    const top5 = categoryStats.slice(0, 5);
    const monthsSet = new Set<string>();
    for (const p of scopedPosts) {
      monthsSet.add(p.createdTime.slice(0, 7));
    }
    const sortedMonths = Array.from(monthsSet).sort();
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

    const rows = sortedMonths.map((ym) => {
      const d = new Date(`${ym}-01T00:00:00`);
      const label = `${thaiMonths[d.getMonth()]} ${(d.getFullYear() + 543)
        .toString()
        .slice(-2)}`;
      const row: Record<string, string | number> = { month: label };
      for (const cat of top5) {
        row[cat.categoryName] = scopedPosts.filter(
          (p) => p.createdTime.slice(0, 7) === ym && p.category === cat.categoryName
        ).length;
      }
      return row;
    });

    return { top5, rows };
  }, [scopedPosts, categoryStats]);

  // Thai narrative summary derived directly from data
  const narrativeThaiSummary = useMemo(() => {
    if (scopedPosts.length === 0) {
      return 'ยังไม่มีข้อมูลโพสต์ จึงไม่สามารถสรุปแนวโน้มหัวข้อได้';
    }
    const pageLabel = pages.length === 1 ? pages[0].pageName : 'ทุกเพจ';

    const top3 = categoryStats
      .filter((c) => c.count > 0)
      .slice(0, 3)
      .map((c) => `${c.categoryName} (${c.count} โพสต์ · ${c.percentage}%)`)
      .join(', ');

    const hasCompleteEngagement = scopedPosts.every(
      (post) => typeof post.likeCount === 'number' && typeof post.shareCount === 'number' && typeof post.commentCount === 'number'
    );
    const totalEngagement = hasCompleteEngagement
      ? scopedPosts.reduce((sum, post) => sum + post.likeCount! + post.shareCount! + post.commentCount!, 0)
      : null;

    return `จากการวิเคราะห์โพสต์จำนวน ${formatNumber(
      scopedPosts.length
    )} โพสต์ของ ${pageLabel} ที่มีผลวิเคราะห์จริง พบหมวดหมู่ที่มีจำนวนสูงสุด ได้แก่ ${top3 || '-'} ยอด Engagement รวม${totalEngagement === null ? ' ยังสรุปไม่ได้เนื่องจากข้อมูลจาก Meta ไม่ครบทุกโพสต์' : ` ${formatNumber(totalEngagement)} ครั้ง`}`;
  }, [scopedPosts, pages, categoryStats]);

  if (isPostsLoading) {
    return <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-5 py-6 text-center text-sm text-blue-800">กำลังโหลด Posts จริงจาก Firestore...</div>;
  }
  if (postsError) {
    return <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"><p>โหลด Posts จาก Firestore ไม่สำเร็จ: {postsError}</p><button type="button" onClick={onRetryPosts} className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100">ลองโหลด Posts อีกครั้ง</button></div>;
  }
  if (isAnalysisLoading) {
    return <div role="status" className="rounded-xl border border-blue-200 bg-blue-50 px-5 py-6 text-center text-sm text-blue-800">กำลังโหลดผลวิเคราะห์จาก Firestore...</div>;
  }
  if (analysisError) {
    return <div role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-5 py-6 text-center text-sm text-amber-900"><p>โหลด post_analysis ไม่สำเร็จ: {analysisError}</p><button type="button" onClick={onRetryAnalyses} className="mt-3 rounded-lg border border-amber-300 bg-white px-3 py-2 text-xs font-medium hover:bg-amber-100">ลองโหลดผลวิเคราะห์อีกครั้ง</button></div>;
  }
  if (scopedPosts.length === 0) {
    return <div role="status" className="rounded-xl border border-slate-200 bg-white px-5 py-10 text-center text-sm text-slate-600">ยังไม่มีโพสต์ที่มีผลวิเคราะห์จริงจาก Firestore ในหน้าที่โหลด</div>;
  }

  return (
    <div className="space-y-6">
      {/* Header Filter + Top Topic Spotlight + Thai Narrative Summary */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-5">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pb-4 border-b border-slate-100">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              สรุปภาพรวมเนื้อหาตามหัวข้อ
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              ใช้หมวดหมู่และผลวิเคราะห์ที่บันทึกไว้ใน Firestore
            </p>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
          <div className="lg:col-span-4 p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col justify-between">
            <div>
              <p className="text-xs font-medium text-slate-500">
                หัวข้อที่มีการโพสต์มากที่สุด
              </p>
              <p className="mt-2 font-display text-xl font-bold text-slate-900">
                {topCategory ? topCategory.categoryName : '-'}
              </p>
            </div>
            <div className="mt-4 pt-3 border-t border-slate-200 flex items-baseline justify-between text-xs">
              <span className="text-slate-600">ปริมาณโพสต์ในหมวดนี้</span>
              <span className="font-semibold text-blue-700 tabular-nums text-sm">
                {topCategory ? `${topCategory.count} โพสต์ (${topCategory.percentage}%)` : '-'}
              </span>
            </div>
          </div>

          <div className="lg:col-span-8 p-4 rounded-xl bg-slate-50 border border-slate-200 flex flex-col justify-between">
            <div>
              <div className="flex items-center gap-2 text-xs font-semibold text-slate-800">
                <Tags className="h-4 w-4 text-blue-600" />
                สรุปภาพรวมเนื้อหาภาษาไทย
              </div>
              <p className="mt-2 text-sm text-slate-700 leading-relaxed">
                {narrativeThaiSummary}
              </p>
            </div>
            <p className="mt-3 text-xs text-slate-500 tabular-nums">
              ผลวิเคราะห์จาก Firestore {formatNumber(scopedPosts.length)} โพสต์ในหน้าที่โหลด (สูงสุด 50 รายการ)
            </p>
          </div>
        </div>
      </section>

      {/* Charts: Category Counts & Category Trends */}
      <section className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <div className="pb-4 border-b border-slate-100">
            <h3 className="font-display text-base font-semibold text-slate-900">
              จำนวนโพสต์ในแต่ละหมวดหมู่
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              เปรียบเทียบข้อมูลตามหมวดหมู่ที่มีใน Firestore
            </p>
          </div>
          <div className="mt-4 h-80">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart
                data={categoryStats}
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
                  {categoryStats.map((entry) => (
                    <Cell key={entry.id} fill={entry.color} />
                  ))}
                </Bar>
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs">
          <div className="pb-4 border-b border-slate-100">
            <h3 className="font-display text-base font-semibold text-slate-900">
              แนวโน้มหัวข้อยอดนิยม 5 อันดับแรก
            </h3>
            <p className="text-xs text-slate-500 mt-0.5">
              แนวโน้มจากโพสต์ที่โหลดและมีผลวิเคราะห์จริง
            </p>
          </div>
          <div className="mt-4 h-80">
            <ResponsiveContainer width="100%" height="100%">
              <LineChart
                data={top5CategoryTrend.rows}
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
                  contentStyle={{
                    borderRadius: 8,
                    border: '1px solid #E2E8F0',
                    fontSize: 12,
                  }}
                />
                <Legend wrapperStyle={{ fontSize: 11 }} />
                {top5CategoryTrend.top5.map((cat) => (
                  <Line
                    key={cat.id}
                    type="monotone"
                    dataKey={cat.categoryName}
                    stroke={cat.color}
                    strokeWidth={2}
                    dot={{ r: 3 }}
                  />
                ))}
              </LineChart>
            </ResponsiveContainer>
          </div>
        </div>
      </section>


      {/* Firestore Category Breakdown Table */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display text-base font-semibold text-slate-900">
            ตารางสรุปหมวดหมู่จาก Firestore
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-xs font-medium text-slate-600">
                <th className="py-3 pl-5 pr-3">หมวดหมู่</th>
                <th className="py-3 px-3">คำอธิบายขอบเขตเนื้อหา</th>
                <th className="py-3 px-3 text-right whitespace-nowrap">จำนวนโพสต์</th>
                <th className="py-3 px-3 text-right whitespace-nowrap">สัดส่วน</th>
                <th className="py-3 px-3 text-right whitespace-nowrap">Like เฉลี่ย</th>
                <th className="py-3 pl-3 pr-5">คำสำคัญที่พบบ่อย</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 text-sm">
              {categoryStats.map((cat) => (
                <tr key={cat.id} className="hover:bg-slate-50/70">
                  <td className="py-3 pl-5 pr-3 font-medium text-slate-900 whitespace-nowrap">
                    <span className="inline-flex items-center gap-2">
                      <span
                        className="h-2.5 w-2.5 rounded-xs shrink-0"
                        style={{ backgroundColor: cat.color }}
                      />
                      {cat.categoryName}
                    </span>
                  </td>
                  <td className="py-3 px-3 text-xs text-slate-600">
                    {cat.description}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums font-semibold text-slate-900">
                    {formatNumber(cat.count)}
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums text-slate-600">
                    {cat.percentage}%
                  </td>
                  <td className="py-3 px-3 text-right tabular-nums text-slate-700">
                    {formatNumber(cat.avgLikes)}
                  </td>
                  <td className="py-3 pl-3 pr-5 text-xs text-slate-600">
                    {cat.topKeywords.length > 0 ? cat.topKeywords.join(', ') : '-'}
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
