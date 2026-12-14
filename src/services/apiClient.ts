import {
  Category,
  DailyStat,
  FacebookPage,
  MonthlyStat,
  Post,
  SyncLog,
} from '../types/analytics';
import { CursorPageRequest, CursorPageResponse } from '../types/firestore';

export interface BackendApiConfig {
  baseUrl: string;
  authToken?: string | null;
}

export interface SpringBootEndpointSpec {
  method: 'GET' | 'POST';
  path: string;
  purpose: string;
  sparkOptimization: string;
}

/**
 * Exact Java Spring Boot REST API Contract required for Backend-managed Firestore access.
 * Frontend never stores Firebase Admin SDK Service Account Keys or Meta Page Access Tokens.
 */
export const SPRING_BOOT_API_ENDPOINTS: SpringBootEndpointSpec[] = [
  {
    method: 'GET',
    path: '/api/pages',
    purpose: 'ดึงรายการ Facebook Pages ทั้งหมดที่ติดตาม',
    sparkOptimization: 'อ่านเฉพาะ Collection facebook_pages (เอกสารขนาดเล็ก)',
  },
  {
    method: 'GET',
    path: '/api/posts',
    purpose: 'ดึงรายการโพสต์แบบแบ่งหน้า (กรองเพจ, ประเภท, หมวดหมู่, ช่วงวันที่)',
    sparkOptimization: 'ใช้ Cursor-based Pagination + limit สูงสุด 50 รายการ/ครั้ง',
  },
  {
    method: 'GET',
    path: '/api/posts/{postId}',
    purpose: 'ดึงรายละเอียดโพสต์รายรายการตาม Facebook Post ID',
    sparkOptimization: 'Point-read 1 Document Read ต่อครั้ง',
  },
  {
    method: 'GET',
    path: '/api/dashboard/summary',
    purpose: 'ดึงภาพรวม KPI สำหรับ Dashboard จากเอกสารสรุป',
    sparkOptimization: 'อ่านจาก daily_stats + monthly_stats และ Cache ใน Backend',
  },
  {
    method: 'GET',
    path: '/api/dashboard/daily-stats',
    purpose: 'ดึงสถิติรายวันตามช่วงวันที่',
    sparkOptimization: 'Query เฉพาะช่วงวันที่บน daily_stats (1 Doc = 1 วัน)',
  },
  {
    method: 'GET',
    path: '/api/dashboard/monthly-stats',
    purpose: 'ดึงสถิติรายเดือนสำหรับแนวโน้มและสัดส่วนหมวดหมู่',
    sparkOptimization: 'Query เฉพาะ monthly_stats (1 Doc = 1 เดือน)',
  },
  {
    method: 'GET',
    path: '/api/categories',
    purpose: 'ดึงรายการหมวดหมู่เนื้อหาทั้ง 10 กลุ่ม',
    sparkOptimization: 'Cache ระยะยาว (Static Lookup 10 เอกสาร)',
  },
  {
    method: 'POST',
    path: '/api/sync/{pageId}',
    purpose: 'สั่ง Backend ดึงโพสต์จาก Meta Graph API และ Batch Write ลง Firestore',
    sparkOptimization: 'ตรวจ Post ID ซ้ำก่อนเขียน + อัปเดต daily_stats/monthly_stats',
  },
  {
    method: 'POST',
    path: '/api/analysis/{postId}',
    purpose: 'วิเคราะห์หัวข้อด้วย Ollama เฉพาะโพสต์ที่ยังไม่เคยวิเคราะห์ (analyzed=false)',
    sparkOptimization: 'ไม่วิเคราะห์โพสต์ที่ completed แล้วซ้ำโดยไม่จำเป็น',
  },
];

async function requestJson<T>(
  config: BackendApiConfig,
  path: string,
  init?: RequestInit
): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };

  if (config.authToken) {
    headers.Authorization = `Bearer ${config.authToken}`;
  }

  const normalizedBase = config.baseUrl.replace(/\/+$/, '');
  const res = await fetch(`${normalizedBase}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    throw new Error(`Backend API Error (${res.status}): ${res.statusText}`);
  }

  return (await res.json()) as T;
}

export function createSpringBootApiClient(config: BackendApiConfig) {
  return {
    getPages: () => requestJson<FacebookPage[]>(config, '/api/pages'),

    getPosts: (params: CursorPageRequest) => {
      const qs = new URLSearchParams();
      qs.set('limit', String(params.limit));
      if (params.cursor) qs.set('cursor', params.cursor);
      if (params.pageId && params.pageId !== 'all') qs.set('pageId', params.pageId);
      if (params.postType && params.postType !== 'all') {
        qs.set('postType', params.postType);
      }
      if (params.categoryId && params.categoryId !== 'all') {
        qs.set('categoryId', params.categoryId);
      }
      if (params.startDate) qs.set('startDate', params.startDate);
      if (params.endDate) qs.set('endDate', params.endDate);
      if (params.sortOrder) qs.set('sortOrder', params.sortOrder);

      return requestJson<CursorPageResponse<Post>>(
        config,
        `/api/posts?${qs.toString()}`
      );
    },

    getPostById: (postId: string) =>
      requestJson<Post>(config, `/api/posts/${encodeURIComponent(postId)}`),

    getDashboardSummary: (startDate: string, endDate: string, pageId = 'all') =>
      requestJson<{
        totalPosts: number;
        todayPosts: number;
        weekPosts: number;
        averagePostsPerDay: number;
      }>(
        config,
        `/api/dashboard/summary?startDate=${encodeURIComponent(
          startDate
        )}&endDate=${encodeURIComponent(endDate)}&pageId=${encodeURIComponent(pageId)}`
      ),

    getDailyStats: (startDate: string, endDate: string) =>
      requestJson<DailyStat[]>(
        config,
        `/api/dashboard/daily-stats?startDate=${encodeURIComponent(
          startDate
        )}&endDate=${encodeURIComponent(endDate)}`
      ),

    getMonthlyStats: (startMonth: string, endMonth: string) =>
      requestJson<MonthlyStat[]>(
        config,
        `/api/dashboard/monthly-stats?startMonth=${encodeURIComponent(
          startMonth
        )}&endMonth=${encodeURIComponent(endMonth)}`
      ),

    getCategories: () => requestJson<Category[]>(config, '/api/categories'),

    triggerPageSync: (pageId: string) =>
      requestJson<SyncLog>(config, `/api/sync/${encodeURIComponent(pageId)}`, {
        method: 'POST',
      }),

    triggerPostAnalysis: (postId: string) =>
      requestJson<Post>(config, `/api/analysis/${encodeURIComponent(postId)}`, {
        method: 'POST',
      }),
  };
}
