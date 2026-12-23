export function createCoalescedRefresh(read: (trailing: boolean) => Promise<void>) {
  let flight: Promise<void> | null = null;
  let dirty = false;
  const refresh = (): Promise<void> => {
    if (flight) { dirty = true; return flight; }
    flight = (async () => {
      let trailing = false;
      do {
        dirty = false;
        await read(trailing);
        trailing = true;
      } while (dirty);
    })().finally(() => { flight = null; });
    return flight;
  };
  return refresh;
}
