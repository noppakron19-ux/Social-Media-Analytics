import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';
import {
  createNotCheckedCheckpointSnapshot,
  createUnavailableSyncLogSnapshot,
  evaluateSyncReadiness,
  type CheckpointSnapshot,
  type SyncLogSnapshot,
} from '../sync/syncReadiness.js';
import { readSyncLogSnapshot } from '../sync/syncLogSnapshot.js';

interface QueryResult<Row = Record<string, unknown>> {
  rows: Row[];
  rowCount: number | null;
}

export interface VerificationClient {
  query<Row = Record<string, unknown>>(sql: string, values?: unknown[]): Promise<QueryResult<Row>>;
  release(): void;
}

export interface VerificationPool {
  connect(): Promise<VerificationClient>;
  end(): Promise<void>;
}

export type VerificationOutput = (line: string) => void;

export interface VerificationReadinessOptions {
  expectedGraphApiVersion: string;
  inspectCheckpoint(): Promise<CheckpointSnapshot>;
}

export const EXPECTED_DATABASE = 'social_analytics';
export const EXPECTED_SCHEMA = 'public';
export const EXPECTED_EXTERNAL_PAGE_ID = '472557406152242';
export const EXPECTED_INTERNAL_PAGE_UUID = '57f2fec7-83f3-41e4-ba6a-a59e02abe697';

const REQUIRED_COLUMNS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  facebook_pages: ['id', 'external_page_id', 'name', 'is_active'],
  posts: [
    'id', 'page_id', 'facebook_post_id', 'message', 'created_time', 'post_type',
    'permalink_url', 'media_url', 'like_count', 'comment_count', 'share_count',
    'synced_at', 'updated_at',
  ],
  post_analysis: [
    'id', 'post_id', 'category_id', 'summary', 'keywords', 'sentiment',
    'analysis_status', 'analysis_provider', 'analysis_model', 'analyzed_at',
    'created_at', 'updated_at',
  ],
  sync_logs: [
    'id', 'page_id', 'status', 'fetched_count', 'inserted_count', 'updated_count',
    'failed_count', 'error_message', 'started_at', 'completed_at',
  ],
  categories: ['id', 'name', 'is_active'],
});

const INGESTION_TABLES = ['posts', 'post_analysis', 'sync_logs'] as const;

const REQUIRED_INDEXES: ReadonlyArray<{ table: string; name: string }> = Object.freeze([
  { table: 'posts', name: 'posts_pkey' },
  { table: 'posts', name: 'posts_facebook_post_id_key' },
  { table: 'posts', name: 'idx_posts_page_created' },
  { table: 'posts', name: 'idx_posts_created_time' },
  { table: 'posts', name: 'idx_posts_type' },
  { table: 'post_analysis', name: 'post_analysis_pkey' },
  { table: 'post_analysis', name: 'post_analysis_post_id_key' },
  { table: 'post_analysis', name: 'idx_analysis_category' },
  { table: 'post_analysis', name: 'idx_analysis_status' },
  { table: 'sync_logs', name: 'sync_logs_pkey' },
  { table: 'sync_logs', name: 'idx_sync_logs_started' },
]);

type VerificationStage =
  | 'pool.connect'
  | 'transaction.begin-read-only'
  | 'query.identity'
  | 'query.schema-columns'
  | 'query.constraints'
  | 'query.indexes'
  | 'query.triggers'
  | 'query.target-page'
  | 'query.categories'
  | 'query.privileges'
  | 'query.data-integrity.duplicates'
  | 'query.data-integrity.orphan-posts'
  | 'query.data-integrity.orphan-analysis'
  | 'query.data-integrity.negative-engagement'
  | 'query.data-integrity.invalid-sync-logs'
  | 'query.sync-state'
  | 'readiness.checkpoint'
  | 'transaction.rollback'
  | 'client.release'
  | 'pool.end';

interface SafeFailure {
  stage: VerificationStage;
  errorCode: string;
}

const SAFE_ERROR_CODE_PATTERN = /^[A-Z0-9_]{1,40}$/;

function safeErrorCode(error: unknown): string {
  if (
    typeof error === 'object' && error !== null &&
    'code' in error && typeof error.code === 'string' &&
    SAFE_ERROR_CODE_PATTERN.test(error.code)
  ) return error.code;
  return 'UNCLASSIFIED';
}

function safeText(value: unknown, maximumLength = 160): string | null {
  if (typeof value !== 'string') return null;
  const cleaned = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, maximumLength);
  return cleaned || null;
}

function safeNonNegativeCount(value: unknown): number | null {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsed = Number(trimmed);
      if (Number.isSafeInteger(parsed) && parsed >= 0) return parsed;
    }
  }
  return null;
}

interface ColumnRow {
  table_name: string;
  column_name: string;
}

function parseColumnRows(rows: readonly Record<string, unknown>[]): Map<string, Set<string>> {
  const result = new Map<string, Set<string>>();
  for (const row of rows) {
    const rawTable = safeText(row.table_name);
    const rawColumn = safeText(row.column_name);
    if (!rawTable || !rawColumn) continue;
    const table = rawTable.toLowerCase();
    const column = rawColumn.toLowerCase();
    const existing = result.get(table) ?? new Set<string>();
    existing.add(column);
    result.set(table, existing);
  }
  return result;
}

function normalizeConstraint(definition: unknown): string {
  if (typeof definition !== 'string') return '';
  return definition.replace(/"/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
}

function findMissingConstraints(rows: readonly Record<string, unknown>[]): string[] {
  const parsed = rows
    .map((row) => ({
      table: safeText(row.table_name)?.toLowerCase() ?? '',
      type: safeText(row.contype)?.toLowerCase() ?? '',
      definition: normalizeConstraint(row.definition),
    }))
    .filter((entry) => entry.table.length > 0);
  const has = (table: string, type: string, predicate: (definition: string) => boolean): boolean =>
    parsed.some((entry) => entry.table === table && entry.type === type && predicate(entry.definition));

  const missing: string[] = [];
  for (const table of Object.keys(REQUIRED_COLUMNS)) {
    if (!has(table, 'p', (definition) => /primary key\s*\(\s*id\s*\)/.test(definition))) {
      missing.push(`${table}: primary key (id)`);
    }
  }
  if (!has('posts', 'u', (definition) => /unique\s*\(\s*facebook_post_id\s*\)/.test(definition))) {
    missing.push('posts: unique (facebook_post_id)');
  }
  if (!has('post_analysis', 'u', (definition) => /unique\s*\(\s*post_id\s*\)/.test(definition))) {
    missing.push('post_analysis: unique (post_id)');
  }

  const foreignKey = (column: string, table: string): RegExp =>
    new RegExp(`foreign key\\s*\\(\\s*${column}\\s*\\)\\s*references\\s+(?:public\\.)?${table}\\s*\\(\\s*id\\s*\\)`);
  if (!has('posts', 'f', (definition) => foreignKey('page_id', 'facebook_pages').test(definition))) {
    missing.push('posts: foreign key (page_id) -> facebook_pages(id)');
  }
  if (!has('post_analysis', 'f', (definition) =>
    foreignKey('post_id', 'posts').test(definition) && /on delete cascade/.test(definition))) {
    missing.push('post_analysis: foreign key (post_id) -> posts(id) on delete cascade');
  }
  if (!has('post_analysis', 'f', (definition) => foreignKey('category_id', 'categories').test(definition))) {
    missing.push('post_analysis: foreign key (category_id) -> categories(id)');
  }
  if (!has('sync_logs', 'f', (definition) => foreignKey('page_id', 'facebook_pages').test(definition))) {
    missing.push('sync_logs: foreign key (page_id) -> facebook_pages(id)');
  }

  const nonNegativeChecks: ReadonlyArray<readonly [string, string]> = [
    ['posts', 'like_count'],
    ['posts', 'comment_count'],
    ['posts', 'share_count'],
    ['sync_logs', 'fetched_count'],
    ['sync_logs', 'inserted_count'],
    ['sync_logs', 'updated_count'],
    ['sync_logs', 'failed_count'],
  ];
  for (const [table, column] of nonNegativeChecks) {
    const pattern = new RegExp(`\\b${column}\\b\\s*>=\\s*\\(?0\\b`);
    if (!has(table, 'c', (definition) => pattern.test(definition))) {
      missing.push(`${table}: check ${column} >= 0`);
    }
  }

  const statusCheck = (table: string, column: string, values: readonly string[]): boolean =>
    has(table, 'c', (definition) =>
      new RegExp(`\\b${column}\\b`).test(definition) &&
      values.every((value) => definition.includes(`'${value}'`)));
  if (!statusCheck('sync_logs', 'status', ['running', 'success', 'partial', 'failed'])) {
    missing.push('sync_logs: check status in (running, success, partial, failed)');
  }
  if (!statusCheck('post_analysis', 'analysis_status', ['pending', 'completed', 'failed'])) {
    missing.push('post_analysis: check analysis_status in (pending, completed, failed)');
  }
  return missing;
}

function findMissingIndexes(rows: readonly Record<string, unknown>[]): string[] {
  const present = new Set<string>();
  for (const row of rows) {
    const table = safeText(row.tablename)?.toLowerCase() ?? null;
    const index = safeText(row.indexname)?.toLowerCase() ?? null;
    if (table && index) present.add(`${table}.${index}`);
  }
  return REQUIRED_INDEXES
    .filter((expected) => !present.has(`${expected.table}.${expected.name}`))
    .map((expected) => `${expected.table}.${expected.name}`);
}

function findUnexpectedTriggers(rows: readonly Record<string, unknown>[]): string[] {
  const found = new Set<string>();
  for (const row of rows) {
    const table = safeText(row.table_name)?.toLowerCase() ?? null;
    const name = safeText(row.tgname) ?? null;
    if (!table || !name) continue;
    if ((INGESTION_TABLES as readonly string[]).includes(table)) found.add(`${table}.${name}`);
  }
  return [...found].sort().slice(0, 20);
}

function nonNegativeCountFromRow(row: Record<string, unknown> | undefined, key: string): number | null {
  if (!row) return null;
  return safeNonNegativeCount(row[key]);
}

/** Performs comprehensive pre-ingestion verification in one explicitly read-only transaction. */
export async function runReadOnlyVerification(
  pool: VerificationPool,
  trackedPageId: string,
  writeLine: VerificationOutput = (line) => console.info(line),
  readinessOptions?: VerificationReadinessOptions
): Promise<number> {
  const configuredPageMatches = trackedPageId === EXPECTED_EXTERNAL_PAGE_ID;
  let client: VerificationClient | undefined;
  let beginAttempted = false;
  let primaryFailure: SafeFailure | undefined;
  let rollbackFailure: SafeFailure | undefined;
  let releaseFailure: SafeFailure | undefined;
  let poolEndFailure: SafeFailure | undefined;

  let identityRow: Record<string, unknown> | undefined;
  let columnRows: Record<string, unknown>[] = [];
  let constraintRows: Record<string, unknown>[] = [];
  let indexRows: Record<string, unknown>[] = [];
  let triggerRows: Record<string, unknown>[] = [];
  let targetPageRows: Record<string, unknown>[] | null = null;
  let categoryCount: number | null = null;
  let privilegeRow: Record<string, unknown> | undefined;
  let privilegesChecked = false;
  let duplicateCount: number | null = null;
  let orphanPostsCount: number | null = null;
  let orphanAnalysisCount: number | null = null;
  let negativeEngagementCount: number | null = null;
  let invalidSyncLogsCount: number | null = null;
  let syncLogSnapshot: SyncLogSnapshot | null = null;
  let checkpointSnapshot: CheckpointSnapshot = createNotCheckedCheckpointSnapshot();

  let stage: VerificationStage = 'pool.connect';
  try {
    client = await pool.connect();

    stage = 'transaction.begin-read-only';
    beginAttempted = true;
    await client.query('BEGIN TRANSACTION READ ONLY');

    stage = 'query.identity';
    const identityResult = await client.query<Record<string, unknown>>(
      `SELECT current_database() AS database,
              current_schema() AS schema,
              current_user AS db_user,
              version() AS server_version;`
    );
    identityRow = identityResult.rows[0];

    stage = 'query.schema-columns';
    const columnsResult = await client.query<Record<string, unknown>>(
      `SELECT table_name, column_name
       FROM information_schema.columns
       WHERE table_schema = 'public'
         AND table_name IN ('facebook_pages', 'posts', 'post_analysis', 'sync_logs', 'categories');`
    );
    columnRows = columnsResult.rows;

    stage = 'query.constraints';
    const constraintsResult = await client.query<Record<string, unknown>>(
      `SELECT c.relname AS table_name, con.conname, con.contype,
              pg_get_constraintdef(con.oid) AS definition
       FROM pg_constraint con
       JOIN pg_class c ON c.oid = con.conrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE n.nspname = 'public'
         AND c.relname IN ('facebook_pages', 'posts', 'post_analysis', 'sync_logs', 'categories')
       ORDER BY c.relname, con.conname;`
    );
    constraintRows = constraintsResult.rows;

    stage = 'query.indexes';
    const indexesResult = await client.query<Record<string, unknown>>(
      `SELECT tablename, indexname, indexdef
       FROM pg_indexes
       WHERE schemaname = 'public'
         AND tablename IN ('facebook_pages', 'posts', 'post_analysis', 'sync_logs', 'categories')
       ORDER BY tablename, indexname;`
    );
    indexRows = indexesResult.rows;

    stage = 'query.triggers';
    const triggersResult = await client.query<Record<string, unknown>>(
      `SELECT c.relname AS table_name, t.tgname
       FROM pg_trigger t
       JOIN pg_class c ON c.oid = t.tgrelid
       JOIN pg_namespace n ON n.oid = c.relnamespace
       WHERE NOT t.tgisinternal
         AND n.nspname = 'public'
         AND c.relname IN ('posts', 'post_analysis', 'sync_logs')
       ORDER BY c.relname, t.tgname;`
    );
    triggerRows = triggersResult.rows;

    const columnsByTable = parseColumnRows(columnRows);
    const missingTables = Object.keys(REQUIRED_COLUMNS)
      .filter((table) => !columnsByTable.has(table));
    const missingColumns: Array<{ table: string; column: string }> = [];
    for (const [table, requiredColumns] of Object.entries(REQUIRED_COLUMNS)) {
      const present = columnsByTable.get(table);
      if (!present) continue;
      for (const column of requiredColumns) {
        if (!present.has(column.toLowerCase())) missingColumns.push({ table, column });
      }
    }
    const tableHasColumns = (table: string, columns: readonly string[]): boolean => {
      const present = columnsByTable.get(table.toLowerCase());
      return Boolean(present) && columns.every((column) => present!.has(column.toLowerCase()));
    };

    if (tableHasColumns('facebook_pages', ['id', 'external_page_id', 'is_active'])) {
      stage = 'query.target-page';
      const pageResult = await client.query<Record<string, unknown>>(
        `SELECT id, external_page_id, is_active
         FROM public.facebook_pages
         WHERE external_page_id = $1;`,
        [trackedPageId]
      );
      targetPageRows = pageResult.rows;
    }

    if (!missingTables.includes('categories')) {
      stage = 'query.categories';
      const categoriesResult = await client.query<Record<string, unknown>>(
        'SELECT count(*) AS category_count FROM public.categories;'
      );
      categoryCount = nonNegativeCountFromRow(categoriesResult.rows[0], 'category_count');
    }

    if (!['facebook_pages', 'posts', 'sync_logs'].some((table) => missingTables.includes(table))) {
      stage = 'query.privileges';
      const privilegesResult = await client.query<Record<string, unknown>>(
        `SELECT
           has_schema_privilege(current_user, 'public', 'USAGE') AS schema_usage,
           has_table_privilege(current_user, 'public.facebook_pages', 'SELECT') AS page_select,
           has_table_privilege(current_user, 'public.posts', 'SELECT') AS posts_select,
           has_table_privilege(current_user, 'public.posts', 'INSERT') AS posts_insert,
           has_table_privilege(current_user, 'public.posts', 'UPDATE') AS posts_update,
           has_table_privilege(current_user, 'public.sync_logs', 'SELECT') AS sync_logs_select,
           has_table_privilege(current_user, 'public.sync_logs', 'INSERT') AS sync_logs_insert,
           has_table_privilege(current_user, 'public.sync_logs', 'UPDATE') AS sync_logs_update,
           has_function_privilege(current_user, 'pg_catalog.gen_random_uuid()', 'EXECUTE') AS uuid_function_execute;`
      );
      privilegeRow = privilegesResult.rows[0];
      privilegesChecked = true;
    }

    if (tableHasColumns('posts', ['facebook_post_id'])) {
      stage = 'query.data-integrity.duplicates';
      const duplicateResult = await client.query<Record<string, unknown>>(
        `SELECT count(*) AS duplicate_facebook_post_ids
         FROM (
           SELECT facebook_post_id
           FROM public.posts
           GROUP BY facebook_post_id
           HAVING count(*) > 1
         ) AS duplicates;`
      );
      duplicateCount = nonNegativeCountFromRow(duplicateResult.rows[0], 'duplicate_facebook_post_ids');
    }

    if (tableHasColumns('posts', ['id', 'page_id']) && tableHasColumns('facebook_pages', ['id'])) {
      stage = 'query.data-integrity.orphan-posts';
      const orphanPostsResult = await client.query<Record<string, unknown>>(
        `SELECT count(*) AS orphan_posts
         FROM public.posts p
         LEFT JOIN public.facebook_pages f ON f.id = p.page_id
         WHERE f.id IS NULL;`
      );
      orphanPostsCount = nonNegativeCountFromRow(orphanPostsResult.rows[0], 'orphan_posts');
    }

    if (tableHasColumns('post_analysis', ['id', 'post_id']) && tableHasColumns('posts', ['id'])) {
      stage = 'query.data-integrity.orphan-analysis';
      const orphanAnalysisResult = await client.query<Record<string, unknown>>(
        `SELECT count(*) AS orphan_post_analysis
         FROM public.post_analysis a
         LEFT JOIN public.posts p ON p.id = a.post_id
         WHERE p.id IS NULL;`
      );
      orphanAnalysisCount = nonNegativeCountFromRow(orphanAnalysisResult.rows[0], 'orphan_post_analysis');
    }

    if (tableHasColumns('posts', ['like_count', 'comment_count', 'share_count'])) {
      stage = 'query.data-integrity.negative-engagement';
      const negativeEngagementResult = await client.query<Record<string, unknown>>(
        `SELECT count(*) AS negative_post_engagement
         FROM public.posts
         WHERE like_count < 0 OR comment_count < 0 OR share_count < 0;`
      );
      negativeEngagementCount = nonNegativeCountFromRow(
        negativeEngagementResult.rows[0], 'negative_post_engagement'
      );
    }

    if (tableHasColumns('sync_logs', ['status', 'fetched_count', 'inserted_count', 'updated_count', 'failed_count'])) {
      stage = 'query.data-integrity.invalid-sync-logs';
      const invalidSyncLogsResult = await client.query<Record<string, unknown>>(
        `SELECT count(*) AS invalid_sync_logs
         FROM public.sync_logs
         WHERE status NOT IN ('running', 'success', 'partial', 'failed')
            OR fetched_count < 0
            OR inserted_count < 0
            OR updated_count < 0
            OR failed_count < 0;`
      );
      invalidSyncLogsCount = nonNegativeCountFromRow(
        invalidSyncLogsResult.rows[0], 'invalid_sync_logs'
      );
    }

    const targetPageReadyForReadiness = configuredPageMatches &&
      targetPageRows !== null &&
      targetPageRows.length === 1 &&
      targetPageRows[0]?.external_page_id === EXPECTED_EXTERNAL_PAGE_ID &&
      targetPageRows[0]?.id === EXPECTED_INTERNAL_PAGE_UUID &&
      targetPageRows[0]?.is_active === true;
    const syncLogReadinessColumns = [
      'id', 'page_id', 'status', 'fetched_count', 'inserted_count',
      'updated_count', 'failed_count', 'started_at', 'completed_at',
    ] as const;
    if (
      readinessOptions &&
      targetPageReadyForReadiness &&
      tableHasColumns('sync_logs', syncLogReadinessColumns)
    ) {
      stage = 'query.sync-state';
      syncLogSnapshot = await readSyncLogSnapshot(client, EXPECTED_INTERNAL_PAGE_UUID);
      stage = 'readiness.checkpoint';
      checkpointSnapshot = await readinessOptions.inspectCheckpoint();
    }
  } catch (error) {
    primaryFailure = { stage, errorCode: safeErrorCode(error) };
  } finally {
    if (client && beginAttempted) {
      try {
        await client.query('ROLLBACK');
      } catch (error) {
        rollbackFailure = { stage: 'transaction.rollback', errorCode: safeErrorCode(error) };
      }
    }

    if (client) {
      try {
        client.release();
      } catch (error) {
        releaseFailure = { stage: 'client.release', errorCode: safeErrorCode(error) };
      }
    }

    try {
      await pool.end();
    } catch (error) {
      poolEndFailure = { stage: 'pool.end', errorCode: safeErrorCode(error) };
    }
  }

  const cleanupFailure = rollbackFailure ?? releaseFailure ?? poolEndFailure;
  const failure = primaryFailure ?? cleanupFailure;
  if (failure) {
    const summary: Record<string, string> = {
      status: 'failed',
      stage: failure.stage,
      errorCode: failure.errorCode,
    };
    if (rollbackFailure && failure !== rollbackFailure) summary.rollbackErrorCode = rollbackFailure.errorCode;
    if (releaseFailure && failure !== releaseFailure) summary.releaseErrorCode = releaseFailure.errorCode;
    if (poolEndFailure && failure !== poolEndFailure) summary.poolShutdownErrorCode = poolEndFailure.errorCode;
    writeLine(JSON.stringify(summary));
    return 1;
  }

  const columnsByTable = parseColumnRows(columnRows);
  const missingTables = Object.keys(REQUIRED_COLUMNS)
    .filter((table) => !columnsByTable.has(table));
  const missingColumns: Array<{ table: string; column: string }> = [];
  for (const [table, requiredColumns] of Object.entries(REQUIRED_COLUMNS)) {
    const present = columnsByTable.get(table);
    if (!present) continue;
    for (const column of requiredColumns) {
      if (!present.has(column.toLowerCase())) missingColumns.push({ table, column });
    }
  }
  const schemaComplete = missingTables.length === 0 && missingColumns.length === 0;

  const currentDatabase = safeText(identityRow?.database);
  const currentSchema = safeText(identityRow?.schema);
  const currentUser = safeText(identityRow?.db_user);
  const serverVersion = safeText(identityRow?.server_version, 200);
  const identityVerified = currentDatabase === EXPECTED_DATABASE && currentSchema === EXPECTED_SCHEMA;

  const targetPageCheck = (() => {
    if (targetPageRows === null) {
      return {
        status: 'not-checked',
        reason: 'facebook_pages required table or columns missing',
        matchingRows: null,
        found: false,
        configuredPageMatches,
        externalPageIdMatches: false,
        expectedExternalPageId: EXPECTED_EXTERNAL_PAGE_ID,
        expectedInternalUuid: EXPECTED_INTERNAL_PAGE_UUID,
        internalUuidMatches: false,
        isActive: null,
      };
    }
    const matchingRows = targetPageRows.length;
    const found = matchingRows >= 1;
    const externalPageIdMatches = matchingRows > 0 &&
      targetPageRows.every((row) => row.external_page_id === EXPECTED_EXTERNAL_PAGE_ID);
    const internalUuidMatches = matchingRows === 1 &&
      targetPageRows[0]?.id === EXPECTED_INTERNAL_PAGE_UUID;
    const isActive = matchingRows > 0
      ? targetPageRows.every((row) => row.is_active === true)
      : null;
    const verified = configuredPageMatches && matchingRows === 1 &&
      externalPageIdMatches && internalUuidMatches && isActive === true;
    return {
      status: verified ? 'verified' : 'incomplete',
      matchingRows,
      found,
      configuredPageMatches,
      externalPageIdMatches,
      expectedExternalPageId: EXPECTED_EXTERNAL_PAGE_ID,
      expectedInternalUuid: EXPECTED_INTERNAL_PAGE_UUID,
      internalUuidMatches,
      isActive,
    };
  })();

  const missingConstraints = findMissingConstraints(constraintRows);
  const missingIndexes = findMissingIndexes(indexRows);
  const unexpectedTriggers = findUnexpectedTriggers(triggerRows);

  const privilegeFlags = {
    schemaUsage: privilegeRow?.schema_usage === true,
    pageSelect: privilegeRow?.page_select === true,
    postsSelect: privilegeRow?.posts_select === true,
    postsInsert: privilegeRow?.posts_insert === true,
    postsUpdate: privilegeRow?.posts_update === true,
    syncLogsSelect: privilegeRow?.sync_logs_select === true,
    syncLogsInsert: privilegeRow?.sync_logs_insert === true,
    syncLogsUpdate: privilegeRow?.sync_logs_update === true,
    uuidFunctionExecute: privilegeRow?.uuid_function_execute === true,
  };
  const missingPrivileges = privilegesChecked
    ? (Object.entries(privilegeFlags) as Array<[string, boolean]>)
      .filter(([, granted]) => !granted)
      .map(([name]) => name)
    : ['not-checked'];
  const privilegesVerified = privilegesChecked && missingPrivileges.length === 0;

  const integrityFields = [
    duplicateCount, orphanPostsCount, orphanAnalysisCount,
    negativeEngagementCount, invalidSyncLogsCount,
  ];
  const integrityVerified = integrityFields.every((count) => count === 0);

  const syncState = evaluateSyncReadiness({
    target: {
      externalPageId: EXPECTED_EXTERNAL_PAGE_ID,
      internalPageId: EXPECTED_INTERNAL_PAGE_UUID,
    },
    expectedGraphApiVersion: readinessOptions?.expectedGraphApiVersion ?? '',
    syncLogs: syncLogSnapshot ?? createUnavailableSyncLogSnapshot(),
    checkpoint: checkpointSnapshot,
  });

  const categoriesCheck = {
    count: categoryCount,
    status: categoryCount === null ? 'not-checked' : categoryCount > 0 ? 'present' : 'empty',
  };

  const checks = {
    database: {
      status: identityVerified ? 'verified' : 'incomplete',
      currentDatabase,
      currentSchema,
      currentUser,
      serverVersion,
      expectedDatabase: EXPECTED_DATABASE,
      expectedSchema: EXPECTED_SCHEMA,
    },
    targetPage: targetPageCheck,
    schema: {
      status: schemaComplete ? 'verified' : 'incomplete',
      missingTables,
      missingColumns,
    },
    constraints: {
      status: missingConstraints.length === 0 ? 'verified' : 'incomplete',
      missing: missingConstraints,
    },
    indexes: {
      status: missingIndexes.length === 0 ? 'verified' : 'incomplete',
      missing: missingIndexes,
    },
    triggers: {
      status: unexpectedTriggers.length === 0 ? 'verified' : 'incomplete',
      unexpected: unexpectedTriggers,
    },
    privileges: {
      status: privilegesVerified ? 'verified' : privilegesChecked ? 'incomplete' : 'not-checked',
      ...privilegeFlags,
      missing: missingPrivileges,
    },
    dataIntegrity: {
      status: integrityVerified ? 'verified' : 'incomplete',
      duplicateFacebookPostIds: duplicateCount,
      orphanPosts: orphanPostsCount,
      orphanPostAnalysis: orphanAnalysisCount,
      negativePostEngagement: negativeEngagementCount,
      invalidSyncLogs: invalidSyncLogsCount,
    },
    syncState: {
      ...syncState,
    },
    categories: categoriesCheck,
  };

  const verified =
    checks.database.status === 'verified' &&
    checks.targetPage.status === 'verified' &&
    checks.schema.status === 'verified' &&
    checks.constraints.status === 'verified' &&
    checks.indexes.status === 'verified' &&
    checks.triggers.status === 'verified' &&
    checks.privileges.status === 'verified' &&
    checks.dataIntegrity.status === 'verified' &&
    checks.syncState.status === 'verified';

  writeLine(JSON.stringify({
    status: verified ? 'verified' : 'incomplete',
    checks,
  }));
  return verified ? 0 : 2;
}

async function main(): Promise<void> {
  let stage: 'configuration.load' | 'pool.initialize' = 'configuration.load';
  try {
    const { env } = await import('../config/env.js');
    const { loadSyncConfig } = await import('../sync/syncConfig.js');
    const { inspectCheckpointSnapshot } = await import('../sync/checkpointInspection.js');
    const readinessConfig = loadSyncConfig();
    stage = 'pool.initialize';
    const { pool } = await import('./pool.js');
    process.exitCode = await runReadOnlyVerification(
      pool,
      env.trackedFacebookPageId,
      undefined,
      {
        expectedGraphApiVersion: readinessConfig.graphApiVersion,
        inspectCheckpoint: () => inspectCheckpointSnapshot(readinessConfig),
      }
    );
  } catch (error) {
    writeSafeStartupFailure(stage, error);
    process.exitCode = 1;
  }
}

function writeSafeStartupFailure(stage: 'configuration.load' | 'pool.initialize', error: unknown): void {
  console.error(JSON.stringify({ status: 'failed', stage, errorCode: safeErrorCode(error) }));
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) void main();
