import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createSeoWorker } from '../public/_worker.js';

async function runWorker(url: string, method = 'GET') {
  const worker = createSeoWorker({ 'Content-Security-Policy': "default-src 'self'", 'X-Frame-Options': 'DENY' });
  return worker.fetch(new Request(url, { method }), {
    ASSETS: {
      async fetch() {
        return new Response('shell', { headers: { 'Content-Type': 'text/html' } });
      },
    },
  });
}

test('edge worker redirects /super-admin from app/brand hosts to central.komafood.com.br preserving only tenant and finance', async () => {
  for (const host of ['app.komafood.com.br', 'komafood.com.br', 'www.komafood.com.br']) {
    for (const method of ['GET', 'HEAD']) {
      const res = await runWorker(
        `https://${host}/super-admin/sub?tenant=14&finance=1&token=secret123&password=bad`,
        method,
      );
      assert.equal(res.status, 308);
      const location = res.headers.get('Location');
      assert.equal(location, 'https://central.komafood.com.br/?tenant=14&finance=1');
      assert.equal(res.headers.get('Cache-Control'), 'no-store');
    }
  }

  const centralRes = await runWorker('https://central.komafood.com.br/super-admin');
  assert.equal(centralRes.status, 200);
});

test('SuperAdminGate keeps lazy isolation without importing superAdmin.css or useSuperAdminTheme', () => {
  const gate = readFileSync('src/super-admin/SuperAdminGate.tsx', 'utf8');
  assert.doesNotMatch(gate, /superAdmin\.css/);
  assert.doesNotMatch(gate, /useSuperAdminTheme/);
});

test('main.tsx never strips /super-admin via operational route normalization', () => {
  const main = readFileSync('src/main.tsx', 'utf8');
  assert.match(main, /if \(window\.location\.pathname\.startsWith\("\/super-admin"\)\) return false;/);
  assert.match(main, /&& !pathname\.startsWith\("\/super-admin"\)/);
});

test('SuperAdminFinance displays Custos incompletos once without duplication and Leads defaults to all events', () => {
  const finance = readFileSync('src/super-admin/SuperAdminFinance.tsx', 'utf8');
  const matches = finance.match(/Custos incompletos/g) ?? [];
  assert.equal(matches.length, 1);

  const leads = readFileSync('src/super-admin/SuperAdminLeadsTab.tsx', 'utf8');
  assert.match(leads, /useState\("all"\)/);
});

test('SuperAdminRestaurant360 avoids duplicate contract invite CTA and loading flash', () => {
  const r360 = readFileSync('src/super-admin/SuperAdminRestaurant360.tsx', 'utf8');
  const inviteMounts = r360.match(/<SuperAdminContractInviteCard/g) ?? [];
  assert.equal(inviteMounts.length, 1);
  assert.match(r360, /loading && !trial \? "Carregando…"/);
});
