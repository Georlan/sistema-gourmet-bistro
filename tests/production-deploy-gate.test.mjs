import assert from 'node:assert/strict';
import test from 'node:test';
import { main, waitForDeployment } from '../scripts/production-smoke.mjs';

const sha = 'a'.repeat(40);
const previous = 'b'.repeat(40);
const front = 'https://frontend.example.test';
const api = 'https://api.example.test';
const central = 'https://central.example.test';
const json = (body, status = 200) => Response.json(body, { status });

function gate(expectedApiSha, values, waitMs = 30_000) {
  let time = 0;
  const urls = [];
  const promise = waitForDeployment(front, api, {
    expectedFrontendSha: sha,
    expectedApiSha,
    waitMs,
    now: () => time,
    sleep: async ms => { time += ms; },
    probe: async (input, budget) => {
      urls.push(input);
      assert.ok(budget <= waitMs);
      const url = new URL(input);
      assert.ok(url.searchParams.has('probe'));
      const value = values(url, time);
      return url.origin === front ? json({ sha: value.slice(0, 12) }) : json({ deploymentGitSha: value });
    },
  });
  return { urls, promise, elapsed: () => time };
}

test('docs/frontend-only waits for Pages and never pins Railway', async () => {
  const run = gate('', (_, time) => time === 0 ? previous : sha);
  await run.promise;
  assert.equal(run.elapsed(), 10_000);
  assert.ok(run.urls.every(url => url.startsWith(front)));
});

test('mixed push waits for the same probe round; never accepts short API SHA', async () => {
  const run = gate(sha, (url, time) => {
    if (time === 0) return url.origin === front ? sha : previous;
    if (time === 10_000) return url.origin === front ? previous : sha;
    if (time === 20_000) return url.origin === front ? sha : sha.slice(0, 12);
    return sha;
  }, 40_000);
  await run.promise;
  assert.equal(run.elapsed(), 30_000);
  assert.equal(run.urls.length, 8);
});

test('a stale deploy fails with independent diagnostics at the deadline', async () => {
  const run = gate(sha, url => url.origin === front ? sha : previous, 21_000);
  await assert.rejects(run.promise, /Deploy não convergiu em 21s.*Frontend: esperado a{12}; observado a{12}.*API: esperado a{12}; observado b{40}/);
  assert.equal(run.elapsed(), 21_000);
});

test('invalid SHA fails before a network request', async () => {
  const run = gate('invalid', () => assert.fail('unexpected network'));
  await assert.rejects(run.promise, /SHA de API deve ter 40/);
  assert.deepEqual(run.urls, []);
});

const html = new Response(null, { headers: { 'content-type': 'text/html' } });
const appHtml = '<script src="/assets/app-fixture.js"></script>';
const corsHeaders = {
  'access-control-allow-origin': front,
  'access-control-allow-methods': 'GET, POST',
  'access-control-allow-headers': 'content-type,x-idempotency-key,x-koma-qa-token',
};
function smokeFixture(t, { release = false, assetErrors = 0, cors = 200, corsResponseHeaders = corsHeaders, ready = true, fakeStatus = 404, cache = 'no-store' } = {}) {
  const originalArgv = process.argv;
  process.argv = [...originalArgv, ...(release ? ['--deploy-gate'] : [])];
  t.after(() => { process.argv = originalArgv; });
  for (const [key, value] of Object.entries({
    KOMA_FRONTEND_URL: front, KOMA_API_URL: api, KOMA_CENTRAL_URL: central,
    KOMA_EXPECTED_FRONTEND_SHA: release ? sha : '', KOMA_EXPECTED_API_SHA: release ? sha : '',
    KOMA_FRONTEND_DEPLOY_WAIT_MS: '600000', KOMA_SMOKE_TIMEOUT_MS: '15000', KOMA_CORS_PATH: '/cardapio/pedidos',
  })) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  t.mock.method(console, 'log', () => {});
  const warnings = [];
  t.mock.method(console, 'warn', line => { warnings.push(line); });
  const originalTimer = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (fn, ms, ...args) => originalTimer(fn, ms === 15_000 ? 0 : ms, ...args));
  const methods = [];
  let attempts = 0, versions = 0;
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    methods.push(options.method);
    if (url.pathname === '/meta.json') {
      versions++;
      return json({ sha: sha.slice(0, 12) });
    }
    if (url.pathname === '/api/contracts/readiness') {
      return json({ deploymentGitSha: sha, ready, providerIdentityConfigured: true, legalVersion: 'fixture' });
    }
    if (url.pathname === '/health/live' || url.pathname === '/health/ready') return json({ status: 'ok' });
    if (url.pathname === '/cardapio/pedidos') {
      assert.equal(options.method, 'OPTIONS');
      assert.equal(options.headers['Access-Control-Request-Headers'], 'content-type,x-idempotency-key,x-koma-qa-token');
      return new Response(null, { status: cors, headers: corsResponseHeaders });
    }
    if (url.pathname === '/assets/app-fixture.js') {
      return new Response(null, { status: ++attempts <= assetErrors ? 404 : 200, headers: { 'content-type': 'application/javascript' } });
    }
    if (url.pathname.startsWith('/assets/')) return new Response(null, { status: fakeStatus, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
    if (url.origin === front && url.pathname === '/') {
      return new Response(appHtml, { headers: { 'content-type': 'text/html', 'cache-control': cache } });
    }
    return html.clone();
  });
  return { warnings, methods, attempts: () => attempts, versions: () => versions };
}

test('release rechecks exactly once after referenced asset 404 and reconfirms SHA', async t => {
  const f = smokeFixture(t, { release: true, assetErrors: 1 });
  await main();
  assert.equal(f.attempts(), 2);
  assert.equal(f.versions(), 2);
  assert.equal(f.warnings.length, 1);
  assert.ok(f.methods.every(method => ['GET', 'OPTIONS'].includes(method)));
});

test('persistent asset 404 still fails; periodic health has no SHA pinning or 404 retry', async t => {
  await t.test('release', async t => {
    const f = smokeFixture(t, { release: true, assetErrors: 2 });
    await assert.rejects(main(), /Asset \/assets\/app-fixture.js: HTTP 404/);
    assert.equal(f.attempts(), 2);
  });
  await t.test('health', async t => {
    const f = smokeFixture(t, { assetErrors: 1 });
    await assert.rejects(main(), /HTTP 404/);
    assert.equal(f.attempts(), 1);
    assert.equal(f.versions(), 0);
  });
});

test('CORS and legal readiness remain strict and are never hidden by an asset retry', async t => {
  for (const [options, error] of [
    [{ cors: 400 }, /Checkout CORS preflight: HTTP 400/],
    [{ corsResponseHeaders: { ...corsHeaders, 'access-control-allow-headers': 'content-type,x-idempotency-key' } }, /x-koma-qa-token ausente/],
    [{ ready: false }, /identidade jurídica/],
    [{ fakeStatus: 200 }, /deve retornar 404 real/],
    [{ cache: 'max-age=120' }, /cache-control inseguro/],
  ]) {
    await t.test(String(error), async t => {
      const f = smokeFixture(t, { release: true, ...options });
      await assert.rejects(main(), error);
      assert.equal(f.warnings.length, 0);
    });
  }
});

test('production smoke emits structured JSON trace when --json is passed', async t => {
  const originalArgv = process.argv;
  process.argv = [...originalArgv, '--json'];
  t.after(() => { process.argv = originalArgv; });
  for (const [key, value] of Object.entries({
    KOMA_FRONTEND_URL: front, KOMA_API_URL: api, KOMA_CENTRAL_URL: central,
    KOMA_EXPECTED_FRONTEND_SHA: '', KOMA_EXPECTED_API_SHA: '',
    KOMA_SMOKE_TIMEOUT_MS: '15000', KOMA_CORS_PATH: '/cardapio/pedidos',
  })) {
    const original = process.env[key];
    process.env[key] = value;
    t.after(() => { if (original === undefined) delete process.env[key]; else process.env[key] = original; });
  }
  const printed = [];
  t.mock.method(console, 'log', line => { printed.push(line); });
  t.mock.method(globalThis, 'fetch', async input => {
    const url = new URL(input);
    if (url.pathname === '/api/contracts/readiness') {
      return json({ deploymentGitSha: sha, ready: true, providerIdentityConfigured: true, legalVersion: 'fixture' });
    }
    if (url.pathname === '/health/live' || url.pathname === '/health/ready') return json({ status: 'ok' });
    if (url.pathname === '/cardapio/pedidos') return new Response(null, { status: 200, headers: corsHeaders });
    if (url.pathname === '/assets/app-fixture.js') {
      return new Response(null, { status: 200, headers: { 'content-type': 'application/javascript' } });
    }
    if (url.pathname.startsWith('/assets/')) {
      return new Response(null, { status: 404, headers: { 'content-type': 'text/plain', 'cache-control': 'no-store' } });
    }
    if (url.origin === front && url.pathname === '/') {
      return new Response(appHtml, { headers: { 'content-type': 'text/html', 'cache-control': 'no-store' } });
    }
    return html.clone();
  });

  await main();
  assert.equal(printed.length, 1);
  const trace = JSON.parse(printed[0]);
  assert.equal(trace.schema_version, '1.0');
  assert.equal(trace.command, 'production-smoke');
  assert.equal(trace.mode, 'read');
  assert.equal(trace.ok, true);
  assert.ok(trace.steps.some(s => s.name === 'checkoutCors' && s.status === 'ok'));
});
