import * as XLSX from 'xlsx';
import { FacebookPage, Post } from '../types/analytics';
import type { ReportPreviewPostDto } from '../types/api';
import { formatThaiDate, POST_TYPE_META } from './postAnalyzer';

export interface ExportReportPayload {
  reportTitle: string;
  periodLabel: string;
  pageLabel: string;
  totalPosts: number;
  averagePostsPerDay: number;
  topCategory: string;
  narrativeSummary: string;
  postListNote?: string;
  posts: Post[];
  pages: FacebookPage[];
}

export function exportReportToExcel(payload: ExportReportPayload): void {
  const pageNameMap = new Map(payload.pages.map((p) => [p.pageId, p.pageName]));

  const summaryRows = [
    { หัวข้อ: 'ชื่อรายงาน', ข้อมูล: payload.reportTitle },
    { หัวข้อ: 'ช่วงเวลา', ข้อมูล: payload.periodLabel },
    { หัวข้อ: 'Facebook Page', ข้อมูล: payload.pageLabel },
    { หัวข้อ: 'จำนวนโพสต์ทั้งหมด (1 Post ID = 1 โพสต์)', ข้อมูล: payload.totalPosts },
    { หัวข้อ: 'ค่าเฉลี่ยโพสต์ต่อวัน', ข้อมูล: payload.averagePostsPerDay },
    { หัวข้อ: 'หมวดหมู่ที่โพสต์มากที่สุด', ข้อมูล: payload.topCategory },
    { หัวข้อ: 'สรุปภาพรวม', ข้อมูล: payload.narrativeSummary },
    ...(payload.postListNote ? [{ หัวข้อ: 'ขอบเขตรายการโพสต์', ข้อมูล: payload.postListNote }] : []),
    { หัวข้อ: 'วันที่ส่งออกข้อมูล', ข้อมูล: formatThaiDate(new Date().toISOString(), true) },
  ];

  const postRows = payload.posts.map((post, idx) => ({
    'ลำดับ': idx + 1,
    'Facebook Post ID': post.postId,
    'ชื่อเพจ': pageNameMap.get(post.pageId) ?? post.pageId,
    'ประเภทโพสต์': POST_TYPE_META[post.postType].label,
    'จำนวนไฟล์แนบ': post.mediaCount,
    'หมวดหมู่': post.category,
    'วันที่โพสต์': formatThaiDate(post.createdTime, true),
    'ข้อความโพสต์': post.message,
    'สรุปโดย AI': post.aiSummary,
    'คำสำคัญ': post.keywords.join(', '),
    'ถูกใจ (Like)': post.likeCount ?? '',
    'แชร์ (Share)': post.shareCount ?? '',
    'ความคิดเห็น (Comment)': post.commentCount ?? '',
    'ลิงก์ต้นฉบับ': post.permalinkUrl,
  }));

  const wb = XLSX.utils.book_new();
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 38 }, { wch: 70 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'สรุปรายงาน');

  const wsPosts = XLSX.utils.json_to_sheet(
    postRows.length > 0
      ? postRows
      : [{ 'หมายเหตุ': 'ไม่มีโพสต์ในช่วงเวลาที่เลือก' }]
  );
  wsPosts['!cols'] = [
    { wch: 8 },
    { wch: 24 },
    { wch: 34 },
    { wch: 16 },
    { wch: 14 },
    { wch: 26 },
    { wch: 22 },
    { wch: 55 },
    { wch: 45 },
    { wch: 28 },
    { wch: 12 },
    { wch: 12 },
    { wch: 16 },
    { wch: 38 },
  ];
  XLSX.utils.book_append_sheet(wb, wsPosts, 'รายการโพสต์');

  const safeDate = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `social-media-analytics-${safeDate}.xlsx`);
}

export function exportReportToHtmlSnapshot(payload: ExportReportPayload): void {
  const pageNameMap = new Map(payload.pages.map((p) => [p.pageId, p.pageName]));
  const rowsHtml = payload.posts
    .map(
      (post, index) => `
      <tr>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${index + 1}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(
          pageNameMap.get(post.pageId) ?? post.pageId
        )}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(
          POST_TYPE_META[post.postType].label
        )}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(post.category)}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(
          formatThaiDate(post.createdTime, true)
        )}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(
          post.message.slice(0, 120)
        )}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${post.likeCount ?? '—'} / ${post.shareCount ?? '—'} / ${post.commentCount ?? '—'}</td>
      </tr>`
    )
    .join('');

  const html = `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(payload.reportTitle)}</title>
<style>
  body { font-family: 'Sarabun', system-ui, sans-serif; color: #0f172a; margin: 32px; line-height: 1.5; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  .meta { color: #475569; font-size: 14px; margin-bottom: 20px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 20px; }
  .box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; }
  .label { font-size: 12px; color: #64748b; }
  .val { font-size: 20px; font-weight: 700; margin-top: 4px; }
  .summary { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; margin-bottom: 24px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; background: #f1f5f9; padding: 8px; border-bottom: 2px solid #cbd5e1; }
</style>
</head>
<body>
  <h1>${escapeHtml(payload.reportTitle)}</h1>
  <div class="meta">ช่วงเวลา: ${escapeHtml(payload.periodLabel)} · เพจ: ${escapeHtml(
    payload.pageLabel
  )}</div>
  <div class="grid">
    <div class="box"><div class="label">จำนวนโพสต์ทั้งหมด</div><div class="val">${payload.totalPosts}</div></div>
    <div class="box"><div class="label">ค่าเฉลี่ยโพสต์ต่อวัน</div><div class="val">${payload.averagePostsPerDay}</div></div>
    <div class="box"><div class="label">หมวดหมู่ยอดนิยม</div><div class="val">${escapeHtml(
      payload.topCategory
    )}</div></div>
  </div>
  <div class="summary"><strong>สรุปภาพรวม:</strong> ${escapeHtml(
    payload.narrativeSummary
  )}</div>
  ${payload.postListNote ? `<p>${escapeHtml(payload.postListNote)}</p>` : ''}
  <table>
    <thead>
      <tr>
        <th>#</th><th>เพจ</th><th>ประเภท</th><th>หมวดหมู่</th><th>วันที่</th><th>เนื้อหาโพสต์</th><th style="text-align:right;">Like/Share/Comment</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `report-${new Date().toISOString().slice(0, 10)}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** API-native Reports preview export payload. It never invents fields absent from the PostgreSQL preview. */
export interface ReportPreviewExportPayload {
  reportTitle: string;
  periodLabel: string;
  pageLabel: string;
  totalPosts: number;
  averagePostsPerDay: number;
  topCategory: string;
  narrativeSummary: string;
  postListNote?: string;
  posts: ReportPreviewPostDto[];
}

export function exportReportPreviewToExcel(payload: ReportPreviewExportPayload): void {
  const summaryRows = [
    { หัวข้อ: 'ชื่อรายงาน', ข้อมูล: payload.reportTitle },
    { หัวข้อ: 'ช่วงเวลา', ข้อมูล: payload.periodLabel },
    { หัวข้อ: 'Facebook Page', ข้อมูล: payload.pageLabel },
    { หัวข้อ: 'จำนวนโพสต์ทั้งหมด', ข้อมูล: payload.totalPosts },
    { หัวข้อ: 'ค่าเฉลี่ยโพสต์ต่อวัน', ข้อมูล: payload.averagePostsPerDay },
    { หัวข้อ: 'หมวดหมู่ที่โพสต์มากที่สุด', ข้อมูล: payload.topCategory },
    { หัวข้อ: 'สรุปภาพรวม', ข้อมูล: payload.narrativeSummary },
    ...(payload.postListNote ? [{ หัวข้อ: 'ขอบเขตรายการโพสต์', ข้อมูล: payload.postListNote }] : []),
    { หัวข้อ: 'วันที่ส่งออกข้อมูล', ข้อมูล: formatThaiDate(new Date().toISOString(), true) },
  ];

  const postRows = payload.posts.map((post, idx) => ({
    'ลำดับ': idx + 1,
    'Facebook Post ID': post.postId,
    'ชื่อเพจ': payload.pageLabel,
    'ประเภทโพสต์': POST_TYPE_META[post.postType]?.label ?? post.postType,
    'จำนวนไฟล์แนบ': post.mediaCount,
    'หมวดหมู่': post.category,
    'วันที่โพสต์': formatThaiDate(post.createdTime, true),
    'ข้อความโพสต์': post.message ?? '',
    'สรุปโดย AI': post.aiSummary ?? '',
    'คำสำคัญ': post.keywords.join(', '),
    'ถูกใจ (Like)': post.likeCount ?? '',
    'แชร์ (Share)': post.shareCount ?? '',
    'ความคิดเห็น (Comment)': post.commentCount ?? '',
    'ลิงก์ต้นฉบับ': post.permalinkUrl ?? '',
  }));

  const wb = XLSX.utils.book_new();
  const wsSummary = XLSX.utils.json_to_sheet(summaryRows);
  wsSummary['!cols'] = [{ wch: 38 }, { wch: 70 }];
  XLSX.utils.book_append_sheet(wb, wsSummary, 'สรุปรายงาน');

  const wsPosts = XLSX.utils.json_to_sheet(
    postRows.length > 0
      ? postRows
      : [{ 'หมายเหตุ': 'ไม่มีโพสต์ในช่วงเวลาที่เลือก' }]
  );
  wsPosts['!cols'] = [
    { wch: 8 }, { wch: 24 }, { wch: 34 }, { wch: 16 }, { wch: 14 }, { wch: 26 },
    { wch: 22 }, { wch: 55 }, { wch: 45 }, { wch: 28 }, { wch: 12 }, { wch: 12 },
    { wch: 16 }, { wch: 38 },
  ];
  XLSX.utils.book_append_sheet(wb, wsPosts, 'รายการโพสต์');

  const safeDate = new Date().toISOString().slice(0, 10);
  XLSX.writeFile(wb, `social-media-analytics-${safeDate}.xlsx`);
}

export function exportReportPreviewToHtmlSnapshot(payload: ReportPreviewExportPayload): void {
  const rowsHtml = payload.posts
    .map(
      (post, index) => `
      <tr>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${index + 1}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(payload.pageLabel)}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(
          POST_TYPE_META[post.postType]?.label ?? post.postType
        )}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(post.category)}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(
          formatThaiDate(post.createdTime, true)
        )}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;">${escapeHtml(
          (post.message ?? '').slice(0, 120)
        )}</td>
        <td style="padding:8px;border-bottom:1px solid #e2e8f0;text-align:right;">${post.likeCount ?? '—'} / ${post.shareCount ?? '—'} / ${post.commentCount ?? '—'}</td>
      </tr>`
    )
    .join('');

  const html = `<!doctype html>
<html lang="th">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(payload.reportTitle)}</title>
<style>
  body { font-family: 'Sarabun', system-ui, sans-serif; color: #0f172a; margin: 32px; line-height: 1.5; }
  h1 { font-size: 22px; margin: 0 0 6px; }
  .meta { color: #475569; font-size: 14px; margin-bottom: 20px; }
  .grid { display: grid; grid-template-columns: repeat(3, 1fr); gap: 12px; margin-bottom: 20px; }
  .box { border: 1px solid #cbd5e1; border-radius: 8px; padding: 12px; }
  .label { font-size: 12px; color: #64748b; }
  .val { font-size: 20px; font-weight: 700; margin-top: 4px; }
  .summary { background: #f8fafc; border: 1px solid #e2e8f0; border-radius: 8px; padding: 14px; margin-bottom: 24px; }
  table { width: 100%; border-collapse: collapse; font-size: 13px; }
  th { text-align: left; background: #f1f5f9; padding: 8px; border-bottom: 2px solid #cbd5e1; }
</style>
</head>
<body>
  <h1>${escapeHtml(payload.reportTitle)}</h1>
  <div class="meta">ช่วงเวลา: ${escapeHtml(payload.periodLabel)} · เพจ: ${escapeHtml(payload.pageLabel)}</div>
  <div class="grid">
    <div class="box"><div class="label">จำนวนโพสต์ทั้งหมด</div><div class="val">${payload.totalPosts}</div></div>
    <div class="box"><div class="label">ค่าเฉลี่ยโพสต์ต่อวัน</div><div class="val">${payload.averagePostsPerDay}</div></div>
    <div class="box"><div class="label">หมวดหมู่ยอดนิยม</div><div class="val">${escapeHtml(payload.topCategory)}</div></div>
  </div>
  <div class="summary"><strong>สรุปภาพรวม:</strong> ${escapeHtml(payload.narrativeSummary)}</div>
  ${payload.postListNote ? `<p>${escapeHtml(payload.postListNote)}</p>` : ''}
  <table>
    <thead>
      <tr>
        <th>#</th><th>เพจ</th><th>ประเภท</th><th>หมวดหมู่</th><th>วันที่</th><th>เนื้อหาโพสต์</th><th style="text-align:right;">Like/Share/Comment</th>
      </tr>
    </thead>
    <tbody>${rowsHtml}</tbody>
  </table>
</body>
</html>`;

  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `report-${new Date().toISOString().slice(0, 10)}.html`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
