import { isAbsolute } from 'node:path';

export const TARGET_FACEBOOK_PAGE_ID = '472557406152242';
export const SYNC_DEFAULTS = Object.freeze({
  pageSize: 50,
  maxPages: 5,
  retryCount: 2,
});

export interface SyncConfig {
  pageId: string;
  graphApiVersion: string;
  pageAccessToken: string;
  pageSize: number;
  maxPages: number;
  retryCount: number;
  checkpointPath: string;
}

export type SyncEnvironment = Readonly<Record<string, string | undefined>>;

function requiredValue(environment: SyncEnvironment, key: string): string {
  const value = environment[key]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${key}`);
  return value;
}

function boundedInteger(
  environment: SyncEnvironment,
  key: string,
  fallback: number,
  minimum: number,
  maximum: number
): number {
  const raw = environment[key]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${key} must be an integer from ${minimum} to ${maximum}.`);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${key} must be an integer from ${minimum} to ${maximum}.`);
  }
  return value;
}

/** Loads and validates server-side ingestion configuration without logging values. */
export function loadSyncConfig(environment: SyncEnvironment = process.env): SyncConfig {
  const pageId = requiredValue(environment, 'TRACKED_FACEBOOK_PAGE_ID');
  if (!/^\d+$/.test(pageId) || pageId !== TARGET_FACEBOOK_PAGE_ID) {
    throw new Error('TRACKED_FACEBOOK_PAGE_ID does not match the configured target Page.');
  }

  const graphApiVersion = requiredValue(environment, 'META_GRAPH_API_VERSION');
  if (!/^v\d+\.\d+$/.test(graphApiVersion)) {
    throw new Error('META_GRAPH_API_VERSION must use the vN.N format.');
  }

  const pageAccessToken = requiredValue(environment, 'META_PAGE_ACCESS_TOKEN');
  if (/\s/.test(pageAccessToken)) {
    throw new Error('META_PAGE_ACCESS_TOKEN has an invalid format; token value hidden.');
  }

  if (environment.VITE_META_PAGE_ACCESS_TOKEN?.trim()) {
    throw new Error('Meta Page token must use server-only META_PAGE_ACCESS_TOKEN, not a VITE variable.');
  }

  const pageSize = boundedInteger(environment, 'META_SYNC_PAGE_SIZE', SYNC_DEFAULTS.pageSize, 1, 100);
  const maxPages = boundedInteger(environment, 'META_SYNC_MAX_PAGES', SYNC_DEFAULTS.maxPages, 1, 100);
  const retryCount = boundedInteger(environment, 'META_SYNC_RETRY_COUNT', SYNC_DEFAULTS.retryCount, 0, 5);
  const checkpointPath = requiredValue(environment, 'META_SYNC_CHECKPOINT_PATH');
  if (!isAbsolute(checkpointPath)) {
    throw new Error('META_SYNC_CHECKPOINT_PATH must be an absolute local path.');
  }

  return {
    pageId,
    graphApiVersion,
    pageAccessToken,
    pageSize,
    maxPages,
    retryCount,
    checkpointPath,
  };
}
