import { useMemo, useState } from 'react';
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
import { Cpu, Sparkles, Tags } from 'lucide-react';
import { Category, FacebookPage, Post } from '../types/analytics';
import {
  analyzeThaiPostContent,
  buildOllamaPromptPayload,
  deduplicatePostsByPostId,
  formatNumber,
} from '../services/postAnalyzer';

interface TopicsViewProps {
  posts: Post[];
  pages: FacebookPage[];
  categories: Category[];
  ollamaModel: string;
}

const SAMPLE_PROMPT_TEXT =
  'องค์การบริหารส่วนตำบลจัดประชุมประชาคมเพื่อรับฟังความคิดเห็นของประชาชน';

export default function TopicsView({
  posts,
  pages,
  categories,
  ollamaModel,
}: TopicsViewProps) {
  const [selectedPageId, setSelectedPageId] = useState<string>('all');
  const [sandboxText, setSandboxText] = useState<string>(SAMPLE_PROMPT_TEXT);
  const [showOllamaPayload, setShowOllamaPayload] = useState(false);

  const { uniquePosts } = useMemo(() => deduplicatePostsByPostId(posts), [posts]);

  const scopedPosts = useMemo(() => {
    if (selectedPageId === 'all') return uniquePosts;
    return uniquePosts.filter((p) => p.pageId === selectedPageId);
  }, [uniquePosts, selectedPageId]);

  // Live local AI test output
  const sandboxResult = useMemo(
    () => analyzeThaiPostContent(sandboxText),
    [sandboxText]
  );

  const ollamaPayloadPreview = useMemo(
    () => JSON.stringify(buildOllamaPromptPayload(sandboxText, ollamaModel), null, 2),
    [sandboxText, ollamaModel]
  );

  // Category breakdown across all 10 categories
  const categoryStats = useMemo(() => {
    const total = scopedPosts.length;

    return categories
      .map((cat) => {
        const catPosts = scopedPosts.filter((p) => p.category === cat.categoryName);
        const count = catPosts.length;
        const pct = total > 0 ? Number(((count / total) * 100).toFixed(1)) : 0;
        const avgLikes =
          count > 0
            ? Math.round(
                catPosts.reduce((sum, p) => sum + p.likeCount, 0) / count
              )
            : 0;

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
      return 'ยังไม่มีข้อมูลโพสต์สำหรับเพจที่เลือก จึงไม่สามารถสรุปแนวโน้มหัวข้อได้';
    }
    const pageLabel =
      selectedPageId === 'all'
        ? `ทุกเพจรวม ${pages.length} เพจ`
        : pages.find((p) => p.pageId === selectedPageId)?.pageName ?? selectedPageId;

    const top3 = categoryStats
      .filter((c) => c.count > 0)
      .slice(0, 3)
      .map((c) => `${c.categoryName} (${c.count} โพสต์ · ${c.percentage}%)`)
      .join(', ');

    const totalEngagement = scopedPosts.reduce(
      (sum, p) => sum + p.likeCount + p.shareCount + p.commentCount,
      0
    );

    return `จากการวิเคราะห์โพสต์จำนวน ${formatNumber(
      scopedPosts.length
    )} โพสต์ของ ${pageLabel} พบว่าหมวดหมู่ที่มีการเผยแพร่มากที่สุด 3 อันดับแรก ได้แก่ ${top3} โดยมียอดการมีส่วนร่วมรวม (Like, Share และ Comment) ทั้งหมด ${formatNumber(
      totalEngagement
    )} ครั้ง เนื้อหาส่วนใหญ่สะท้อนการสื่อสารเชิงรุกด้านบริการประชาชน โครงการพัฒนาพื้นที่ และการแจ้งข้อมูลข่าวสารสำคัญอย่างต่อเนื่อง`;
  }, [scopedPosts, selectedPageId, pages, categoryStats]);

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
              จำแนกหมวดหมู่ 10 กลุ่มหลัก พร้อมคำนวณสัดส่วนและแนวโน้มรายเดือน
            </p>
          </div>
          <div className="w-full sm:w-72">
            <select
              value={selectedPageId}
              onChange={(e) => setSelectedPageId(e.target.value)}
              aria-label="เลือก Facebook Page เพื่อวิเคราะห์หัวข้อ"
              className="w-full h-10 px-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            >
              <option value="all">ทุก Facebook Page ({pages.length} เพจ)</option>
              {pages.map((p) => (
                <option key={p.id} value={p.pageId}>
                  {p.pageName}
                </option>
              ))}
            </select>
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
              วิเคราะห์จากฐานข้อมูลทั้งหมด {formatNumber(scopedPosts.length)} โพสต์ (10 หมวดหมู่)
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
              เปรียบเทียบปริมาณโพสต์ทั้ง 10 หมวดหมู่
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
              ติดตามการเปลี่ยนแปลงความถี่ของหัวข้อสำคัญในแต่ละเดือน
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

      {/* Interactive AI Topic Analysis Sandbox (Local Heuristic + Ollama Schema) */}
      <section className="bg-white border border-slate-200 rounded-xl p-5 shadow-2xs space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-100">
          <div>
            <div className="flex items-center gap-2">
              <Sparkles className="h-4.5 w-4.5 text-blue-600" />
              <h3 className="font-display text-base font-semibold text-slate-900">
                ทดสอบระบบ AI วิเคราะห์หัวข้ออัตโนมัติ (รองรับ Ollama Local AI)
              </h3>
            </div>
            <p className="text-xs text-slate-500 mt-0.5">
              จำแนกหมวดหมู่ สรุปใจความ และสกัดคำสำคัญภาษาไทยได้ทันทีโดยไม่ใช้ API แบบเสียเงิน พร้อมโครงสร้างเชื่อม Ollama ในอนาคต
            </p>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={() => setSandboxText(SAMPLE_PROMPT_TEXT)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              ใส่ข้อความตัวอย่าง
            </button>
            <button
              type="button"
              onClick={() => setShowOllamaPayload((v) => !v)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 text-xs font-medium text-slate-700 hover:bg-slate-50 whitespace-nowrap"
            >
              <Cpu className="h-3.5 w-3.5 text-slate-500" />
              {showOllamaPayload ? 'ซ่อนโครงสร้าง Ollama' : 'ดูโครงสร้าง Ollama'}
            </button>
          </div>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          <div className="lg:col-span-6 space-y-2">
            <label
              htmlFor="ai-sandbox-input"
              className="block text-xs font-medium text-slate-600"
            >
              ข้อความโพสต์ที่ต้องการวิเคราะห์ (Input)
            </label>
            <textarea
              id="ai-sandbox-input"
              rows={4}
              value={sandboxText}
              onChange={(e) => setSandboxText(e.target.value)}
              placeholder="พิมพ์หรือวางข้อความโพสต์ Facebook ภาษาไทยที่นี่..."
              className="w-full p-3 rounded-lg border border-slate-200 bg-white text-sm text-slate-900 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-600"
            />
          </div>

          <div className="lg:col-span-6 p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3">
            <div className="text-xs font-semibold text-slate-700">
              ผลลัพธ์การวิเคราะห์ (Output)
            </div>
            <div className="space-y-2 text-sm">
              <div className="flex flex-col sm:flex-row sm:gap-2">
                <span className="text-slate-500 w-24 shrink-0">Category:</span>
                <span className="font-semibold text-blue-700">
                  {sandboxResult.category}
                </span>
              </div>
              <div className="flex flex-col sm:flex-row sm:gap-2">
                <span className="text-slate-500 w-24 shrink-0">Summary:</span>
                <span className="text-slate-900">{sandboxResult.summary}</span>
              </div>
              <div className="flex flex-col sm:flex-row sm:gap-2">
                <span className="text-slate-500 w-24 shrink-0">Keywords:</span>
                <span className="text-slate-800">
                  {sandboxResult.keywords.length > 0
                    ? sandboxResult.keywords.join(', ')
                    : '-'}
                </span>
              </div>
            </div>
          </div>
        </div>

        {showOllamaPayload && (
          <div className="p-4 rounded-xl bg-slate-900 text-slate-100 text-xs font-mono overflow-x-auto">
            <div className="text-slate-400 mb-2">
              POST /api/generate (โครงสร้างสำหรับเชื่อมต่อ Ollama Local Model: {ollamaModel})
            </div>
            <pre className="leading-relaxed">{ollamaPayloadPreview}</pre>
          </div>
        )}
      </section>

      {/* Full 10-Category Breakdown Table */}
      <section className="bg-white border border-slate-200 rounded-xl shadow-2xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200">
          <h3 className="font-display text-base font-semibold text-slate-900">
            ตารางสรุปข้อมูลทั้ง 10 หมวดหมู่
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
