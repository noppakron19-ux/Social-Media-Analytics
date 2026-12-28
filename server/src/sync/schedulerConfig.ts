import nodeCron from 'node-cron';

export const SCHEDULER_DEFAULTS = Object.freeze({
  enabled: false,
  cronExpression: '0 2 * * *',
  timeZone: 'Asia/Bangkok',
  runTimeoutMs: 300_000,
  maxConsecutiveFailures: 3,
  shutdownGraceMs: 30_000,
});

export const SCHEDULER_STALE_TICK_TOLERANCE_MS = 60_000;

export type SchedulerConfigErrorCode =
  | 'INVALID_SCHEDULER_ENABLED'
  | 'INVALID_SCHEDULER_CRON'
  | 'INVALID_SCHEDULER_TIMEZONE'
  | 'INVALID_SCHEDULER_RUN_TIMEOUT'
  | 'INVALID_SCHEDULER_FAILURE_THRESHOLD'
  | 'INVALID_SCHEDULER_SHUTDOWN_GRACE';

export interface SchedulerConfig {
  enabled: boolean;
  cronExpression: string;
  timeZone: string;
  runTimeoutMs: number;
  maxConsecutiveFailures: number;
  shutdownGraceMs: number;
}

export type SchedulerEnvironment = Readonly<Record<string, string | undefined>>;

export class SchedulerConfigError extends Error {
  readonly code: SchedulerConfigErrorCode;

  constructor(code: SchedulerConfigErrorCode) {
    super(code);
    this.name = 'SchedulerConfigError';
    this.code = code;
  }
}

function trimmed(environment: SchedulerEnvironment, key: string): string | undefined {
  const value = environment[key];
  if (value === undefined) return undefined;
  const result = value.trim();
  return result.length > 0 ? result : undefined;
}

function parseBoolean(
  environment: SchedulerEnvironment,
  key: string,
  fallback: boolean,
  code: SchedulerConfigErrorCode
): boolean {
  const raw = trimmed(environment, key);
  if (raw === undefined) return fallback;
  const normalized = raw.toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  throw new SchedulerConfigError(code);
}

function parseBoundedInteger(
  environment: SchedulerEnvironment,
  key: string,
  fallback: number,
  minimum: number,
  maximum: number,
  code: SchedulerConfigErrorCode
): number {
  const raw = trimmed(environment, key);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new SchedulerConfigError(code);
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new SchedulerConfigError(code);
  }
  return value;
}

function isValidTimeZone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: value }).format(new Date(0));
    return true;
  } catch {
    return false;
  }
}

function parseCronExpression(environment: SchedulerEnvironment): string {
  const expression = trimmed(environment, 'SYNC_SCHEDULE_CRON') ?? SCHEDULER_DEFAULTS.cronExpression;
  const fields = expression.split(/\s+/);
  if (fields.length !== 5 || !nodeCron.validate(expression)) {
    throw new SchedulerConfigError('INVALID_SCHEDULER_CRON');
  }
  return fields.join(' ');
}

function parseTimeZone(environment: SchedulerEnvironment): string {
  const timeZone = trimmed(environment, 'SYNC_SCHEDULE_TIMEZONE') ?? SCHEDULER_DEFAULTS.timeZone;
  if (!isValidTimeZone(timeZone)) throw new SchedulerConfigError('INVALID_SCHEDULER_TIMEZONE');
  return timeZone;
}

/** Loads and validates scheduler settings without logging or exposing raw environment values. */
export function loadSchedulerConfig(environment: SchedulerEnvironment = process.env): SchedulerConfig {
  return {
    enabled: parseBoolean(
      environment,
      'SYNC_SCHEDULER_ENABLED',
      SCHEDULER_DEFAULTS.enabled,
      'INVALID_SCHEDULER_ENABLED'
    ),
    cronExpression: parseCronExpression(environment),
    timeZone: parseTimeZone(environment),
    runTimeoutMs: parseBoundedInteger(
      environment,
      'SYNC_RUN_TIMEOUT_MS',
      SCHEDULER_DEFAULTS.runTimeoutMs,
      60_000,
      3_600_000,
      'INVALID_SCHEDULER_RUN_TIMEOUT'
    ),
    maxConsecutiveFailures: parseBoundedInteger(
      environment,
      'SYNC_SCHEDULER_MAX_CONSECUTIVE_FAILURES',
      SCHEDULER_DEFAULTS.maxConsecutiveFailures,
      1,
      10,
      'INVALID_SCHEDULER_FAILURE_THRESHOLD'
    ),
    shutdownGraceMs: parseBoundedInteger(
      environment,
      'SYNC_SCHEDULER_SHUTDOWN_GRACE_MS',
      SCHEDULER_DEFAULTS.shutdownGraceMs,
      5_000,
      120_000,
      'INVALID_SCHEDULER_SHUTDOWN_GRACE'
    ),
  };
}
