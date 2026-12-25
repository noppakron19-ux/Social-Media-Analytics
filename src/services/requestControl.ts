export interface MutableRef<T> {
  current: T;
}

/** Invalidates the current request and returns the generation for the next state owner. */
export function invalidateLatestRequest(
  sequenceRef: MutableRef<number>,
  controllerRef: MutableRef<AbortController | null>
): number {
  controllerRef.current?.abort();
  controllerRef.current = null;
  sequenceRef.current += 1;
  return sequenceRef.current;
}

/** Starts a new request generation after aborting the previous one. */
export function beginLatestRequest(
  sequenceRef: MutableRef<number>,
  controllerRef: MutableRef<AbortController | null>
): number {
  return invalidateLatestRequest(sequenceRef, controllerRef);
}

export function isLatestRequest(sequenceRef: MutableRef<number>, requestId: number): boolean {
  return sequenceRef.current === requestId;
}

export function getCachedValue<K, V>(cache: Map<K, V>, key: K, skipCache: boolean): V | undefined {
  return skipCache ? undefined : cache.get(key);
}
