const flights = new Map<string, Promise<Response>>();

export function invalidateSnapshotReads() { flights.clear(); }

/** A single short retry for transient transport failures on snapshot reads. */
export async function retrySnapshotConnection<T>(
  read: (signal: AbortSignal) => Promise<T>,
  signal: AbortSignal,
  initialSignal = signal,
): Promise<T> {
  try {
    return await read(initialSignal);
  } catch (error) {
    const firstAttemptTimedOut = initialSignal.aborted && initialSignal.reason?.name === 'TimeoutError';
    if (!(error instanceof TypeError || firstAttemptTimedOut)
      || signal.aborted || globalThis.navigator?.onLine === false) throw error;
    await new Promise<void>(resolve => setTimeout(resolve, 300));
    signal.throwIfAborted();
    return read(signal);
  }
}

/** Small JSON snapshots only; SSE and binary transfers use native fetch. */
export function snapshotFetch(
  input: string,
  init: RequestInit = {},
  { retryConnectionError = false }: { retryConnectionError?: boolean } = {},
): Promise<Response> {
  if ((init.method || 'GET').toUpperCase() !== 'GET') {
    invalidateSnapshotReads();
    return globalThis.fetch(input, init).finally(invalidateSnapshotReads);
  }
  const headers = [...new Headers(init.headers).entries()].sort(([a], [b]) => a.localeCompare(b));
  const key = JSON.stringify([input, headers, init.cache, init.credentials, retryConnectionError]);
  const shared = !init.signal && flights.get(key);
  if (shared) return shared.then(response => response.clone());
  const controller = new AbortController();
  const abort = () => controller.abort(init.signal?.reason);
  if (init.signal?.aborted) abort();
  else init.signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(() => controller.abort(new Error('SNAPSHOT_TIMEOUT')), 8000);
  const request = (async () => {
    const read = async (signal: AbortSignal) => {
      const response = await globalThis.fetch(input, { ...init, signal });
      // Consume a clone so the deadline covers slow bodies, too; each owner gets its own response.
      await response.clone().arrayBuffer();
      return response;
    };
    try {
      return await (retryConnectionError ? retrySnapshotConnection(read, controller.signal) : read(controller.signal));
    } finally {
      clearTimeout(timer);
      init.signal?.removeEventListener('abort', abort);
    }
  })();
  if (!init.signal) {
    flights.set(key, request);
    void request.finally(() => { if (flights.get(key) === request) flights.delete(key); }).catch(() => {});
  }
  return request.then(response => response.clone());
}
