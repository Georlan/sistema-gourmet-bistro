import assert from 'node:assert/strict';
import test from 'node:test';
import { clearPublicMenuCache, fetchPublicMenu } from '../src/cardapio/publicMenuClient';

test('invalidating a shared menu aborts its request and stale JSON cannot replace a fresh response', async (t) => {
  const request = { apiBaseUrl: 'https://qa.invalid', identifier: 'qa' };
  let pending!: (value: Response) => void;
  let signal: AbortSignal | undefined;
  const response = (id: number) => Response.json({ restaurante: { id }, produtos: [], categorias: [] });
  const fetchMock = t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    if (signal) return Promise.resolve(response(992));
    signal = init.signal!;
    return new Promise<Response>((resolve) => { pending = resolve; });
  });
  try {
    const stale = fetchPublicMenu(request);
    assert.equal(stale, fetchPublicMenu(request));
    clearPublicMenuCache();
    assert.equal(signal?.aborted, true);
    const fresh = await fetchPublicMenu(request);
    pending(response(991));
    await assert.rejects(stale, { name: 'AbortError' });
    assert.equal((await fetchPublicMenu(request)).restaurante.id, 992);
    assert.equal(fresh.restaurante.id, 992);
    assert.equal(fetchMock.mock.callCount(), 2);
  } finally {
    clearPublicMenuCache();
  }
});

test('a stalled catalog releases the shared request after 20 s so retry can reconnect', async (t) => {
  const request = { apiBaseUrl: 'https://qa.invalid', identifier: 'retry' };
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let online = false;
  const fetchMock = t.mock.method(globalThis, 'fetch', (_url: string, init: RequestInit) => {
    if (online) return Promise.resolve(Response.json({ restaurante: { id: 992 }, produtos: [], categorias: [] }));
    return new Promise<Response>((_, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason), { once: true });
    });
  });
  try {
    const stalled = fetchPublicMenu(request);
    t.mock.timers.tick(19_999);
    assert.equal(fetchPublicMenu(request), stalled);
    t.mock.timers.tick(1);
    await assert.rejects(stalled, { name: 'AbortError' });
    online = true;
    assert.equal((await fetchPublicMenu(request)).restaurante.id, 992);
    assert.equal(fetchMock.mock.callCount(), 2);
  } finally {
    clearPublicMenuCache();
  }
});
