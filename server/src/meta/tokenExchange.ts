import { readHiddenLine } from './hiddenInput.js';

export const META_APP_ID_ENV = 'META_APP_ID';
export const META_APP_SECRET_ENV = 'META_APP_SECRET';
export const META_GRAPH_VERSION_ENV = 'META_GRAPH_API_VERSION';

const GRAPH_HOST = 'graph.facebook.com';
const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_SECRET_LENGTH = 512;
const MAX_TOKEN_LENGTH = 8_192;
const MAX_FBTRACE_ID_LENGTH = 128;
const FBTRACE_ID_PATTERN = /^[A-Za-z0-9+/=_-]+$/;

export type TokenExchangeEnvironment = Readonly<Record<string, string | undefined>>;

export interface TokenExchangeConfig {
  appId: string;
  appSecret: string;
  graphApiVersion: string;
}

export interface TokenExchangeResult {
  accessToken: string;
  expiresInSeconds: number;
  expiresAt: string;
}

export type TokenExchangeErrorCode =
  | 'META_APP_ID_MISSING'
  | 'META_APP_ID_INVALID'
  | 'META_APP_SECRET_MISSING'
  | 'META_APP_SECRET_INVALID'
  | 'META_GRAPH_API_VERSION_MISSING'
  | 'META_GRAPH_API_VERSION_INVALID'
  | 'SHORT_LIVED_TOKEN_PROMPT_FAILED'
  | 'SHORT_LIVED_TOKEN_INVALID'
  | 'META_TOKEN_EXCHANGE_NETWORK_ERROR'
  | 'META_TOKEN_EXCHANGE_REDIRECT_REJECTED'
  | 'META_TOKEN_EXCHANGE_FAILED'
  | 'META_TOKEN_EXCHANGE_INVALID_RESPONSE'
  | 'TOKEN_EXCHANGE_FAILED';

export interface TokenExchangeErrorDetails {
  httpStatus?: number | null;
  metaErrorCode?: number | null;
  metaErrorSubcode?: number | null;
  metaFbTraceId?: string | null;
}

export class TokenExchangeError extends Error {
  readonly code: TokenExchangeErrorCode;
  readonly httpStatus: number | null;
  readonly metaErrorCode: number | null;
  readonly metaErrorSubcode: number | null;
  readonly metaFbTraceId: string | null;

  constructor(code: TokenExchangeErrorCode, details: TokenExchangeErrorDetails = {}) {
    super(code);
    this.name = 'TokenExchangeError';
    this.code = code;
    this.httpStatus = safeHttpStatus(details.httpStatus);
    this.metaErrorCode = safeIntegerCode(details.metaErrorCode);
    this.metaErrorSubcode = safeIntegerCode(details.metaErrorSubcode);
    this.metaFbTraceId = safeFbTraceId(details.metaFbTraceId);
  }
}

export interface TokenExchangeOptions {
  fetchImpl?: typeof fetch;
  now?: () => number;
  timeoutMs?: number;
}

export interface TokenExchangeSummary {
  status: 'success' | 'failed';
  expiresInSeconds?: number;
  expiresAt?: string;
  errorCode?: TokenExchangeErrorCode;
  httpStatus?: number;
  metaErrorCode?: number;
  metaErrorSubcode?: number;
  metaFbTraceId?: string;
}

export interface RunTokenExchangeCliOptions {
  environment?: TokenExchangeEnvironment;
  readShortLivedToken?: () => Promise<string>;
  fetchImpl?: typeof fetch;
  now?: () => number;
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

function safeMetaErrorCode(payload: unknown): number | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;
  return safeIntegerCode(payload.error.code);
}

function safeMetaErrorSubcode(payload: unknown): number | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;
  return safeIntegerCode(payload.error.error_subcode);
}

function safeFbTraceId(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > MAX_FBTRACE_ID_LENGTH) return null;
  if (!FBTRACE_ID_PATTERN.test(value)) return null;
  return value;
}

function safeMetaFbTraceId(payload: unknown): string | null {
  if (!isRecord(payload) || !isRecord(payload.error)) return null;
  return safeFbTraceId(payload.error.fbtrace_id);
}

function hasMetaError(payload: unknown): boolean {
  return isRecord(payload) && payload.error !== undefined && payload.error !== null;
}

function parseExpiresInSeconds(value: unknown): number | null {
  let seconds: number;
  if (typeof value === 'number') {
    seconds = value;
  } else if (typeof value === 'string' && /^\d+$/.test(value)) {
    seconds = Number(value);
  } else {
    return null;
  }
  return Number.isSafeInteger(seconds) && seconds > 0 ? seconds : null;
}

/** Loads only the server-side app credentials needed for the OAuth token exchange. */
export function loadTokenExchangeConfig(environment: TokenExchangeEnvironment = process.env): TokenExchangeConfig {
  const appId = environment[META_APP_ID_ENV]?.trim() ?? '';
  if (!appId) throw new TokenExchangeError('META_APP_ID_MISSING');
  if (!/^\d{1,32}$/.test(appId)) throw new TokenExchangeError('META_APP_ID_INVALID');

  const appSecret = environment[META_APP_SECRET_ENV]?.trim() ?? '';
  if (!appSecret) throw new TokenExchangeError('META_APP_SECRET_MISSING');
  if (/\s/.test(appSecret) || appSecret.length > MAX_SECRET_LENGTH) {
    throw new TokenExchangeError('META_APP_SECRET_INVALID');
  }

  const graphApiVersion = environment[META_GRAPH_VERSION_ENV]?.trim() ?? '';
  if (!graphApiVersion) throw new TokenExchangeError('META_GRAPH_API_VERSION_MISSING');
  if (!/^v\d+\.\d+$/.test(graphApiVersion) || graphApiVersion.length > 16) {
    throw new TokenExchangeError('META_GRAPH_API_VERSION_INVALID');
  }

  return { appId, appSecret, graphApiVersion };
}

function buildExchangeUrl(
  config: TokenExchangeConfig,
  shortLivedToken: string
): URL {
  const url = new URL(`https://${GRAPH_HOST}/${config.graphApiVersion}/oauth/access_token`);
  url.searchParams.set('grant_type', 'fb_exchange_token');
  url.searchParams.set('client_id', config.appId);
  url.searchParams.set('client_secret', config.appSecret);
  url.searchParams.set('fb_exchange_token', shortLivedToken);
  return url;
}

/**
 * Exchanges a short-lived user access token at the Meta OAuth endpoint.
 * The returned token stays in memory only; callers must never print or persist it here.
 */
export async function exchangeShortLivedToken(
  config: TokenExchangeConfig,
  shortLivedToken: string,
  options: TokenExchangeOptions = {}
): Promise<TokenExchangeResult> {
  const trimmedShortToken = shortLivedToken.trim();
  if (!trimmedShortToken || trimmedShortToken.length > MAX_TOKEN_LENGTH || /\s/.test(trimmedShortToken)) {
    throw new TokenExchangeError('SHORT_LIVED_TOKEN_INVALID');
  }

  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = Number.isSafeInteger(options.timeoutMs) && (options.timeoutMs as number) > 0
    ? (options.timeoutMs as number)
    : DEFAULT_TIMEOUT_MS;
  const url = buildExchangeUrl(config, trimmedShortToken);

  let response: Response;
  try {
    response = await fetchImpl(url, {
      method: 'GET',
      redirect: 'manual',
      headers: {
        accept: 'application/json',
      },
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new TokenExchangeError('META_TOKEN_EXCHANGE_NETWORK_ERROR');
  }

  if (response.status >= 300 && response.status < 400) {
    throw new TokenExchangeError('META_TOKEN_EXCHANGE_REDIRECT_REJECTED', {
      httpStatus: response.status,
    });
  }

  let payload: unknown;
  try {
    payload = await response.json();
  } catch {
    throw new TokenExchangeError(
      response.ok ? 'META_TOKEN_EXCHANGE_INVALID_RESPONSE' : 'META_TOKEN_EXCHANGE_FAILED',
      { httpStatus: response.status }
    );
  }

  const metaErrorCode = safeMetaErrorCode(payload);
  const metaErrorSubcode = safeMetaErrorSubcode(payload);
  const metaFbTraceId = safeMetaFbTraceId(payload);
  if (!response.ok || hasMetaError(payload)) {
    throw new TokenExchangeError('META_TOKEN_EXCHANGE_FAILED', {
      httpStatus: response.status,
      metaErrorCode,
      metaErrorSubcode,
      metaFbTraceId,
    });
  }

  if (!isRecord(payload)) {
    throw new TokenExchangeError('META_TOKEN_EXCHANGE_INVALID_RESPONSE', {
      httpStatus: response.status,
    });
  }

  const accessToken = payload.access_token;
  if (
    typeof accessToken !== 'string' ||
    !accessToken ||
    accessToken.length > MAX_TOKEN_LENGTH ||
    /\s/.test(accessToken)
  ) {
    throw new TokenExchangeError('META_TOKEN_EXCHANGE_INVALID_RESPONSE', {
      httpStatus: response.status,
    });
  }

  const expiresInSeconds = parseExpiresInSeconds(payload.expires_in);
  if (expiresInSeconds === null) {
    throw new TokenExchangeError('META_TOKEN_EXCHANGE_INVALID_RESPONSE', {
      httpStatus: response.status,
    });
  }

  const nowMs = options.now?.() ?? Date.now();
  const expiresAtMs = nowMs + expiresInSeconds * 1000;
  if (!Number.isSafeInteger(nowMs) || !Number.isFinite(expiresAtMs)) {
    throw new TokenExchangeError('META_TOKEN_EXCHANGE_INVALID_RESPONSE', {
      httpStatus: response.status,
    });
  }

  let expiresAt: string;
  try {
    expiresAt = new Date(expiresAtMs).toISOString();
  } catch {
    throw new TokenExchangeError('META_TOKEN_EXCHANGE_INVALID_RESPONSE', {
      httpStatus: response.status,
    });
  }

  return { accessToken, expiresInSeconds, expiresAt };
}

function failureSummary(error: unknown): TokenExchangeSummary {
  if (!(error instanceof TokenExchangeError)) {
    return { status: 'failed', errorCode: 'TOKEN_EXCHANGE_FAILED' };
  }
  const summary: TokenExchangeSummary = {
    status: 'failed',
    errorCode: error.code,
  };
  if (error.httpStatus !== null) summary.httpStatus = error.httpStatus;
  if (error.metaErrorCode !== null) summary.metaErrorCode = error.metaErrorCode;
  if (error.metaErrorSubcode !== null) summary.metaErrorSubcode = error.metaErrorSubcode;
  if (error.metaFbTraceId !== null) summary.metaFbTraceId = error.metaFbTraceId;
  return summary;
}

async function readDefaultShortLivedToken(): Promise<string> {
  return readHiddenLine('Short-lived User Access Token (input hidden): ');
}

/** Runs the token exchange and emits only a strict, secret-free JSON summary. */
export async function runTokenExchangeCli(options: RunTokenExchangeCliOptions = {}): Promise<number> {
  const writeLine = options.writeLine ?? ((line: string) => console.info(line));
  let summary: TokenExchangeSummary = { status: 'failed', errorCode: 'TOKEN_EXCHANGE_FAILED' };
  let exitCode = 1;

  try {
    const config = loadTokenExchangeConfig(options.environment ?? process.env);

    let shortLivedToken: string;
    try {
      const readShortLivedToken = options.readShortLivedToken ?? readDefaultShortLivedToken;
      shortLivedToken = (await readShortLivedToken()).trim();
    } catch {
      throw new TokenExchangeError('SHORT_LIVED_TOKEN_PROMPT_FAILED');
    }

    if (!shortLivedToken || shortLivedToken.length > MAX_TOKEN_LENGTH || /\s/.test(shortLivedToken)) {
      throw new TokenExchangeError('SHORT_LIVED_TOKEN_INVALID');
    }

    const result = await exchangeShortLivedToken(config, shortLivedToken, {
      fetchImpl: options.fetchImpl,
      now: options.now,
    });

    summary = {
      status: 'success',
      expiresInSeconds: result.expiresInSeconds,
      expiresAt: result.expiresAt,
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
