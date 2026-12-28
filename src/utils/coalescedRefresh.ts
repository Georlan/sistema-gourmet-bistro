export function createCoalescedRefresh(read: (trailing: boolean) => Promise<void>) {
  let flight: Promise<void> | null = null;
  let dirty = false;

  async function drain() {
    try {
      let trailing = false;
      do {
        dirty = false;
        await read(trailing);
        trailing = true;
      } while (dirty);
    } finally {
      // Release in the same microtask as the last dirty check. A chained
      // .finally() would let an update join a loop that has already exited.
      flight = null;
    }
  }

  return (): Promise<void> => {
    if (flight) { dirty = true; return flight; }
    // Publish before invoking read, including synchronous failures or hints.
    let resolve!: () => void;
    let reject!: (reason: unknown) => void;
    const current = new Promise<void>((ok, fail) => { resolve = ok; reject = fail; });
    flight = current;
    void drain().then(resolve, reject);
    return current;
  };
}
