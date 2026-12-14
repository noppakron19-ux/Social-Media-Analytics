import { Post, SyncLog } from '../types/analytics';

export interface FutureBackendConfig {
  baseUrl: string;
  firebaseIdToken?: string | null;
}

export interface FutureBackendEndpointSpec {
  method: 'GET' | 'POST';
  path: string;
  purpose: string;
  sparkOptimization: string;
}

/**
 * Optional Future Self-Hosted Backend Adapter Contract.
 * Current architecture runs directly on Firebase BaaS (Firestore + Firebase Auth)
 * without requiring an active backend server.
 * When adding a local/self-hosted server later (e.g. for Meta Graph API Page Tokens & Ollama),
 * configure VITE_BACKEND_API_URL without changing the Frontend UI.
 */
export const FUTURE_BACKEND_ENDPOINTS: FutureBackendEndpointSpec[] = [
  {
    method: 'POST',
    path: '/api/sync/{pageId}',
    purpose: 'ดึงโพสต์จาก Meta Graph API แล้ว Batch Write ลง Firestore (posts, daily_stats, monthly_stats)',
    sparkOptimization: 'ตรวจ Post ID ซ้ำก่อนเขียน และข้ามเอกสารที่ไม่มีการเปลี่ยนแปลง',
  },
  {
    method: 'POST',
    path: '/api/analysis/pending',
    purpose: 'ให้ Ollama วิเคราะห์เฉพาะโพสต์ที่ analyzed=false แล้วบันทึกผลลง post_analysis',
    sparkOptimization: 'จำกัด Batch และไม่ประมวลผลซ้ำกับโพสต์ที่ completed แล้ว',
  },
  {
    method: 'POST',
    path: '/api/maintenance/retention-cleanup',
    purpose: 'ลบ posts ที่เก่ากว่า 12 เดือน และ sync_logs ที่เก่ากว่า 90 วัน',
    sparkOptimization: 'รันตามรอบเวลาแทนการใช้ Firestore TTL (รองรับ Spark Plan)',
  },
  {
    method: 'GET',
    path: '/api/health',
    purpose: 'ตรวจสอบสถานะ Self-hosted Backend, Meta Token และ Ollama Service',
    sparkOptimization: 'ไม่เรียกอ่าน Firestore โดยไม่จำเป็น',
  },
];

export function getOptionalBackendUrl(): string {
  return (
    (import.meta.env.VITE_BACKEND_API_URL as string | undefined)?.trim() ?? ''
  );
}

async function requestJson<T>(
  config: FutureBackendConfig,
  path: string,
  init?: RequestInit
): Promise<T> {
  const normalizedBase = config.baseUrl.trim().replace(/\/+$/, '');
  if (!normalizedBase) {
    throw new Error(
      'ยังไม่ได้กำหนด Future Backend URL (VITE_BACKEND_API_URL) — ขณะนี้ใช้งาน Firebase BaaS / Mock Mode โดยตรง'
    );
  }

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...(init?.headers as Record<string, string> | undefined),
  };

  if (config.firebaseIdToken) {
    headers.Authorization = `Bearer ${config.firebaseIdToken}`;
  }

  const res = await fetch(`${normalizedBase}${path}`, {
    ...init,
    headers,
  });

  if (!res.ok) {
    throw new Error(`Future Backend API Error (${res.status}): ${res.statusText}`);
  }

  return (await res.json()) as T;
}

export function createFutureBackendClient(config: FutureBackendConfig) {
  return {
    checkHealth: () =>
      requestJson<{ ok: boolean; ollamaReady: boolean; metaConfigured: boolean }>(
        config,
        '/api/health'
      ),

    triggerPageSync: (pageId: string) =>
      requestJson<SyncLog>(config, `/api/sync/${encodeURIComponent(pageId)}`, {
        method: 'POST',
      }),

    triggerPendingOllamaAnalysis: (limitCount = 20) =>
      requestJson<{ processed: number; posts: Post[] }>(
        config,
        `/api/analysis/pending?limit=${encodeURIComponent(String(limitCount))}`,
        { method: 'POST' }
      ),

    triggerRetentionCleanup: () =>
      requestJson<{ deletedPosts: number; deletedSyncLogs: number }>(
        config,
        '/api/maintenance/retention-cleanup',
        { method: 'POST' }
      ),
  };
}
