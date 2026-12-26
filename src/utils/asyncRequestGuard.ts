export interface AsyncRequestToken {
  readonly seq: number;
  readonly signal: AbortSignal;
}

export interface AsyncRequestGuard {
  /** Aborts any in-flight request and issues a fresh generation token + AbortSignal. */
  next: () => AsyncRequestToken;
  /** Returns true only when `token` is still the latest request and has not been aborted. */
  isCurrent: (token: AsyncRequestToken) => boolean;
  /** Aborts the current in-flight request and invalidates pending completions. */
  abort: () => void;
}

export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError')
    || (error instanceof Error && error.name === 'AbortError')
  );
}

/**
 * Coordinates AbortController cancellation + monotonic generation tokens so
 * stale async responses (from previous filters or tenants) can never overwrite
 * the active screen state.
 */
export function createAsyncRequestGuard(): AsyncRequestGuard {
  let seq = 0;
  let controller: AbortController | null = null;

  return {
    next(): AsyncRequestToken {
      controller?.abort();
      const nextController = new AbortController();
      controller = nextController;
      seq += 1;
      return { seq, signal: nextController.signal };
    },
    isCurrent(token: AsyncRequestToken): boolean {
      return token.seq === seq && !token.signal.aborted;
    },
    abort(): void {
      seq += 1;
      controller?.abort();
      controller = null;
    },
  };
}
