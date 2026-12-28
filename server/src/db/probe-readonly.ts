import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

interface ProbeQueryResult {
  rows: Array<Record<string, unknown>>;
}

export interface ProbeClient {
  query(sql: string): Promise<ProbeQueryResult>;
  release(): void;
}

export interface ProbePool {
  connect(): Promise<ProbeClient>;
  end(): Promise<void>;
}

type ProbeStage =
  | 'pool.connect'
  | 'transaction.begin-read-only'
  | 'query.identity-read-only'
  | 'verify.identity'
  | 'transaction.rollback'
  | 'client.release'
  | 'pool.end';

type CheckStatus = 'verified' | 'mismatch' | 'unverified';
type CleanupStatus = 'confirmed' | 'failed' | 'not-needed';

interface ProbeSummary {
  status: 'success' | 'failure';
  stage: ProbeStage;
  errorCode?: string;
  database: CheckStatus;
  schema: CheckStatus;
  readOnly: CheckStatus;
  postgresMajorVersion: number | null;
  rollback: CleanupStatus;
  release: CleanupStatus;
  pool: CleanupStatus;
}

export type ProbeOutput = (line: string) => void;

const ERROR_CODE_PATTERN = /^[A-Z0-9_]{1,40}$/;
const IDENTITY_QUERY = `SELECT
  current_database() AS database_name,
  current_schema() AS schema_name,
  current_setting('transaction_read_only') AS read_only,
  version() AS server_version;`;

function safeErrorCode(error: unknown): string {
  if (
    typeof error === 'object' && error !== null &&
    'code' in error && typeof error.code === 'string' &&
    ERROR_CODE_PATTERN.test(error.code)
  ) return error.code;
  return 'UNCLASSIFIED';
}

function postgresMajorVersion(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const match = /^PostgreSQL\s+(\d+)(?:\.|\s|$)/i.exec(value);
  if (!match) return null;
  const major = Number(match[1]);
  return Number.isSafeInteger(major) ? major : null;
}

function emit(output: ProbeOutput, summary: ProbeSummary): void {
  output(JSON.stringify(summary));
}

/** Runs exactly one read-only identity SELECT and always attempts safe cleanup. */
export async function runMinimalReadOnlyProbe(
  pool: ProbePool,
  output: ProbeOutput = (line) => console.info(line)
): Promise<number> {
  let client: ProbeClient | undefined;
  let beginAttempted = false;
  let failure: { stage: ProbeStage; errorCode: string } | undefined;
  let summary: ProbeSummary = {
    status: 'failure',
    stage: 'pool.connect',
    errorCode: 'UNCLASSIFIED',
    database: 'unverified',
    schema: 'unverified',
    readOnly: 'unverified',
    postgresMajorVersion: null,
    rollback: 'not-needed',
    release: 'not-needed',
    pool: 'not-needed',
  };

  try {
    summary.stage = 'pool.connect';
    client = await pool.connect();

    summary.stage = 'transaction.begin-read-only';
    beginAttempted = true;
    await client.query('BEGIN TRANSACTION READ ONLY;');

    summary.stage = 'query.identity-read-only';
    const result = await client.query(IDENTITY_QUERY);
    const row = result.rows[0];
    if (!row) {
      throw Object.assign(new Error('Probe identity row missing.'), { code: 'PROBE_RESULT_INVALID' });
    }

    summary.database = row.database_name === 'social_analytics' ? 'verified' : 'mismatch';
    summary.schema = row.schema_name === 'public' ? 'verified' : 'mismatch';
    summary.readOnly = row.read_only === 'on' ? 'verified' : 'mismatch';
    summary.postgresMajorVersion = postgresMajorVersion(row.server_version);

    if (summary.readOnly !== 'verified') {
      throw Object.assign(new Error('Read-only transaction could not be confirmed.'), { code: 'READ_ONLY_NOT_CONFIRMED' });
    }
    if (summary.database !== 'verified') {
      throw Object.assign(new Error('Unexpected database identity.'), { code: 'DATABASE_MISMATCH' });
    }
    if (summary.schema !== 'verified') {
      throw Object.assign(new Error('Unexpected schema identity.'), { code: 'SCHEMA_MISMATCH' });
    }
    summary.status = 'success';
    delete summary.errorCode;
  } catch (error) {
    failure = { stage: summary.stage, errorCode: safeErrorCode(error) };
  } finally {
    if (client && beginAttempted) {
      try {
        await client.query('ROLLBACK;');
        summary.rollback = 'confirmed';
      } catch (error) {
        summary.rollback = 'failed';
        failure ??= { stage: 'transaction.rollback', errorCode: safeErrorCode(error) };
      }
    }

    if (client) {
      try {
        client.release();
        summary.release = 'confirmed';
      } catch (error) {
        summary.release = 'failed';
        failure ??= { stage: 'client.release', errorCode: safeErrorCode(error) };
      }
    }

    try {
      await pool.end();
      summary.pool = 'confirmed';
    } catch (error) {
      summary.pool = 'failed';
      failure ??= { stage: 'pool.end', errorCode: safeErrorCode(error) };
    }
  }

  if (failure) {
    summary.status = 'failure';
    summary.stage = failure.stage;
    summary.errorCode = failure.errorCode;
  }

  try {
    emit(output, summary);
  } catch {
    return 1;
  }
  return summary.status === 'success' ? 0 : 1;
}

async function main(): Promise<void> {
  try {
    // Lazy import keeps the module safe for offline unit tests and reuses the app pool.
    const { pool } = await import('./pool.js');
    process.exitCode = await runMinimalReadOnlyProbe(pool);
  } catch (error) {
    const summary: ProbeSummary = {
      status: 'failure',
      stage: 'pool.connect',
      errorCode: safeErrorCode(error),
      database: 'unverified',
      schema: 'unverified',
      readOnly: 'unverified',
      postgresMajorVersion: null,
      rollback: 'not-needed',
      release: 'not-needed',
      pool: 'not-needed',
    };
    try {
      emit((line) => console.info(line), summary);
    } catch {
      // No raw startup details are safe to print.
    }
    process.exitCode = 1;
  }
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) void main();
