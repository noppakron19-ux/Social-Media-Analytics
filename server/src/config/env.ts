import { config as loadDotEnv } from 'dotenv';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const currentDir = dirname(fileURLToPath(import.meta.url));
loadDotEnv({ path: resolve(currentDir, '../../.env') });

function required(name: string): string {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`Missing required environment variable: ${name}`);
  return value;
}

function positiveInteger(name: string, fallback: number, max: number): number {
  const raw = process.env[name]?.trim();
  if (!raw) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new Error(`${name} must be an integer between 1 and ${max}`);
  }
  return value;
}

const nodeEnv = process.env.NODE_ENV?.trim() || 'development';
if (!['development', 'test', 'production'].includes(nodeEnv)) {
  throw new Error('NODE_ENV must be development, test, or production');
}

const sslMode = process.env.PGSSLMODE?.trim().toLowerCase() || 'disable';
if (!['disable', 'require', 'verify-full'].includes(sslMode)) {
  throw new Error('PGSSLMODE must be disable, require, or verify-full');
}

const corsOrigins = (process.env.CORS_ORIGIN?.trim() || 'http://localhost:5173')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

for (const origin of corsOrigins) {
  try {
    const parsed = new URL(origin);
    if (!['http:', 'https:'].includes(parsed.protocol)) throw new Error();
  } catch {
    throw new Error('CORS_ORIGIN must contain comma-separated HTTP(S) origins');
  }
}

const trackedFacebookPageId = required('TRACKED_FACEBOOK_PAGE_ID');
if (!/^\d+$/.test(trackedFacebookPageId)) {
  throw new Error('TRACKED_FACEBOOK_PAGE_ID must contain digits only');
}

export const env = Object.freeze({
  nodeEnv,
  port: positiveInteger('PORT', 3001, 65535),
  corsOrigins,
  trackedFacebookPageId,
  pg: {
    host: process.env.PGHOST?.trim() || 'localhost',
    port: positiveInteger('PGPORT', 5432, 65535),
    database: process.env.PGDATABASE?.trim() || 'social_analytics',
    user: required('PGUSER'),
    password: required('PGPASSWORD'),
    sslMode,
  },
});
