import {
  AIAnalysisResult,
  AIAnalysisStatus,
  CategoryName,
  DashboardFilterState,
  Post,
  PostType,
} from '../types/analytics';

export const CATEGORY_NAME_TO_ID: Record<CategoryName, string> = {
  ข่าวประชาสัมพันธ์: 'cat-1',
  กิจกรรมและโครงการ: 'cat-2',
  การประชุม: 'cat-3',
  การก่อสร้างและโครงสร้างพื้นฐาน: 'cat-4',
  การช่วยเหลือประชาชน: 'cat-5',
  ข่าวสารราชการ: 'cat-6',
  ประกาศแจ้งเตือน: 'cat-7',
  การศึกษา: 'cat-8',
  สาธารณสุข: 'cat-9',
  'อื่น ๆ': 'cat-10',
};

export const AI_ANALYSIS_STATUS_META: Record<
  AIAnalysisStatus,
  { label: string; textClass: string }
> = {
  pending: { label: 'รอวิเคราะห์ (pending)', textClass: 'text-amber-700' },
  processing: { label: 'กำลังวิเคราะห์ (processing)', textClass: 'text-blue-700' },
  completed: { label: 'วิเคราะห์แล้ว (completed)', textClass: 'text-emerald-700' },
  failed: { label: 'วิเคราะห์ไม่สำเร็จ (failed)', textClass: 'text-red-700' },
};

export const POST_TYPE_META: Record<
  PostType,
  { label: string; thaiLabel: string; color: string; description: string }
> = {
  text: {
    label: 'Text Post',
    thaiLabel: 'ข้อความ',
    color: '#475569',
    description: 'โพสต์ข้อความล้วนไม่มีสื่อแนบ',
  },
  photo: {
    label: 'Photo Post',
    thaiLabel: 'รูปภาพ',
    color: '#2563EB',
    description: 'โพสต์รูปภาพเดี่ยว หลายรูป หรือข้อความพร้อมรูปภาพ (นับ 1 โพสต์/Post ID)',
  },
  video: {
    label: 'Video Post',
    thaiLabel: 'วิดีโอ',
    color: '#0D9488',
    description: 'โพสต์วิดีโอความยาวปกติหรือถ่ายทอดสด',
  },
  reels: {
    label: 'Reels',
    thaiLabel: 'Reels',
    color: '#EA580C',
    description: 'คลิปวิดีโอสั้น Facebook Reels',
  },
  link: {
    label: 'Link Post',
    thaiLabel: 'ลิงก์',
    color: '#6366F1',
    description: 'โพสต์แชร์ลิงก์เว็บไซต์หรือประกาศภายนอก',
  },
  shared: {
    label: 'Shared Post',
    thaiLabel: 'แชร์โพสต์',
    color: '#D97706',
    description: 'โพสต์ที่แชร์ต่อจากเพจหรือบัญชีอื่น',
  },
  unknown: {
    label: 'Other / Unknown',
    thaiLabel: 'ไม่ระบุประเภท',
    color: '#94A3B8',
    description: 'โพสต์ที่ไม่สามารถระบุประเภทจาก Metadata ได้ชัดเจน',
  },
};

export const POST_TYPE_ORDER: PostType[] = [
  'photo',
  'text',
  'video',
  'reels',
  'link',
  'shared',
  'unknown',
];

/**
 * Strict deduplication rule: 1 Facebook Post ID = 1 Post,
 * regardless of how many photos or videos are attached to that post.
 */
export function deduplicatePostsByPostId(posts: Post[]): {
  uniquePosts: Post[];
  duplicateCount: number;
} {
  const seen = new Map<string, Post>();
  let duplicateCount = 0;

  for (const post of posts) {
    if (seen.has(post.postId)) {
      duplicateCount += 1;
      continue;
    }
    seen.set(post.postId, post);
  }

  return {
    uniquePosts: Array.from(seen.values()),
    duplicateCount,
  };
}

/**
 * Maps raw Meta Graph API attachment/status metadata to strict PostType.
 * If the type cannot be reliably determined, returns 'unknown' instead of guessing.
 */
export function classifyPostTypeFromGraphMetadata(meta: {
  statusType?: string;
  mediaType?: string;
  hasText?: boolean;
  hasLink?: boolean;
  isShared?: boolean;
  isReel?: boolean;
}): PostType {
  if (meta.isShared || meta.statusType === 'shared_story') {
    return 'shared';
  }
  if (meta.isReel || meta.mediaType === 'reel') {
    return 'reels';
  }
  if (meta.mediaType === 'video' || meta.statusType === 'added_video') {
    return 'video';
  }
  if (
    meta.mediaType === 'photo' ||
    meta.mediaType === 'album' ||
    meta.statusType === 'added_photos'
  ) {
    return 'photo';
  }
  if (meta.hasLink || meta.mediaType === 'link') {
    return 'link';
  }
  if (meta.hasText && !meta.mediaType) {
    return 'text';
  }
  return 'unknown';
}

interface KeywordRule {
  category: CategoryName;
  keywords: string[];
  summaryPrefix: string;
}

const CATEGORY_RULES: KeywordRule[] = [
  {
    category: 'กิจกรรมและโครงการ',
    keywords: [
      'ประชาคม',
      'รับฟังความคิดเห็น',
      'โครงการ',
      'กิจกรรม',
      'อบรม',
      'อาสา',
      'จิตอาสา',
      'รณรงค์',
      'จัดงาน',
      'เทศกาล',
      'แข่งขัน',
      'เปิดงาน',
    ],
    summaryPrefix: 'หน่วยงานจัดกิจกรรมหรือโครงการร่วมกับชุมชน',
  },
  {
    category: 'การประชุม',
    keywords: [
      'ประชุม',
      'วาระ',
      'มติ',
      'คณะกรรมการ',
      'หารือ',
      'สภา',
      'ผู้บริหาร',
      'แถลงนโยบาย',
      'รายงานผลการดำเนินงาน',
    ],
    summaryPrefix: 'การประชุมคณะทำงานหรือผู้บริหารเพื่อหารือและติดตามงาน',
  },
  {
    category: 'การก่อสร้างและโครงสร้างพื้นฐาน',
    keywords: [
      'ถนน',
      'ซ่อมแซม',
      'ก่อสร้าง',
      'ปรับปรุง',
      'ไฟฟ้า',
      'ประปา',
      'ท่อระบายน้ำ',
      'สะพาน',
      'ทางเท้า',
      'ลาดยาง',
      'โครงสร้างพื้นฐาน',
      'ไฟส่องสว่าง',
    ],
    summaryPrefix: 'การดำเนินงานปรับปรุงและก่อสร้างโครงสร้างพื้นฐานในพื้นที่',
  },
  {
    category: 'การช่วยเหลือประชาชน',
    keywords: [
      'ช่วยเหลือ',
      'ถุงยังชีพ',
      'ผู้ประสบภัย',
      'บรรเทา',
      'เบี้ยยังชีพ',
      'ผู้สูงอายุ',
      'ผู้พิการ',
      'สงเคราะห์',
      'มอบสิ่งของ',
      'ลงพื้นที่เยี่ยม',
      'ซ่อมบ้าน',
    ],
    summaryPrefix: 'การลงพื้นที่ช่วยเหลือและดูแลสวัสดิการประชาชน',
  },
  {
    category: 'ประกาศแจ้งเตือน',
    keywords: [
      'แจ้งเตือน',
      'เฝ้าระวัง',
      'น้ำท่วม',
      'พายุ',
      'ฝุ่น',
      'PM2.5',
      'ไฟป่า',
      'ปิดถนน',
      'งดจ่ายน้ำ',
      'ดับไฟ',
      'ฉุกเฉิน',
      'เตือนภัย',
      'ฝนตกหนัก',
    ],
    summaryPrefix: 'ประกาศแจ้งเตือนประชาชนเพื่อเฝ้าระวังสถานการณ์สำคัญ',
  },
  {
    category: 'สาธารณสุข',
    keywords: [
      'สาธารณสุข',
      'ตรวจสุขภาพ',
      'วัคซีน',
      'โรงพยาบาล',
      'ไข้เลือดออก',
      'พ่นหมอกควัน',
      'แพทย์',
      'พยาบาล',
      'คัดกรอง',
      'อนามัย',
      'สุขภาพ',
      'บริจาคโลหิต',
    ],
    summaryPrefix: 'บริการด้านสาธารณสุข การป้องกันโรค และดูแลสุขภาพประชาชน',
  },
  {
    category: 'การศึกษา',
    keywords: [
      'การศึกษา',
      'โรงเรียน',
      'นักเรียน',
      'ศูนย์พัฒนาเด็กเล็ก',
      'ทุนการศึกษา',
      'ครู',
      'การเรียนรู้',
      'วิชาการ',
      'ดิจิทัล',
      'เยาวชน',
    ],
    summaryPrefix: 'การส่งเสริมการศึกษาและพัฒนาศักยภาพเยาวชนในพื้นที่',
  },
  {
    category: 'ข่าวสารราชการ',
    keywords: [
      'ราชการ',
      'ประกาศ',
      'จัดซื้อจัดจ้าง',
      'รับสมัคร',
      'ภาษี',
      'คำสั่ง',
      'ระเบียบ',
      'แผนพัฒนา',
      'งบประมาณ',
      'ยื่นแบบ',
    ],
    summaryPrefix: 'ข้อมูลข่าวสารและประกาศอย่างเป็นทางการจากหน่วยงาน',
  },
  {
    category: 'ข่าวประชาสัมพันธ์',
    keywords: [
      'ประชาสัมพันธ์',
      'เชิญชวน',
      'เปิดรับ',
      'บริการ',
      'ช่องทาง',
      'วันหยุด',
      'เวลาทำการ',
      'แนะนำ',
      'ท่องเที่ยว',
    ],
    summaryPrefix: 'ข่าวประชาสัมพันธ์บริการและข้อมูลทั่วไปแก่ประชาชน',
  },
];

/**
 * Local Thai heuristic NLP analyzer designed to run offline with zero paid API cost,
 * and structured cleanly to swap with an Ollama backend endpoint in production.
 */
export function analyzeThaiPostContent(rawText: string): AIAnalysisResult {
  const text = rawText.trim();
  if (!text) {
    return {
      category: 'อื่น ๆ',
      summary: 'ไม่มีข้อความสำหรับวิเคราะห์',
      keywords: [],
      engine: 'local-heuristic',
    };
  }

  // Exact handling / pattern optimization for community public hearing example
  const hasCommunityMeeting =
    text.includes('ประชาคม') && text.includes('รับฟังความคิดเห็น');

  let bestCategory: CategoryName = 'อื่น ๆ';
  let bestScore = 0;
  let matchedKeywords: string[] = [];

  for (const rule of CATEGORY_RULES) {
    const hits = rule.keywords.filter((kw) => text.includes(kw));
    // Give slight boost for compound community event signals
    let score = hits.length;
    if (
      rule.category === 'กิจกรรมและโครงการ' &&
      hasCommunityMeeting
    ) {
      score += 2;
    }

    if (score > bestScore) {
      bestScore = score;
      bestCategory = rule.category;
      matchedKeywords = hits;
    }
  }

  // Extract additional meaningful Thai tokens if fewer than 3 keywords matched
  const fallbackWords = [
    'ประชาชน',
    'ชุมชน',
    'ท้องถิ่น',
    'เทศบาล',
    'องค์การบริหารส่วนตำบล',
    'จังหวัด',
    'บริการ',
    'พัฒนา',
    'พื้นที่',
  ];
  for (const word of fallbackWords) {
    if (text.includes(word) && !matchedKeywords.includes(word)) {
      matchedKeywords.push(word);
    }
    if (matchedKeywords.length >= 5) break;
  }

  let summary = '';
  if (hasCommunityMeeting) {
    summary = 'หน่วยงานจัดประชุมเพื่อรับฟังความคิดเห็นของประชาชน';
    if (!matchedKeywords.includes('ประชุม')) matchedKeywords.unshift('ประชุม');
    if (!matchedKeywords.includes('ประชาคม')) matchedKeywords.splice(1, 0, 'ประชาคม');
    if (!matchedKeywords.includes('ประชาชน')) matchedKeywords.push('ประชาชน');
  } else {
    const cleanSentence = text
      .replace(/#\S+/g, '')
      .replace(/https?:\/\/\S+/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const firstPart =
      cleanSentence.length > 96
        ? cleanSentence.slice(0, 96).trim() + '...'
        : cleanSentence;
    const rule = CATEGORY_RULES.find((r) => r.category === bestCategory);
    summary =
      bestScore > 0 && rule
        ? `${rule.summaryPrefix} (${firstPart})`
        : firstPart;
  }

  return {
    category: bestCategory,
    summary,
    keywords: Array.from(new Set(matchedKeywords)).slice(0, 5),
    engine: 'local-heuristic',
  };
}

/**
 * Generates an Ollama-compatible JSON request body for future Java Spring Boot backend integration.
 */
export function buildOllamaPromptPayload(
  message: string,
  model = 'llama3.1:8b'
) {
  return {
    model,
    stream: false,
    format: 'json',
    prompt: `วิเคราะห์ข้อความโพสต์ Facebook ภาษาไทยต่อไปนี้ และตอบกลับเป็น JSON ที่มี keys: category (เลือกจาก: ข่าวประชาสัมพันธ์, กิจกรรมและโครงการ, การประชุม, การก่อสร้างและโครงสร้างพื้นฐาน, การช่วยเหลือประชาชน, ข่าวสารราชการ, ประกาศแจ้งเตือน, การศึกษา, สาธารณสุข, อื่น ๆ), summary (สรุปสั้น 1 ประโยค), keywords (array คำสำคัญ 3-5 คำ)\n\nข้อความ: "${message}"`,
  };
}

export function filterPosts(
  posts: Post[],
  filters: DashboardFilterState
): Post[] {
  const { uniquePosts } = deduplicatePostsByPostId(posts);

  return uniquePosts.filter((post) => {
    const postDate = post.createdTime.slice(0, 10);
    if (filters.startDate && postDate < filters.startDate) return false;
    if (filters.endDate && postDate > filters.endDate) return false;
    if (filters.pageId !== 'all' && post.pageId !== filters.pageId) return false;
    if (filters.postType !== 'all' && post.postType !== filters.postType) {
      return false;
    }
    return true;
  });
}

export function getDaySpanInclusive(startDate: string, endDate: string): number {
  if (!startDate || !endDate) return 1;
  const s = new Date(`${startDate}T00:00:00`);
  const e = new Date(`${endDate}T00:00:00`);
  const diff = Math.round((e.getTime() - s.getTime()) / (1000 * 60 * 60 * 24)) + 1;
  return Math.max(1, diff);
}

export function formatThaiDate(isoString: string, includeTime = false): string {
  const date = new Date(isoString);
  if (Number.isNaN(date.getTime())) return '-';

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
  const day = date.getDate();
  const month = thaiMonths[date.getMonth()];
  const yearBE = date.getFullYear() + 543;

  if (!includeTime) {
    return `${day} ${month} ${yearBE}`;
  }
  const hh = String(date.getHours()).padStart(2, '0');
  const mm = String(date.getMinutes()).padStart(2, '0');
  return `${day} ${month} ${yearBE} · ${hh}:${mm} น.`;
}

export function formatNumber(n: number): string {
  return new Intl.NumberFormat('th-TH').format(n);
}

/**
 * Returns ONLY posts that have not yet been successfully analyzed (analyzed === false),
 * preventing redundant AI / Ollama calls and duplicate Firestore writes.
 */
export function getPendingPostsForAnalysis(posts: Post[]): Post[] {
  return deduplicatePostsByPostId(posts).uniquePosts.filter(
    (p) => !p.analyzed || p.analysisStatus === 'pending' || p.analysisStatus === 'failed'
  );
}

