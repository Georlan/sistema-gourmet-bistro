import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Miniflare } from 'miniflare';
import { build } from 'esbuild';
import { exportSnapshotFromDurableStore, importSnapshotIntoDurableStore, reconcileKvSnapshot } from './migration.mjs';

test('KV snapshot reconciliation drops expired, transient, and orphaned tokens while preserving grant deadlines', async () => {
  const nowSec = 1_800_000_000;
  const entries = [
    { key: 'grant:100:g1', value: '{"clientId":"chatgpt"}', expiration: nowSec + 1800 },
    { key: 'token:100:g1:t1', value: '{"access":true}', expiration: nowSec + 600 },
    // Orphan token whose grant was already deleted (revoked) in KV eventual consistency
    { key: 'token:100:g-revoked:t2', value: '{"access":true}', expiration: nowSec + 500 },
    { key: 'grant:100:g-expired', value: '{"clientId":"dot"}', expiration: nowSec - 10 },
    { key: 'receipt:abc:1', value: '{"cipher":[]}', expiration: nowSec + 15 },
    { key: 'cimd:chatgpt', value: '{"client_name":"ChatGPT"}', expiration: nowSec + 86_000 },
  ];

  const reconciled = await reconcileKvSnapshot(entries, nowSec);
  assert.deepEqual(reconciled.entries.map(e => e.key), [
    'grant:100:g1',
    'token:100:g1:t1',
    'cimd:chatgpt',
  ]);
  assert.equal(reconciled.entries[0].expiration, nowSec + 1800);
  assert.deepEqual(reconciled.dropped, { expired: 1, orphanTokens: 1, transient: 1 });
  assert.deepEqual(reconciled.manifest.countsByPrefix, { grant: 1, token: 1, cimd: 1 });
  assert.equal(reconciled.manifest.minExpires, nowSec + 600);
  assert.equal(reconciled.manifest.maxExpires, nowSec + 86_000);
  assert.match(reconciled.manifest.manifestSha256, /^[a-f0-9]{64}$/);
  assert.equal(JSON.stringify(reconciled.manifest).includes('g1'), false);
});

test('KV -> Durable Object migration and reverse rollback preserve manifests and active grants in Miniflare SQLite DO', async t => {
  const script = await build({
    entryPoints: ['worker.mjs'],
    bundle: true,
    external: ['cloudflare:*'],
    format: 'esm',
    write: false,
  });
  const mf = new Miniflare({
    workers: [{
      config: {
        name: 'migration-fixture',
        compatibilityDate: '2026-07-01',
        compatibilityFlags: ['global_fetch_strictly_public'],
        exports: { OAuthState: { type: 'durable-object', storage: 'sqlite' } },
        manifest: {
          mainModule: 'worker.mjs',
          modules: { 'worker.mjs': { type: 'esm', contents: script.outputFiles[0].text } },
        },
        env: {
          OAUTH_AUTHORITY: { type: 'text', value: 'durable-production' },
          OAUTH_STATE: { type: 'durable-object', worker: 'migration-fixture', exportName: 'OAuthState' },
          ISSUER: { type: 'text', value: 'https://issuer.example.com' },
          RESOURCE: { type: 'text', value: 'https://resource.example.com/mcp' },
          MCP_CLIENT_ID: { type: 'text', value: 'https://client.example.com/meta' },
          MCP_REDIRECT_URI: { type: 'text', value: 'https://client.example.com/cb' },
          GITHUB_OPERATOR_ID: { type: 'text', value: '73123' },
          GITHUB_CLIENT_ID: { type: 'text', value: 'fixture' },
          GITHUB_CLIENT_SECRET: { type: 'text', value: 'fixture' },
          INTROSPECTION_SECRET: { type: 'text', value: 'fixture-introspect' },
          MIGRATION_SECRET: { type: 'text', value: 'fixture-migrate-secret' },
        },
      },
    }],
  });
  t.after(() => mf.dispose());

  const future = Math.floor(Date.now() / 1000) + 3600;
  const kvSnapshot = [
    { key: 'grant:73123:g1', value: JSON.stringify({ id: 'g1', userId: '73123' }), expiration: future },
    { key: 'token:73123:g1:t1', value: JSON.stringify({ id: 't1', grantId: 'g1' }), expiration: future - 3000 },
    { key: 'token:73123:g-revoked:t2', value: JSON.stringify({ id: 't2', grantId: 'g-revoked' }), expiration: future - 3000 },
  ];

  const badAuth = await mf.dispatchFetch('https://issuer.example.com/admin/migration', {
    method: 'POST',
    headers: { Authorization: 'Bearer wrong', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'export-manifest' }),
  });
  assert.equal(badAuth.status, 401);

  const importedRes = await mf.dispatchFetch('https://issuer.example.com/admin/migration', {
    method: 'POST',
    headers: { Authorization: 'Bearer fixture-migrate-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'import-entries', entries: kvSnapshot }),
  });
  assert.equal(importedRes.status, 200);
  const imported = await importedRes.json();
  assert.equal(imported.imported, 2);
  assert.equal(imported.dropped.orphanTokens, 1);

  const verifyRes = await mf.dispatchFetch('https://issuer.example.com/admin/migration', {
    method: 'POST',
    headers: { Authorization: 'Bearer fixture-migrate-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'verify-manifest', entries: kvSnapshot }),
  });
  assert.equal(verifyRes.status, 200);
  const verified = await verifyRes.json();
  assert.equal(verified.ok, true);

  // Reverse export for DO -> KV rollback preserves active grants & tokens
  const reverseRes = await mf.dispatchFetch('https://issuer.example.com/admin/migration', {
    method: 'POST',
    headers: { Authorization: 'Bearer fixture-migrate-secret', 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'export-snapshot' }),
  });
  assert.equal(reverseRes.status, 200);
  const reversed = await reverseRes.json();
  assert.equal(reversed.entries.length, 2);
  assert.equal(reversed.manifest.manifestSha256, imported.manifest.manifestSha256);

  // Direct store roundtrip sanity check
  const memory = new Map();
  const mockStore = {
    async put(k, v, opts) { memory.set(k, { value: v, expiration: opts?.expiration ?? null }); },
    async get(k) { return memory.get(k)?.value ?? null; },
    async list({ prefix = '' } = {}) {
      const keys = [...memory.entries()]
        .filter(([k]) => k.startsWith(prefix))
        .map(([name, item]) => ({ name, ...(item.expiration !== null ? { expiration: item.expiration } : {}) }));
      return { keys, list_complete: true, cursor: '' };
    },
  };
  await importSnapshotIntoDurableStore(mockStore, reversed.entries);
  const reExported = await exportSnapshotFromDurableStore(mockStore);
  assert.equal(reExported.manifest.manifestSha256, imported.manifest.manifestSha256);
});
