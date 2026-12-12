import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchOnlineOrdersControl, invalidateOnlineOrdersControlCache } from '../src/components/caixa/online-menu/onlineOrdersControlClient';

test('uma resposta lenta não substitui o controle já atualizado nem contamina outra sessão', async () => {
  const original = globalThis.fetch;
  const pending: Array<(value: Response) => void> = [];
  globalThis.fetch = () => new Promise<Response>(resolve => pending.push(resolve));
  const read = (token: string, force = false) => fetchOnlineOrdersControl('https://qa.invalid', token, { force });
  try {
    const old = read('A');
    const other = read('B');
    const latest = read('A', true);
    assert.equal(pending.length, 3);
    pending[2](Response.json({ auto_accept: true }));
    await latest;
    pending[0](Response.json({ auto_accept: false }));
    pending[1](Response.json({ auto_accept: false }));
    await Promise.all([old, other]);
    assert.equal((await read('A')).payload?.auto_accept, true);
    assert.equal((await read('B')).payload?.auto_accept, false);
    assert.equal(pending.length, 3);
  } finally {
    invalidateOnlineOrdersControlCache();
    globalThis.fetch = original;
  }
});
