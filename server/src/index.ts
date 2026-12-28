import { app } from './app.js';
import { env } from './config/env.js';
import { pool } from './db/pool.js';
import { shutdownBackend, type BackendLifecycleEvent } from './backendLifecycle.js';
import { loadSchedulerConfig, SchedulerConfigError, SCHEDULER_DEFAULTS } from './sync/schedulerConfig.js';
import { createDefaultSyncService } from './sync/syncService.js';
import { loadSyncConfig } from './sync/syncConfig.js';
import { runSyncReadinessCheck } from './sync/syncReadinessCheck.js';
import { createNodeCronTimer, SyncScheduler, type SchedulerEvent } from './sync/syncScheduler.js';

let activeScheduler: SyncScheduler | undefined;
let schedulerStartup: Promise<void> = Promise.resolve();
let shutdownGraceMs: number = SCHEDULER_DEFAULTS.shutdownGraceMs;
let shutdownPromise: Promise<void> | undefined;
let shuttingDown = false;

function writeSchedulerEvent(event: SchedulerEvent): void {
  console.info(JSON.stringify(event));
}

function writeLifecycleEvent(event: BackendLifecycleEvent): void {
  const line = JSON.stringify(event);
  if (event.event === 'BACKEND_SHUTDOWN_TIMEOUT' || event.event === 'BACKEND_SHUTDOWN_FAILED') {
    console.error(line);
  } else {
    console.info(line);
  }
}

async function startSchedulerIfEnabled(): Promise<void> {
  if (shuttingDown) return;
  let config;
  try {
    config = loadSchedulerConfig(process.env);
  } catch (error) {
    const errorCode = error instanceof SchedulerConfigError
      ? error.code
      : 'SCHEDULER_CONFIGURATION_INVALID';
    console.error(JSON.stringify({ event: 'SCHEDULER_CONFIGURATION_INVALID', errorCode }));
    return;
  }

  shutdownGraceMs = config.shutdownGraceMs;
  if (!config.enabled) return;
  if (shuttingDown) return;

  activeScheduler = new SyncScheduler({
    config,
    checkReadiness: async () => {
      const syncConfig = loadSyncConfig();
      return runSyncReadinessCheck(pool, syncConfig);
    },
    createService: () => createDefaultSyncService(),
    timer: createNodeCronTimer(),
    writeEvent: writeSchedulerEvent,
  });

  await activeScheduler.start();
}

async function stopSchedulerForShutdown(): Promise<void> {
  const startup = schedulerStartup;
  const scheduler = activeScheduler;
  if (scheduler) await scheduler.stop({ abort: true });
  await startup;
}

function closeHttpServer(): Promise<void> {
  return new Promise((resolve, reject) => {
    try {
      server.close((error) => {
        if (error) reject(error);
        else resolve();
      });
    } catch (error) {
      reject(error);
    }
  });
}

async function performShutdown(): Promise<void> {
  const result = await shutdownBackend({
    stopScheduler: () => stopSchedulerForShutdown(),
    closeHttpServer,
    closePool: () => pool.end(),
    graceMs: shutdownGraceMs,
    writeEvent: writeLifecycleEvent,
  });

  if (result.timedOut) {
    process.exit(1);
  }
  process.exitCode = result.exitCode;
}

function shutdown(signal: string): void {
  if (shutdownPromise) return;
  shuttingDown = true;
  console.info(`Received ${signal}; shutting down backend.`);
  shutdownPromise = performShutdown().catch(() => {
    console.error(JSON.stringify({ event: 'BACKEND_SHUTDOWN_FAILED', stage: 'lifecycle' }));
    process.exitCode = 1;
  });
}

const server = app.listen(env.port, '127.0.0.1', () => {
  console.info(`Backend listening on http://127.0.0.1:${env.port}`);
  schedulerStartup = startSchedulerIfEnabled().catch(() => {
    console.error(JSON.stringify({
      event: 'SCHEDULER_STARTUP_FAILED',
      errorCode: 'SCHEDULER_START_FAILED',
    }));
  });
});

process.once('SIGINT', () => shutdown('SIGINT'));
process.once('SIGTERM', () => shutdown('SIGTERM'));
if (process.platform === 'win32') {
  process.once('SIGBREAK', () => shutdown('SIGBREAK'));
}
