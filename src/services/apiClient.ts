import type {
  ApiErrorEnvelope,
  ApiSuccessEnvelope,
  CategoriesApiResponse,
  DashboardApiResponse,
  HealthApiData,
  PostsApiResponse,
  PostsQueryParams,
  ReportsApiResponse,
  ReportsQueryParams,
  TopicsApiResponse,
  TopicsQueryParams,
} from '../types/api';

export interface FutureBackendEndpointSpec {
  method: 'GET' | 'POST';
  path: string;
  purpose: string;
  sparkOptimization: string;
}

/**
 * Retained for the existing Settings screen. These are future write/AI workflows,
 * not routes currently implemented by the Express read API.
 */
export const FUTURE_BACKEND_ENDPOINTS: FutureBackendEndpointSpec[] = [
  {
    method: 'POST',
    path: '/api/sync/{pageId}',
    purpose: 'ดึงโพสต์จาก Meta Graph API แล้วบันทึกลงฐานข้อมูล',
    sparkOptimization: 'ตรวจ Post ID ซ้ำก่อนเขียน และข้ามเอกสารที่ไม่มีการเปลี่ยนแปลง',
  },
  {
    method: 'POST',
    path: '/api/analysis/pending',
    purpose: 'ให้ Ollama วิเคราะห์เฉพาะโพสต์ที่ยังไม่ผ่านการวิเคราะห์',
    sparkOptimization: 'จำกัด Batch และไม่ประมวลผลซ้ำกับโพสต์ที่วิเคราะห์แล้ว',
  },
  {
    method: 'POST',
    path: '/api/maintenance/retention-cleanup',
    purpose: 'จัดการข้อมูลตามนโยบาย Retention ใน Backend',
    sparkOptimization: 'ทำงานตามรอบที่กำหนดโดย Backend',
  },
  {
    method: 'GET',
    path: '/api/health',
    purpose: 'สถานะบริการ Meta และ Ollama (ยังไม่มีใน Read API ปัจจุบัน)',
    sparkOptimization: 'ไม่เรียกอ่านฐานข้อมูลโดยไม่จำเป็น',
  },
];

export interface ApiRequestOptions {
  signal?: AbortSignal;
}

export interface ApiClientOptions {
  /** Backend origin or API root; credentials must never be embedded in this URL. */
  baseUrl?: string;
  /** Injectable fetch implementation for isolated tests; defaults to browser fetch. */
  fetcher?: typeof fetch;
}

export type ApiClientErrorKind = 'configuration' | 'network' | 'http' | 'response' | 'aborted';

export class ApiClientError extends Error {
  readonly kind: ApiClientErrorKind;
  readonly status: number | null;
  readonly code: string | null;

  constructor(kind: ApiClientErrorKind, message: string, status: number | null = null, code: string | null = null) {
    super(message);
    this.name = 'ApiClientError';
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

export function getOptionalBackendUrl(): string {
  return (import.meta.env.VITE_BACKEND_API_URL as string | undefined)?.trim() ?? '';
}

function resolveApiBaseUrl(configuredBaseUrl?: string): string {
  const configured = configuredBaseUrl?.trim() || getOptionalBackendUrl();
  if (!configured) {
    if (import.meta.env.DEV) return '/api/v1';
    throw new ApiClientError(
      'configuration',
      'Backend URL is not configured. Set VITE_BACKEND_API_URL for deployed builds.'
    );
  }

  const normalized = configured.replace(/\/+$/, '');
  if (/^https?:\/\//i.test(normalized)) {
    try {
      const parsed = new URL(normalized);
      if (parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error();
    } catch {
      throw new ApiClientError('configuration', 'VITE_BACKEND_API_URL must be an HTTP(S) URL without credentials, query, or fragment.');
    }
  } else if (!normalized.startsWith('/')) {
    throw new ApiClientError('configuration', 'VITE_BACKEND_API_URL must be an HTTP(S) URL or a root-relative path.');
  }

  return normalized.endsWith('/api/v1') ? normalized : `${normalized}/api/v1`;
}

type QueryValue = string | number | boolean | null | undefined;

/** Serialize scalar query values with URLSearchParams; null/undefined are omitted. */
export function serializeQueryParams<T extends object>(params: T = {} as T): string {
  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params as Record<string, QueryValue>)) {
    if (value === undefined || value === null) continue;
    searchParams.set(key, String(value));
  }
  return searchParams.toString();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function errorFromEnvelope(value: unknown): ApiErrorEnvelope['error'] | null {
  if (!isRecord(value) || !isRecord(value.error)) return null;
  const { code, message } = value.error;
  if (typeof code !== 'string' || typeof message !== 'string') return null;
  return { code, message };
}

function isAbortError(error: unknown): boolean {
  return isRecord(error) && error.name === 'AbortError';
}

export function createApiClient(options: ApiClientOptions = {}) {
  const fetcher = options.fetcher ?? fetch;

  async function get<T>(path: string, params: object = {}, requestOptions: ApiRequestOptions = {}): Promise<ApiSuccessEnvelope<T>> {
    const query = serializeQueryParams(params);
    const url = `${resolveApiBaseUrl(options.baseUrl)}${path}${query ? `?${query}` : ''}`;
    let response: Response;
    try {
      response = await fetcher(url, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        signal: requestOptions.signal,
      });
    } catch (error) {
      if (isAbortError(error) || requestOptions.signal?.aborted) {
        throw new ApiClientError('aborted', 'API request was cancelled.');
      }
      throw new ApiClientError('network', 'Could not reach the Backend API.');
    }

    let body: unknown;
    try {
      body = await response.json();
    } catch {
      if (!response.ok) {
        throw new ApiClientError('http', `Backend API returned HTTP ${response.status}.`, response.status, 'HTTP_ERROR');
      }
      throw new ApiClientError('response', 'Backend API returned invalid JSON.', response.status, 'INVALID_JSON');
    }

    if (!response.ok) {
      const apiError = errorFromEnvelope(body);
      throw new ApiClientError(
        'http',
        apiError?.message ?? `Backend API returned HTTP ${response.status}.`,
        response.status,
        apiError?.code ?? 'HTTP_ERROR'
      );
    }

    if (!isRecord(body) || body.success !== true || !('data' in body)) {
      throw new ApiClientError('response', 'Backend API returned an unexpected response envelope.', response.status, 'INVALID_ENVELOPE');
    }

    return body as unknown as ApiSuccessEnvelope<T>;
  }

  return {
    getHealth: (requestOptions?: ApiRequestOptions) => get<HealthApiData>('/health', {}, requestOptions),
    getCategories: (requestOptions?: ApiRequestOptions) => get<CategoriesApiResponse['data']>('/categories', {}, requestOptions),
    getPosts: (params: PostsQueryParams = {}, requestOptions?: ApiRequestOptions) =>
      get<PostsApiResponse['data']>('/posts', params, requestOptions) as Promise<PostsApiResponse>,
    getDashboard: (params: { startDate?: string; endDate?: string } = {}, requestOptions?: ApiRequestOptions) =>
      get<DashboardApiResponse['data']>('/dashboard', params, requestOptions) as Promise<DashboardApiResponse>,
    getTopics: (params: TopicsQueryParams = {}, requestOptions?: ApiRequestOptions) =>
      get<TopicsApiResponse['data']>('/topics', params, requestOptions) as Promise<TopicsApiResponse>,
    getReports: (params: ReportsQueryParams = {}, requestOptions?: ApiRequestOptions) =>
      get<ReportsApiResponse['data']>('/reports', params, requestOptions) as Promise<ReportsApiResponse>,
  };
}

const apiClient = createApiClient();

export const getHealth = apiClient.getHealth;
export const getCategories = apiClient.getCategories;
export const getPosts = apiClient.getPosts;
export const getDashboard = apiClient.getDashboard;
export const getTopics = apiClient.getTopics;
export const getReports = apiClient.getReports;
