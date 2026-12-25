import { createHash } from 'node:crypto';
import type { GraphSinglePageResult } from '../meta/graphClient.js';
import type { MetaPostDto, PostIngestionInput, PostMappingBatchResult } from './postMapper.js';
import type { SyncConfig } from './syncConfig.js';
import type { PostPersistenceResult, PostRepositoryClient } from './postRepository.js';
import type { SyncCompletionFacts, SyncLogQueryClient, SyncLogRow } from './syncLogRepository.js';
import { CHECKPOINT_FORMAT_VERSION, CorruptedCheckpointError, type SyncCheckpoint } from './checkpointStore.ts';

export interface SyncServiceClient {
  query<Row = Record<string, unknown>>(text: string, values?: unknown[]): Promise<{ rows: Row[]; rowCount: number | null }>;
  release(error?: Error | boolean): void;
}

export interface SyncServicePool {
  connect(): Promise<SyncServiceClient>;
}

export interface SyncPage {
  id: string;
  externalPageId: string;
}

export interface SyncGraphClient {
  fetchPage(continuationUrl?: string, signal?: AbortSignal): Promise<GraphSinglePageResult>;
}

export interface SyncPostRepository {
  persistPosts(posts: readonly PostIngestionInput[], runTimestamp?: string, transactionClient?: PostRepositoryClient): Promise<PostPersistenceResult>;
}

export interface SyncLogRepository {
  createRunningLog(pageId: string, client?: SyncLogQueryClient): Promise<SyncLogRow>;
  getById(logId: string, client?: SyncLogQueryClient): Promise<SyncLogRow | null>;
  incrementCounters(logId: string, delta: { fetched?: number; inserted?: number; updated?: number; failed?: number }, client?: SyncLogQueryClient): Promise<SyncLogRow>;
  recordError(logId: string, error: unknown, client?: SyncLogQueryClient, sensitiveValues?: readonly string[]): Promise<SyncLogRow>;
  complete(logId: string, status: string, facts: SyncCompletionFacts, errorMessage?: unknown, client?: SyncLogQueryClient, sensitiveValues?: readonly string[]): Promise<SyncLogRow>;
}

export interface SyncCheckpointStore {
  read(): Promise<SyncCheckpoint | null>;
  write(checkpoint: SyncCheckpoint): Promise<void>;
  delete(syncRunId?: string): Promise<boolean>;
}

export interface SyncServiceDependencies {
  loadConfig(): SyncConfig;
  resolvePage(externalPageId: string): Promise<SyncPage>;
  pool: SyncServicePool;
  createGraphClient(config: SyncConfig): SyncGraphClient;
  mapPosts(posts: readonly MetaPostDto[], pageId: string): PostMappingBatchResult;
  postRepository: SyncPostRepository;
  syncLogRepository: SyncLogRepository;
  createCheckpointStore(config: SyncConfig): SyncCheckpointStore;
  now(): string;
}

export interface SyncServiceResult {
  status: 'success' | 'partial' | 'failed' | 'already_running';
  syncLogId?: string;
  pagesFetched: number;
  fetchedCount: number;
  insertedCount: number;
  updatedCount: number;
  failedCount: number;
  errorCode?: string;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function advisoryLockKey(externalPageId: string): string {
  return createHash('sha256').update(`social-media-analytics:facebook-page:${externalPageId}`).digest().readBigInt64BE(0).toString();
}

function resultFromLog(status: SyncServiceResult['status'], logId: string, pagesFetched: number, row?: SyncLogRow, errorCode?: string): SyncServiceResult {
  return {
    status,
    syncLogId: logId,
    pagesFetched,
    fetchedCount: row?.fetched_count ?? 0,
    insertedCount: row?.inserted_count ?? 0,
    updatedCount: row?.updated_count ?? 0,
    failedCount: row?.failed_count ?? 0,
    ...(errorCode ? { errorCode } : {}),
  };
}

function safeErrorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null) {
    const candidate = error as { code?: unknown; details?: { metaCode?: unknown } };
    if (typeof candidate.code === 'string' && /^[A-Z0-9_]{1,80}$/.test(candidate.code)) return candidate.code;
    if (typeof candidate.details?.metaCode === 'number' && Number.isInteger(candidate.details.metaCode)) {
      return `META_API_ERROR_${candidate.details.metaCode}`;
    }
  }
  return 'SYNC_OPERATION_FAILED';
}

function isHardPersistenceFailure(result: PostPersistenceResult): boolean {
  return result.errors.some((error) => error.code === 'PAGE_INTEGRITY_ERROR' || error.code === 'BATCH_ROLLED_BACK');
}

function committedPostCount(row: SyncLogRow): number {
  return row.inserted_count + row.updated_count;
}

export class SyncService {
  private readonly dependencies: SyncServiceDependencies;

  constructor(dependencies: SyncServiceDependencies) {
    this.dependencies = dependencies;
  }

  async run(signal?: AbortSignal): Promise<SyncServiceResult> {
    let config: SyncConfig;
    try {
      config = this.dependencies.loadConfig();
    } catch (error) {
      return { status: 'failed', pagesFetched: 0, fetchedCount: 0, insertedCount: 0, updatedCount: 0, failedCount: 0, errorCode: safeErrorCode(error) };
    }

    let page: SyncPage;
    try {
      page = await this.dependencies.resolvePage(config.pageId);
    } catch (error) {
      return { status: 'failed', pagesFetched: 0, fetchedCount: 0, insertedCount: 0, updatedCount: 0, failedCount: 0, errorCode: safeErrorCode(error) };
    }
    if (page.externalPageId !== config.pageId) {
      return { status: 'failed', pagesFetched: 0, fetchedCount: 0, insertedCount: 0, updatedCount: 0, failedCount: 0, errorCode: 'PAGE_RESOLUTION_MISMATCH' };
    }

    const lockKey = advisoryLockKey(page.externalPageId);
    let lockClient: SyncServiceClient | undefined;
    let lockAcquired = false;
    let lockAttempted = false;
    let lockResultKnown = false;
    let logId: string | undefined;
    let checkpoint: SyncCheckpoint | null = null;
    let checkpointOwnerRunId: string | undefined;
    let pagesFetched = 0;
    let failedRows = 0;
    let recoverableFailures = 0;
    let hasMorePages = false;
    let completedPagination = false;
    let stoppedErrorCode: string | undefined;

    try {
      lockClient = await this.dependencies.pool.connect();
      lockAttempted = true;
      const lockResult = await lockClient.query<{ acquired: boolean }>(
        'SELECT pg_try_advisory_lock($1::bigint) AS acquired;',
        [lockKey]
      );
      lockResultKnown = true;
      lockAcquired = lockResult.rows[0]?.acquired === true;
      if (!lockAcquired) {
        return { status: 'already_running', pagesFetched: 0, fetchedCount: 0, insertedCount: 0, updatedCount: 0, failedCount: 0 };
      }

      const checkpointStore = this.dependencies.createCheckpointStore(config);
      try {
        checkpoint = await checkpointStore.read();
      } catch (error) {
        if (!(error instanceof CorruptedCheckpointError)) throw error;
        stoppedErrorCode = error.code;
      }

      let log: SyncLogRow | undefined;
      let checkpointOwnershipError: string | undefined;
      if (checkpoint && !stoppedErrorCode) {
        if (
          checkpoint.pageId !== config.pageId ||
          checkpoint.graphApiVersion !== config.graphApiVersion ||
          !UUID_PATTERN.test(checkpoint.syncRunId)
        ) {
          checkpointOwnershipError = 'CHECKPOINT_CONFIG_OR_RUN_MISMATCH';
        } else {
          const priorLog = await this.dependencies.syncLogRepository.getById(checkpoint.syncRunId, lockClient);
          if (
            priorLog?.id === checkpoint.syncRunId &&
            priorLog.status === 'running' &&
            priorLog.page_id === page.id
          ) {
            log = priorLog;
            checkpointOwnerRunId = priorLog.id;
          } else if (
            priorLog?.id === checkpoint.syncRunId &&
            priorLog.status === 'partial' &&
            priorLog.page_id === page.id
          ) {
            // A partial run may hand its continuation to a new running Sync Log only by atomic replacement.
            const adoptedLog = await this.dependencies.syncLogRepository.createRunningLog(page.id, lockClient);
            log = adoptedLog;
            logId = adoptedLog.id;
            try {
              const transferredCheckpoint: SyncCheckpoint = {
                ...checkpoint,
                syncRunId: adoptedLog.id,
                updatedAt: this.dependencies.now(),
              };
              await checkpointStore.write(transferredCheckpoint);
              checkpoint = transferredCheckpoint;
              checkpointOwnerRunId = adoptedLog.id;
            } catch (error) {
              checkpointOwnershipError = safeErrorCode(error);
            }
          } else {
            checkpointOwnershipError = 'CHECKPOINT_RUN_OWNERSHIP_UNVERIFIED';
          }
        }
      }
      log ??= await this.dependencies.syncLogRepository.createRunningLog(page.id, lockClient);
      logId ??= log.id;
      if (logId !== log.id) {
        checkpointOwnershipError = 'CHECKPOINT_RUN_OWNERSHIP_UNVERIFIED';
      }
      if (checkpointOwnershipError) stoppedErrorCode = checkpointOwnershipError;

      if (stoppedErrorCode) {
        await this.dependencies.syncLogRepository.recordError(logId, stoppedErrorCode, lockClient, [config.pageAccessToken]);
        const failed = await this.dependencies.syncLogRepository.complete(logId, 'failed', {
          committedPosts: committedPostCount(log), failedRows: 0, recoverableFailures: 0, hasMorePages: false,
        }, stoppedErrorCode, lockClient, [config.pageAccessToken]);
        return resultFromLog('failed', logId, 0, failed, stoppedErrorCode);
      }

      const graphClient = this.dependencies.createGraphClient(config);
      let continuationUrl = checkpoint?.continuationUrl;
      let pageOrdinal = checkpoint?.pageOrdinal ?? 1;
      let pageLoopFailure = false;

      for (let pagesThisRun = 0; pagesThisRun < config.maxPages; pagesThisRun += 1) {
        let metaPage: GraphSinglePageResult;
        try {
          metaPage = await graphClient.fetchPage(continuationUrl, signal);
        } catch (error) {
          stoppedErrorCode = safeErrorCode(error);
          recoverableFailures += 1;
          pageLoopFailure = true;
          await this.dependencies.syncLogRepository.recordError(logId, stoppedErrorCode, lockClient, [config.pageAccessToken]);
          break;
        }

        pagesFetched += 1;
        const mapped = this.dependencies.mapPosts(metaPage.posts, page.id);
        failedRows += mapped.failedCount;
        if (mapped.failedCount > 0) recoverableFailures += 1;
        const runTimestamp = this.dependencies.now();
        let pageCommitted = false;
        let pageBatchHardFailed = false;
        let pagePersistence: PostPersistenceResult | undefined;
        const batchClient = await this.dependencies.pool.connect();
        let transactionStarted = false;
        let transactionStartAttempted = false;
        let discardBatchClient = false;
        try {
          transactionStartAttempted = true;
          await batchClient.query('BEGIN');
          transactionStarted = true;
          pagePersistence = await this.dependencies.postRepository.persistPosts(mapped.posts, runTimestamp, batchClient);
          pageBatchHardFailed = isHardPersistenceFailure(pagePersistence);
          if (pageBatchHardFailed) throw new Error('POST_BATCH_ROLLED_BACK');

          await this.dependencies.syncLogRepository.incrementCounters(logId, {
            fetched: mapped.posts.length,
            inserted: pagePersistence.insertedCount,
            updated: pagePersistence.updatedCount,
            failed: mapped.failedCount + pagePersistence.failedCount,
          }, batchClient);
          await batchClient.query('COMMIT');
          transactionStarted = false;
          pageCommitted = true;
        } catch (error) {
          if (transactionStarted) {
            try {
              await batchClient.query('ROLLBACK');
              transactionStarted = false;
            } catch {
              // A client with uncertain transaction state must not return to the pool.
              discardBatchClient = true;
            }
          } else if (transactionStartAttempted) {
            discardBatchClient = true;
          }
          stoppedErrorCode = pageBatchHardFailed
            ? pagePersistence?.errors.find((item) => item.code === 'PAGE_INTEGRITY_ERROR' || item.code === 'BATCH_ROLLED_BACK')?.code
            : safeErrorCode(error);
          recoverableFailures += 1;
          pageLoopFailure = true;
          const failedCount = pageBatchHardFailed ? mapped.posts.length + mapped.failedCount : mapped.posts.length + mapped.failedCount;
          try {
            await this.dependencies.syncLogRepository.incrementCounters(logId, {
              fetched: mapped.posts.length,
              failed: failedCount,
            }, lockClient);
          } catch {
            // Counter failure is reflected by final status/error summary; never expose SQL details.
          }
          await this.dependencies.syncLogRepository.recordError(logId, stoppedErrorCode, lockClient, [config.pageAccessToken]);
        } finally {
          batchClient.release(discardBatchClient ? new Error('Batch transaction state is uncertain.') : undefined);
        }

        if (pageCommitted && pagePersistence) {
          failedRows += pagePersistence.failedCount;
          if (pagePersistence.failedCount > 0) recoverableFailures += 1;
        }

        if (pageLoopFailure) break;

        continuationUrl = metaPage.nextContinuationUrl ?? undefined;
        if (continuationUrl) {
          hasMorePages = true;
          try {
            await checkpointStore.write({
              formatVersion: CHECKPOINT_FORMAT_VERSION,
              pageId: page.externalPageId,
              graphApiVersion: config.graphApiVersion,
              syncRunId: logId,
              pageOrdinal: pageOrdinal + 1,
              continuationUrl,
              updatedAt: this.dependencies.now(),
            });
            checkpointOwnerRunId = logId;
          } catch (error) {
            stoppedErrorCode = safeErrorCode(error);
            recoverableFailures += 1;
            pageLoopFailure = true;
            await this.dependencies.syncLogRepository.recordError(logId, stoppedErrorCode, lockClient, [config.pageAccessToken]);
            break;
          }
          pageOrdinal += 1;
        } else {
          hasMorePages = false;
          completedPagination = true;
          break;
        }

        if (pagesThisRun + 1 >= config.maxPages) break;
      }

      if (!completedPagination && !pageLoopFailure && continuationUrl) hasMorePages = true;
      let finalStatus: 'success' | 'partial' | 'failed';
      const committed = committedPostCount(await this.dependencies.syncLogRepository.getById(logId, lockClient) ?? log);

      if (completedPagination && checkpointOwnerRunId && failedRows === 0 && recoverableFailures === 0) {
        try {
          if (checkpointOwnerRunId !== logId) throw Object.assign(new Error('CHECKPOINT_OWNER_MISMATCH'), { code: 'CHECKPOINT_OWNER_MISMATCH' });
          await checkpointStore.delete(logId);
          checkpointOwnerRunId = undefined;
        } catch (error) {
          stoppedErrorCode = safeErrorCode(error);
          recoverableFailures += 1;
          await this.dependencies.syncLogRepository.recordError(logId, stoppedErrorCode, lockClient, [config.pageAccessToken]);
        }
      }

      if (hasMorePages) {
        finalStatus = 'partial';
      } else if (recoverableFailures > 0 || failedRows > 0) {
        finalStatus = committed > 0 ? 'partial' : 'failed';
      } else if (completedPagination) {
        finalStatus = 'success';
      } else {
        finalStatus = committed > 0 ? 'partial' : 'failed';
      }

      const finalFacts: SyncCompletionFacts = {
        committedPosts: committed,
        failedRows,
        recoverableFailures,
        hasMorePages,
      };
      const finalLog = await this.dependencies.syncLogRepository.complete(
        logId,
        finalStatus,
        finalFacts,
        stoppedErrorCode ?? null,
        lockClient,
        [config.pageAccessToken]
      );
      return resultFromLog(finalStatus, logId, pagesFetched, finalLog, stoppedErrorCode);
    } catch (error) {
      stoppedErrorCode = safeErrorCode(error);
      if (logId && lockClient && lockAcquired) {
        try {
          await this.dependencies.syncLogRepository.recordError(logId, stoppedErrorCode, lockClient);
          const current = await this.dependencies.syncLogRepository.getById(logId, lockClient);
          const committed = current ? committedPostCount(current) : 0;
          const status = committed > 0 ? 'partial' : 'failed';
          const finalLog = await this.dependencies.syncLogRepository.complete(logId, status, {
            committedPosts: committed,
            failedRows,
            recoverableFailures: Math.max(1, recoverableFailures),
            hasMorePages,
          }, stoppedErrorCode, lockClient);
          return resultFromLog(status, logId, pagesFetched, finalLog, stoppedErrorCode);
        } catch {
          // Do not mask the primary safe result with database details.
        }
      }
      return {
        status: 'failed',
        ...(logId ? { syncLogId: logId } : {}),
        pagesFetched,
        fetchedCount: 0,
        insertedCount: 0,
        updatedCount: 0,
        failedCount: failedRows,
        errorCode: stoppedErrorCode,
      };
    } finally {
      if (lockClient) {
        let discardClient = lockAttempted && !lockResultKnown;
        if (lockAcquired) {
          try {
            const unlockResult = await lockClient.query<{ released: boolean }>(
              'SELECT pg_advisory_unlock($1::bigint) AS released;',
              [lockKey]
            );
            discardClient = unlockResult.rows[0]?.released !== true;
          } catch {
            discardClient = true;
          }
        }
        // A session-level lock survives returning a client to the pool; destroy that session if unlock is uncertain.
        lockClient.release(discardClient ? new Error('Advisory lock release failed.') : undefined);
      }
    }
  }
}

export async function createDefaultSyncService(): Promise<SyncService> {
  const [configModule, pageModule, graphModule, mapperModule, postModule, logModule, checkpointModule, dbModule] = await Promise.all([
    import('./syncConfig.js'),
    import('./pageRepository.js'),
    import('../meta/graphClient.js'),
    import('./postMapper.js'),
    import('./postRepository.js'),
    import('./syncLogRepository.js'),
    import('./checkpointStore.js'),
    import('../db/pool.js'),
  ]);
  const postRepository = new postModule.PostRepository(dbModule.pool);
  const syncLogRepository = new logModule.SyncLogRepository(dbModule.pool);
  return new SyncService({
    loadConfig: configModule.loadSyncConfig,
    resolvePage: pageModule.resolveFacebookPage,
    pool: dbModule.pool,
    createGraphClient: graphModule.createMetaGraphClient,
    mapPosts: mapperModule.mapMetaPosts,
    postRepository,
    syncLogRepository,
    createCheckpointStore: (config) => new checkpointModule.CheckpointStore(config),
    now: () => new Date().toISOString(),
  });
}
