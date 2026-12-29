import { Router, type Request, type Response } from 'express';
import type { ManualSyncJobSnapshot, ManualSyncManager, ManualSyncStatus } from '../sync/manualSyncManager.js';

export interface ManualSyncRouterOptions {
  /** Defaults to allowing only requests without an Origin header (non-browser local clients). */
  isOriginAllowed?: (origin: string | undefined) => boolean;
}

function sendError(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ success: false, error: { code, message } });
}

function sendJob(res: Response, status: number, snapshot: ManualSyncJobSnapshot | null): void {
  if (!snapshot) {
    sendError(res, 409, 'NO_ACTIVE_SYNC', 'There is no active manual sync job.');
    return;
  }
  res.status(status).json({
    success: true,
    data: {
      status: snapshot.status satisfies ManualSyncStatus,
      job: snapshot,
    },
  });
}

function hasEmptyBody(body: unknown): boolean {
  if (body === undefined || body === null) return true;
  if (typeof body !== 'object' || Array.isArray(body)) return false;
  return Object.keys(body as Record<string, unknown>).length === 0;
}

function rejectUnexpectedBody(req: Request, res: Response): boolean {
  if (hasEmptyBody(req.body)) return false;
  sendError(res, 400, 'INVALID_REQUEST', 'This endpoint does not accept request parameters.');
  return true;
}

/**
 * Manual sync control API. The target Page, Graph API version, token, and
 * batch limits are always resolved on the server; callers cannot override them.
 */
export function createManualSyncRouter(
  manager: ManualSyncManager,
  options: ManualSyncRouterOptions = {}
): Router {
  const router = Router();
  const isOriginAllowed = options.isOriginAllowed ?? ((origin: string | undefined) => origin === undefined);

  router.use((req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'POST' && !isOriginAllowed(req.headers.origin)) {
      sendError(res, 403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed.');
      return;
    }
    next();
  });

  router.get('/status', (_req, res) => {
    const job = manager.getSnapshot();
    res.status(200).json({
      success: true,
      data: {
        status: (job?.status ?? 'idle') satisfies ManualSyncStatus,
        job,
      },
    });
  });

  router.post('/start', (req, res) => {
    if (rejectUnexpectedBody(req, res)) return;
    let result;
    try {
      result = manager.start();
    } catch {
      sendError(res, 500, 'SYNC_START_FAILED', 'Could not start manual sync.');
      return;
    }
    if (!result.accepted) {
      sendError(res, 409, 'SYNC_ALREADY_RUNNING', 'A manual sync job is already running.');
      return;
    }
    sendJob(res, 202, result.job);
  });

  router.post('/pause', (req, res) => {
    if (rejectUnexpectedBody(req, res)) return;
    let snapshot: ManualSyncJobSnapshot | null;
    try {
      snapshot = manager.pause();
    } catch {
      sendError(res, 500, 'SYNC_PAUSE_FAILED', 'Could not pause manual sync.');
      return;
    }
    sendJob(res, 200, snapshot);
  });

  router.post('/cancel', (req, res) => {
    if (rejectUnexpectedBody(req, res)) return;
    let snapshot: ManualSyncJobSnapshot | null;
    try {
      snapshot = manager.cancel();
    } catch {
      sendError(res, 500, 'SYNC_CANCEL_FAILED', 'Could not cancel manual sync.');
      return;
    }
    sendJob(res, 200, snapshot);
  });

  return router;
}

function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.replace(/^\[|\]$/g, '').toLowerCase();
  return normalized === 'localhost' || normalized === '127.0.0.1' || normalized === '::1';
}

/**
 * Allows non-browser local clients (no Origin) and explicitly configured origins.
 * In non-production environments, loopback browser origins are also accepted so
 * the local Vite dev server can reach the loopback-only backend.
 */
export function isMutationOriginAllowed(
  origin: string | undefined,
  allowedOrigins: readonly string[],
  nodeEnv: string
): boolean {
  if (origin === undefined || origin === '') return true;
  if (allowedOrigins.includes(origin)) return true;
  if (nodeEnv === 'production') return false;
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password) return false;
    return isLoopbackHostname(parsed.hostname);
  } catch {
    return false;
  }
}
