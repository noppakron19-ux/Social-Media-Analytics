export type BackendLifecycleEvent =
  | { event: 'BACKEND_SHUTDOWN_TIMEOUT' }
  | { event: 'BACKEND_SHUTDOWN_FAILED'; stage: 'scheduler' | 'http' | 'pool' | 'lifecycle' }
  | { event: 'BACKEND_SHUTDOWN_COMPLETED'; exitCode: 0 | 1 };

export interface BackendShutdownDependencies {
  stopScheduler(options: { abort: boolean }): Promise<void>;
  closeHttpServer(): Promise<void>;
  closePool(): Promise<void>;
  graceMs: number;
  writeEvent?: (event: BackendLifecycleEvent) => void;
  scheduleTimeout?: (callback: () => void, milliseconds: number) => () => void;
}

export interface BackendShutdownResult {
  exitCode: 0 | 1;
  timedOut: boolean;
  schedulerSettled: boolean;
  httpSettled: boolean;
  poolClosed: boolean;
}

function defaultScheduleTimeout(callback: () => void, milliseconds: number): () => void {
  const handle = setTimeout(callback, milliseconds);
  return () => clearTimeout(handle);
}

/**
 * Coordinates graceful shutdown: stop/abort the scheduler and close HTTP in
 * parallel, wait up to the grace budget, then close the shared pool once.
 * On timeout the pool is intentionally left untouched and a non-zero exit is
 * reported so the caller can terminate the process fail-closed.
 */
export async function shutdownBackend(
  dependencies: BackendShutdownDependencies
): Promise<BackendShutdownResult> {
  const scheduleTimeout = dependencies.scheduleTimeout ?? defaultScheduleTimeout;
  const emit = (event: BackendLifecycleEvent): void => {
    try {
      dependencies.writeEvent?.(event);
    } catch {
      // Logging must not block shutdown.
    }
  };

  let schedulerFailed = false;
  let httpFailed = false;
  let schedulerSettled = false;
  let httpSettled = false;

  const schedulerPromise = Promise.resolve()
    .then(() => dependencies.stopScheduler({ abort: true }))
    .then(
      () => {
        schedulerSettled = true;
      },
      () => {
        schedulerFailed = true;
        schedulerSettled = true;
      }
    );

  const httpPromise = Promise.resolve()
    .then(() => dependencies.closeHttpServer())
    .then(
      () => {
        httpSettled = true;
      },
      () => {
        httpFailed = true;
        httpSettled = true;
      }
    );

  const settledPromise = Promise.all([schedulerPromise, httpPromise]);
  let timeoutTriggered = false;
  let cancelTimeout = (): void => {};
  const timeoutPromise = new Promise<'timeout'>((resolve) => {
    cancelTimeout = scheduleTimeout(() => {
      timeoutTriggered = true;
      resolve('timeout');
    }, dependencies.graceMs);
  });

  const outcome = await Promise.race([
    settledPromise.then(() => 'settled' as const),
    timeoutPromise,
  ]);
  cancelTimeout();

  if (outcome === 'timeout' || timeoutTriggered) {
    emit({ event: 'BACKEND_SHUTDOWN_TIMEOUT' });
    return {
      exitCode: 1,
      timedOut: true,
      schedulerSettled,
      httpSettled,
      poolClosed: false,
    };
  }

  let exitCode: 0 | 1 = 0;
  if (schedulerFailed) {
    exitCode = 1;
    emit({ event: 'BACKEND_SHUTDOWN_FAILED', stage: 'scheduler' });
  }
  if (httpFailed) {
    exitCode = 1;
    emit({ event: 'BACKEND_SHUTDOWN_FAILED', stage: 'http' });
  }

  let poolClosed = false;
  try {
    await dependencies.closePool();
    poolClosed = true;
  } catch {
    exitCode = 1;
    emit({ event: 'BACKEND_SHUTDOWN_FAILED', stage: 'pool' });
  }

  emit({ event: 'BACKEND_SHUTDOWN_COMPLETED', exitCode });
  return {
    exitCode,
    timedOut: false,
    schedulerSettled,
    httpSettled,
    poolClosed,
  };
}
