import { TARGET_FACEBOOK_PAGE_ID } from '../sync/syncConfig.js';
import {
  createMetaGraphClient,
  GraphClientError,
  READ_ONLY_PROBE_LIMIT,
  type GraphClientConfig,
  type GraphReadOnlyProbeResult,
} from './graphClient.js';

export const READ_ONLY_PROBE_GRAPH_VERSION = 'v27.0';
export const READ_ONLY_PROBE_APP_SECRET_ENV = 'META_PROBE_REQUIRE_APP_SECRET';

export type ReadOnlyProbePreconditionCode =
  | 'TRACKED_FACEBOOK_PAGE_ID_INVALID'
  | 'META_GRAPH_API_VERSION_INVALID'
  | 'META_GRAPH_API_VERSION_UNSUPPORTED'
  | 'META_PAGE_ACCESS_TOKEN_INVALID'
  | 'VITE_META_PAGE_ACCESS_TOKEN_FORBIDDEN'
  | 'APP_SECRET_PROOF_REQUIRED'
  | 'APP_SECRET_SETTING_UNCONFIRMED';

export class ReadOnlyProbePreconditionError extends Error {
  readonly code: ReadOnlyProbePreconditionCode;

  constructor(code: ReadOnlyProbePreconditionCode) {
    super(code);
    this.name = 'ReadOnlyProbePreconditionError';
    this.code = code;
  }
}

export interface ReadOnlyProbeConfig {
  pageId: string;
  graphApiVersion: string;
  pageAccessToken: string;
}

export interface ReadOnlyProbeGraphClient {
  fetchReadOnlyProbePage(signal?: AbortSignal): Promise<GraphReadOnlyProbeResult>;
}

export type ReadOnlyProbeEnvironment = Readonly<Record<string, string | undefined>>;

export interface ReadOnlyMetaProbeSummary {
  status: 'success' | 'failed';
  httpStatus: number | null;
  returnedCount: number;
  requiredFieldsPresent: boolean;
  metaErrorCode?: number;
  errorCode?: string;
}

export interface RunReadOnlyMetaProbeOptions {
  environment?: ReadOnlyProbeEnvironment;
  createClient?: (config: ReadOnlyProbeConfig) => ReadOnlyProbeGraphClient;
  writeLine?: (line: string) => void;
  signal?: AbortSignal;
}

/**
 * Loads only server-side probe configuration. The explicit Require App Secret
 * attestation fails closed because this client has no appsecret_proof support.
 */
export function loadReadOnlyProbeConfig(environment: ReadOnlyProbeEnvironment = process.env): ReadOnlyProbeConfig {
  const pageId = environment.TRACKED_FACEBOOK_PAGE_ID?.trim() ?? '';
  if (pageId !== TARGET_FACEBOOK_PAGE_ID) {
    throw new ReadOnlyProbePreconditionError('TRACKED_FACEBOOK_PAGE_ID_INVALID');
  }

  const graphApiVersion = environment.META_GRAPH_API_VERSION?.trim() ?? '';
  if (!/^v\d+\.\d+$/.test(graphApiVersion)) {
    throw new ReadOnlyProbePreconditionError('META_GRAPH_API_VERSION_INVALID');
  }
  if (graphApiVersion !== READ_ONLY_PROBE_GRAPH_VERSION) {
    throw new ReadOnlyProbePreconditionError('META_GRAPH_API_VERSION_UNSUPPORTED');
  }

  const pageAccessToken = environment.META_PAGE_ACCESS_TOKEN?.trim() ?? '';
  if (!pageAccessToken || /\s/.test(pageAccessToken)) {
    throw new ReadOnlyProbePreconditionError('META_PAGE_ACCESS_TOKEN_INVALID');
  }
  if (environment.VITE_META_PAGE_ACCESS_TOKEN?.trim()) {
    throw new ReadOnlyProbePreconditionError('VITE_META_PAGE_ACCESS_TOKEN_FORBIDDEN');
  }

  const appSecretRequired = environment[READ_ONLY_PROBE_APP_SECRET_ENV]?.trim().toLowerCase();
  if (appSecretRequired === 'true') {
    throw new ReadOnlyProbePreconditionError('APP_SECRET_PROOF_REQUIRED');
  }
  if (appSecretRequired !== 'false') {
    throw new ReadOnlyProbePreconditionError('APP_SECRET_SETTING_UNCONFIRMED');
  }

  return { pageId, graphApiVersion, pageAccessToken };
}

function createDefaultReadOnlyProbeClient(config: ReadOnlyProbeConfig): ReadOnlyProbeGraphClient {
  const graphConfig: GraphClientConfig = {
    pageId: config.pageId,
    graphApiVersion: config.graphApiVersion,
    pageAccessToken: config.pageAccessToken,
    pageSize: READ_ONLY_PROBE_LIMIT,
    maxPages: 1,
    retryCount: 0,
  };
  return createMetaGraphClient(graphConfig);
}

function safeHttpStatus(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 100 && value <= 599
    ? value
    : null;
}

function safeMetaCode(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function hasRequiredFields(post: unknown): boolean {
  if (typeof post !== 'object' || post === null || Array.isArray(post)) return false;
  const candidate = post as Record<string, unknown>;
  return (
    typeof candidate.id === 'string' &&
    candidate.id.length > 0 &&
    typeof candidate.created_time === 'string' &&
    candidate.created_time.length > 0
  );
}

function failureSummary(
  errorCode: string | undefined,
  httpStatus: number | null = null,
  metaErrorCode: number | null = null
): ReadOnlyMetaProbeSummary {
  return {
    status: 'failed',
    httpStatus,
    returnedCount: 0,
    requiredFieldsPresent: false,
    ...(metaErrorCode === null ? {} : { metaErrorCode }),
    ...(errorCode ? { errorCode } : {}),
  };
}

/** Runs a single isolated read-only probe and emits only an allowlisted JSON summary. */
export async function runReadOnlyMetaProbe(options: RunReadOnlyMetaProbeOptions = {}): Promise<number> {
  const writeLine = options.writeLine ?? ((line: string) => console.info(line));
  let summary: ReadOnlyMetaProbeSummary = failureSummary('PROBE_FAILED');
  let exitCode = 1;

  try {
    const config = loadReadOnlyProbeConfig(options.environment ?? process.env);
    const client = (options.createClient ?? createDefaultReadOnlyProbeClient)(config);
    const result = await client.fetchReadOnlyProbePage(options.signal);
    if (typeof result !== 'object' || result === null || !Array.isArray(result.posts)) {
      throw new Error('Invalid probe client result.');
    }
    const httpStatus = safeHttpStatus(result.httpStatus);
    if (httpStatus === null) {
      throw new Error('Invalid probe client status.');
    }

    const returnedCount = result.posts.length;
    const requiredFieldsPresent = returnedCount > 0 && result.posts.every(hasRequiredFields);
    summary = {
      status: 'success',
      httpStatus,
      returnedCount,
      requiredFieldsPresent,
    };
    exitCode = 0;
  } catch (error) {
    if (error instanceof ReadOnlyProbePreconditionError) {
      summary = failureSummary(error.code);
    } else if (error instanceof GraphClientError) {
      const metaErrorCode = safeMetaCode(error.details?.metaCode);
      summary = failureSummary(
        metaErrorCode === null ? 'META_GRAPH_REQUEST_FAILED' : undefined,
        safeHttpStatus(error.details?.httpStatus),
        metaErrorCode
      );
    } else {
      summary = failureSummary('PROBE_FAILED');
    }
  }

  try {
    writeLine(JSON.stringify(summary));
  } catch {
    return 1;
  }
  return exitCode;
}
