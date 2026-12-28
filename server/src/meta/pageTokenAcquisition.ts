import { randomBytes } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { TARGET_FACEBOOK_PAGE_ID } from '../sync/syncConfig.js';
import { readHiddenLine } from './hiddenInput.js';
import {
  exchangeShortLivedToken,
  loadTokenExchangeConfig,
  TokenExchangeError,
  type TokenExchangeEnvironment,
} from './tokenExchange.js';

export const META_PAGE_ACCESS_TOKEN_ENV = 'META_PAGE_ACCESS_TOKEN';
export const TARGET_PAGE_ID = TARGET_FACEBOOK_PAGE_ID;

const GRAPH_HOST = 'graph.facebook.com';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TOKEN_LENGTH = 8_192;
const MAX_FBTRACE_ID_LENGTH = 128;
const FBTRACE_ID_PATTERN = /^[A-Za-z0-9+/=_-]+$/;
const MAX_ACCOUNT_PAGES = 50;
const MAX_CURSOR_LENGTH = 2_048;
const DEFAULT_ENV_PATH = resolve(dirname(fileURLToPath(import.meta.url)), '../../.env');

export type PageTokenAcquisitionErrorCode =
  | 'SHORT_LIVED_TOKEN_PROMPT_FAILED'
  | 'SHORT_LIVED_TOKEN_INVALID'
  | 'META_ACCOUNTS_NETWORK_ERROR'
  | 'META_ACCOUNTS_REDIRECT_REJECTED'
  | 'META_ACCOUNTS_REQUEST_FAILED'
  | 'META_ACCOUNTS_INVALID_RESPONSE'
  | 'META_ACCOUNTS_INVALID_PAGING'
  | 'PAGE_NOT_FOUND'
  | 'PAGE_MATCH_NOT_UNIQUE'
  | 'PAGE_ACCESS_TOKEN_INVALID'
  | 'ENV_FILE_MISSING'
  | 'ENV_FILE_INVALID'
  | 'ENV_TARGET_KEY_DUPLICATE'
  | 'ENV_VALUE_INVALID'
  | 'ENV_WRITE_FAILED'
  | 'PAGE_TOKEN_ACQUISITION_FAILED';

export interface PageTokenAcquisitionErrorDetails {
  httpStatus?: number | null;
  metaErrorCode?: number | null;
  metaErrorSubcode?: number | null;
  metaFbTraceId?: string | null;
}

export class PageTokenAcquisitionError extends Error {
  readonly code: PageTokenAcquisitionErrorCode;
  readonly httpStatus: number | null;
  readonly metaErrorCode: number | null;
  readonly metaErrorSubcode: number | null;
  readonly metaFbTraceId: string | null;

  constructor(code: PageTokenAcquisitionErrorCode, details: PageTokenAcquisitionErrorDetails = {}) {
    super(code);
    this.name = 'PageTokenAcquisitionError';
    this.code = code;
    this.httpStatus = safeHttpStatus(details.httpStatus);
    this.metaErrorCode = safeIntegerCode(details.metaErrorCode);
    this.metaErrorSubcode = safeIntegerCode(details.metaErrorSubcode);
    this.metaFbTraceId = safeFbTraceId(details.metaFbTraceId);
  }
}

export interface PageTokenAcquisitionSummary {
  status: 'success' | 'failed';
  pageMatched?: boolean;
  pageTokenSaved?: boolean;
  envVariable?: string;
  errorCode?: string;
  httpStatus?: number;
  metaErrorCode?: number;
  metaErrorSubcode?: number;
  metaFbTraceId?: string;
}

export interface RunPageTokenAcquisitionCliOptions {
  environment?: TokenExchangeEnvironment;
  envFilePath?: string;
  readShortLivedToken?: () => Promise<string>;
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
  maxAccountPages?: number;
  writeLine?: (line: string) => void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function safeHttpStatus(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 100 && value <= 599
    ? value
    : null;
}

function safeIntegerCode(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null;
}

function safeFbTraceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_FBTRACE_ID_LENGTH) return null;
  if (!FBTRACE_ID_PATTERN.test(value)) return null;
  return value;
}

function safeMetaErrorCode(payload: unknown): number | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;
  return safeIntegerCode(payload.error.code);
}

function safeMetaErrorSubcode(payload: unknown): number | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;
  return safeIntegerCode(payload.error.error_subcode);
}

function safeMetaFbTraceId(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;
  return safeFbTraceId(payload.error.fbtrace_id);
}

function hasMetaError(payload: unknown): boolean {
  return isRecord(payload) && payload.error !== undefined && payload.error !== null;
}

function isValidPageAccessToken(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_TOKEN_LENGTH &&
    /^[\x21-\x7E]+$/.test(value) &&
    !/["'`#\\]/.test(value)
  );
}

function isValidShortLivedToken(value: string): boolean {
  return value.length > 0 && value.length <= MAX_TOKEN_LENGTH && !/\s/.test(value);
}

function isValidCursor(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= MAX_CURSOR_LENGTH &&
    !/[\s\u0000-\u001f\u007f]/.test(value)
  );
}

function isErrnoCode(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && 'code' in error &&
    (error as { code?: unknown }).code === code;
}

function buildAccountsUrl(graphApiVersion: string, after?: string): URL {
  const url = new URL(`https://${GRAPH_HOST}/${graphApiVersion}/me/accounts`);
  url.searchParams.set('fields', 'id,access_token');
  url.searchParams.set('limit', '100');
  if (after !== undefined) url.searchParams.set('after', after);
  return url;
}

function nextAccountsCursor(paging: unknown): string | null {
  if (paging === undefined || paging === null) return null;
  if (!isRecord(paging)) {
    throw new PageTokenAcquisitionError('META_ACCOUNTS_INVALID_PAGING');
  }
  const next = paging.next;
  if (next === undefined || next === null || next === '') return null;
  if (typeof next !== 'string') {
    throw new PageTokenAcquisitionError('META_ACCOUNTS_INVALID_PAGING');
  }
  if (!isRecord(paging.cursors) || !isValidCursor(paging.cursors.after)) {
    throw new PageTokenAcquisitionError('META_ACCOUNTS_INVALID_PAGING');
  }
  return paging.cursors.after;
}

async function fetchAccountsPage(
  url: URL,
  longLivedUserToken: string,
  fetchImpl: typeof fetch,
  timeoutMs: number
): Promise<Record<string, unknown>> {
  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        accept: 'application/json',
        authorization: `Bearer ${longLivedUserToken}`,
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new PageTokenAcquisitionError('META_ACCOUNTS_NETWORK_ERROR');
  }

  if (response.status >= 300 && response.status < 400) {
    throw new PageTokenAcquisitionError('META_ACCOUNTS_REDIRECT_REJECTED', {
      httpStatus: response.status,
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new PageTokenAcquisitionError(
      response.ok ? 'META_ACCOUNTS_INVALID_RESPONSE' : 'META_ACCOUNTS_REQUEST_FAILED',
      { httpStatus: response.status }
    );
  }

  const details: PageTokenAcquisitionErrorDetails = {
    httpStatus: response.status,
    metaErrorCode: safeMetaErrorCode(payload),
    metaErrorSubcode: safeMetaErrorSubcode(payload),
    metaFbTraceId: safeMetaFbTraceId(payload),
  };
  if (!response.ok || hasMetaError(payload)) {
    throw new PageTokenAcquisitionError('META_ACCOUNTS_REQUEST_FAILED', details);
  }
  if (!isRecord(payload) || !Array.isArray(payload.data)) {
    throw new PageTokenAcquisitionError('META_ACCOUNTS_INVALID_RESPONSE', {
      httpStatus: response.status,
    });
  }
  return payload;
}

async function findTargetPageAccessToken(
  graphApiVersion: string,
  longLivedUserToken: string,
  options: { fetchImpl: typeof fetch; timeoutMs: number; maxAccountPages: number }
): Promise<string> {
  const maxPages = options.maxAccountPages;
  let after: string | undefined;
  let pageAccessToken: string | null = null;
  let matchCount = 0;
  const seenCursors = new Set<string>();

  for (let pageIndex = 0; pageIndex < maxPages; pageIndex += 1) {
    const url = buildAccountsUrl(graphApiVersion, after);
    const payload = await fetchAccountsPage(url, longLivedUserToken, options.fetchImpl, options.timeoutMs);
    const data = payload.data;
    if (!Array.isArray(data)) {
      throw new PageTokenAcquisitionError('META_ACCOUNTS_INVALID_RESPONSE');
    }

    for (const item of data) {
      if (!isRecord(item) || typeof item.id !== 'string' || item.id.length === 0) {
        throw new PageTokenAcquisitionError('META_ACCOUNTS_INVALID_RESPONSE');
      }
      if (item.id !== TARGET_FACEBOOK_PAGE_ID) continue;

      matchCount += 1;
      if (matchCount > 1) {
        throw new PageTokenAcquisitionError('PAGE_MATCH_NOT_UNIQUE');
      }
      if (!isValidPageAccessToken(item.access_token)) {
        throw new PageTokenAcquisitionError('PAGE_ACCESS_TOKEN_INVALID');
      }
      pageAccessToken = item.access_token;
    }

    const cursor = nextAccountsCursor(payload.paging);
    if (cursor === null) break;
    if (pageIndex + 1 >= maxPages) {
      throw new PageTokenAcquisitionError('META_ACCOUNTS_INVALID_PAGING');
    }
    if (seenCursors.has(cursor)) {
      throw new PageTokenAcquisitionError('META_ACCOUNTS_INVALID_PAGING');
    }
    seenCursors.add(cursor);
    after = cursor;
  }

  if (matchCount === 0) {
    throw new PageTokenAcquisitionError('PAGE_NOT_FOUND');
  }
  if (pageAccessToken === null) {
    throw new PageTokenAcquisitionError('PAGE_ACCESS_TOKEN_INVALID');
  }
  return pageAccessToken;
}

/**
 * Atomically replaces or appends META_PAGE_ACCESS_TOKEN in an existing env file
 * while preserving every other line and the file's line-ending style.
 */
export async function updateMetaPageAccessTokenAtomic(
  envFilePath: string,
  pageAccessToken: string
): Promise<void> {
  if (!isValidPageAccessToken(pageAccessToken)) {
    throw new PageTokenAcquisitionError('ENV_VALUE_INVALID');
  }

  let stats: Stats;
  try {
    stats = await lstat(envFilePath);
  } catch (error) {
    if (isErrnoCode(error, 'ENOENT')) {
      throw new PageTokenAcquisitionError('ENV_FILE_MISSING');
    }
    throw new PageTokenAcquisitionError('ENV_WRITE_FAILED');
  }
  if (stats.isSymbolicLink() || !stats.isFile()) {
    throw new PageTokenAcquisitionError('ENV_FILE_INVALID');
  }

  let content: string;
  try {
    content = await readFile(envFilePath, 'utf8');
  } catch {
    throw new PageTokenAcquisitionError('ENV_WRITE_FAILED');
  }

  const parts = content.split(/(\r\n|\n|\r)/);
  const targetLinePattern = /^\s*META_PAGE_ACCESS_TOKEN\s*=/;
  let matches = 0;

  for (let index = 0; index < parts.length; index += 2) {
    if (!targetLinePattern.test(parts[index])) continue;
    matches += 1;
    if (matches > 1) {
      throw new PageTokenAcquisitionError('ENV_TARGET_KEY_DUPLICATE');
    }
    parts[index] = parts[index].replace(
      /^(\s*)META_PAGE_ACCESS_TOKEN\s*=.*$/,
      `$1META_PAGE_ACCESS_TOKEN=${pageAccessToken}`
    );
  }

  let updated = parts.join('');
  if (matches === 0) {
    const eol = content.includes('\r\n')
      ? '\r\n'
      : content.includes('\n')
        ? '\n'
        : content.includes('\r')
          ? '\r'
          : '\n';
    if (content.length === 0) {
      updated = `META_PAGE_ACCESS_TOKEN=${pageAccessToken}${eol}`;
    } else if (content.endsWith('\r\n') || content.endsWith('\n') || content.endsWith('\r')) {
      updated = `${content}META_PAGE_ACCESS_TOKEN=${pageAccessToken}${eol}`;
    } else {
      updated = `${content}${eol}META_PAGE_ACCESS_TOKEN=${pageAccessToken}`;
    }
  }

  const tempPath = join(
    dirname(envFilePath),
    `.${basename(envFilePath)}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`
  );
  let tempCreated = false;
  try {
    const handle = await open(tempPath, 'wx', 0o600);
    tempCreated = true;
    try {
      await handle.writeFile(updated, 'utf8');
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(tempPath, envFilePath);
    tempCreated = false;
  } catch {
    throw new PageTokenAcquisitionError('ENV_WRITE_FAILED');
  } finally {
    if (tempCreated) {
      try {
        await unlink(tempPath);
      } catch {
        // Ignore temp cleanup failures; the original file remains untouched.
      }
    }
  }
}

function failureSummary(error: unknown): PageTokenAcquisitionSummary {
  if (error instanceof TokenExchangeError) {
    const summary: PageTokenAcquisitionSummary = {
      status: 'failed',
      errorCode: error.code,
    };
    if (error.httpStatus !== null) summary.httpStatus = error.httpStatus;
    if (error.metaErrorCode !== null) summary.metaErrorCode = error.metaErrorCode;
    if (error.metaErrorSubcode !== null) summary.metaErrorSubcode = error.metaErrorSubcode;
    if (error.metaFbTraceId !== null) summary.metaFbTraceId = error.metaFbTraceId;
    return summary;
  }
  if (error instanceof PageTokenAcquisitionError) {
    const summary: PageTokenAcquisitionSummary = {
      status: 'failed',
      errorCode: error.code,
    };
    if (error.httpStatus !== null) summary.httpStatus = error.httpStatus;
    if (error.metaErrorCode !== null) summary.metaErrorCode = error.metaErrorCode;
    if (error.metaErrorSubcode !== null) summary.metaErrorSubcode = error.metaErrorSubcode;
    if (error.metaFbTraceId !== null) summary.metaFbTraceId = error.metaFbTraceId;
    return summary;
  }
  return { status: 'failed', errorCode: 'PAGE_TOKEN_ACQUISITION_FAILED' };
}

/** Acquires the target Page token and atomically saves it under META_PAGE_ACCESS_TOKEN. */
export async function runPageTokenAcquisitionCli(
  options: RunPageTokenAcquisitionCliOptions = {}
): Promise<number> {
  const writeLine = options.writeLine ?? ((line: string) => console.info(line));
  const envFilePath = options.envFilePath ?? DEFAULT_ENV_PATH;
  let summary: PageTokenAcquisitionSummary = {
    status: 'failed',
    errorCode: 'PAGE_TOKEN_ACQUISITION_FAILED',
  };
  let exitCode = 1;

  try {
    const config = loadTokenExchangeConfig(options.environment ?? process.env);

    let shortLivedToken: string;
    try {
      const readShortLivedToken = options.readShortLivedToken ?? (() =>
        readHiddenLine('Short-lived User Access Token (input hidden): '));
      shortLivedToken = (await readShortLivedToken()).trim();
    } catch {
      throw new PageTokenAcquisitionError('SHORT_LIVED_TOKEN_PROMPT_FAILED');
    }
    if (!isValidShortLivedToken(shortLivedToken)) {
      throw new PageTokenAcquisitionError('SHORT_LIVED_TOKEN_INVALID');
    }

    const exchangeResult = await exchangeShortLivedToken(config, shortLivedToken, {
      fetchImpl: options.fetchImpl,
      now: options.now,
      timeoutMs: options.timeoutMs,
    });

    const timeoutMs = Number.isSafeInteger(options.timeoutMs) && (options.timeoutMs as number) > 0
      ? (options.timeoutMs as number)
      : DEFAULT_TIMEOUT_MS;
    const maxAccountPages = Number.isSafeInteger(options.maxAccountPages) &&
      (options.maxAccountPages as number) > 0
      ? Math.min(options.maxAccountPages as number, MAX_ACCOUNT_PAGES)
      : MAX_ACCOUNT_PAGES;

    const pageAccessToken = await findTargetPageAccessToken(
      config.graphApiVersion,
      exchangeResult.accessToken,
      {
        fetchImpl: options.fetchImpl ?? fetch,
        timeoutMs,
        maxAccountPages,
      }
    );

    await updateMetaPageAccessTokenAtomic(envFilePath, pageAccessToken);

    summary = {
      status: 'success',
      pageMatched: true,
      pageTokenSaved: true,
      envVariable: META_PAGE_ACCESS_TOKEN_ENV,
    };
    exitCode = 0;
  } catch (error) {
    summary = failureSummary(error);
  }

  try {
    writeLine(JSON.stringify(summary));
  } catch {
    return 1;
  }
  return exitCode;
}
