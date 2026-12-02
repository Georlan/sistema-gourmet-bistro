import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from "node:fs";
import { forwardOperatorBrowser } from '../functions/operator-browser-gateway.mjs';
import { createSeoWorker } from '../public/_worker.js';

const appOrigin = 'https://app.komafood.com.br';
const apiOrigin = 'https://qa-api.example.test';
const cookieName = '__Host-koma-operator-browser';
const testCookie = cookieName + '=' + 'a'.repeat(43);
function request(path = '/api/operator-browser/resume', { origin = appOrigin, method = 'POST', headers = {}, body = '{}' }: { origin?: string; method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new Request(appOrigin + path, { method, headers: { Origin: origin, 'Content-Type': 'application/json', ...headers }, body: method === 'POST' ? body : undefined });
}
const config = { enabled: true, appOrigin, apiOrigin, edgeKey: 'qa-only', upstream: async () => { throw new Error('not implemented'); } };

test('off, unknown path and independent browser origin fail closed before transport', async () => {
  let calls = 0;
  const opts = { ...config, upstream: async () => { calls++; return new Response(null, { status: 500 }); } };
  assert.equal((await forwardOperatorBrowser(request(), { ...opts, enabled: false })).status, 404);
  assert.equal((await forwardOperatorBrowser(request('/api/operator-browser/not-defined'), opts)).status, 404);
  assert.equal((await forwardOperatorBrowser(request('/api/operator-browser/resume?restaurante_id=55'), opts)).status, 404);
  assert.equal((await forwardOperatorBrowser(request(undefined, { origin: 'https://other.example.test' }), opts)).status, 403);
  assert.equal((await forwardOperatorBrowser(request(undefined, { method: 'GET' }), opts)).status, 403);
  assert.equal((await forwardOperatorBrowser(request(undefined, { body: 'a'.repeat(8193) }), opts)).status, 413);
  assert.equal(calls, 0);
});

test('fixed upstream: only auth cookie, no caller authorization, no broad cookie or cache', async () => {
  const resp = await forwardOperatorBrowser(
    request(undefined, { headers: { Cookie: `unrelated=not-forwarded; ${testCookie}`, Authorization: 'Bearer not-forwarded' } }),
    { ...config, upstream: async (url, init) => {
      assert.equal(url.href, apiOrigin + '/api/operator-browser/resume');
      assert.equal(init.headers.get('Cookie'), testCookie);
      assert.equal(init.headers.get('Authorization'), null);
      assert.equal(init.headers.get('X-Koma-Operator-Edge'), 'qa-only');
      assert.equal(init.redirect, 'manual');
      assert.equal(await init.body.text(), '{}');
      const headers = new Headers({ 'Content-Type': 'application/json' });
      headers.append('Set-Cookie', testCookie + '; Path=/; Secure; HttpOnly; SameSite=Lax');
      headers.append('Set-Cookie', cookieName + '=wrong; Path=/; Secure; HttpOnly; Domain=komafood.com.br');
      return new Response('{"kind":"login"}', { headers });
    } },
  );
  assert.equal(resp.status, 200);
  assert.equal(resp.headers.get('Cache-Control'), 'private, no-store');
  assert.equal(resp.headers.getSetCookie().length, 1);
  assert.equal(await resp.text(), '{"kind":"login"}');
});


test('upstream redirect is rejected without following it or forwarding its headers', async () => {
  let calls = 0;
  const response = await forwardOperatorBrowser(request(), {
    ...config,
    upstream: async (_url, init) => {
      calls++;
      assert.equal(init.redirect, 'manual');
      return new Response(null, { status: 307, headers: {
        Location: 'https://outside.example.test',
      } });
    },
  });
  assert.equal(calls, 1);
  assert.equal(response.status, 502);
  assert.equal(response.headers.get('Location'), null);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
});

test('Pages worker leaves production unarmed and refuses preview that points at production', async () => {
  const settings = {
    KOMA_BROWSER_SESSION_QA_ORIGIN: 'https://qa.sistema-gourmet-bistro.pages.dev',
    KOMA_BROWSER_SESSION_EDGE_KEY: 'synthetic-edge-key',
    ASSETS: { fetch: async () => { throw new Error('auth path must not serve static assets'); } },
  };
  const worker = createSeoWorker();
  assert.equal((await worker.fetch(request(), settings)).status, 404);
  const origin = settings.KOMA_BROWSER_SESSION_QA_ORIGIN;
  const result = await worker.fetch(new Request(origin + '/api/operator-browser/resume', {
    method: 'POST', headers: { Origin: origin, 'Content-Type': 'application/json' }, body: '{}',
  }), { ...settings, KOMA_BROWSER_SESSION_ENABLED: 'true' });
  assert.equal(result.status, 404);
});

test('Pages manifest invokes the worker for browser auth routes and nothing broader', () => {
  const configured = JSON.parse(readFileSync(new URL('../public/_routes.json', import.meta.url), 'utf8'));
  for (const path of ['login', 'resume', 'forget']) {
    const target = '/api/operator-browser/' + path;
    assert.ok(configured.include.some((match: string) =>
      match === target || (match === '/api/operator-browser/*' && target.startsWith(match.slice(0, -1)))));
    assert.ok(!configured.exclude.includes(target));
  }
  assert.ok(!configured.include.includes('/api/*'));
});
