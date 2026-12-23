#!/usr/bin/env node
/**
 * Controlled KV <-> Durable Object SQLite migration & cutover runner for KÔMA MCP OAuth Worker.
 * Supports remote admin API (--freeze, --import-do, --verify-parity, --unfreeze, --rollback-export-do)
 * and a zero-production-impact local Miniflare simulation (--simulate-local).
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Miniflare } from 'miniflare';
import { build } from 'esbuild';
import { exportSnapshotFromDurableStore, importSnapshotIntoDurableStore, reconcileKvSnapshot, verifyParity } from './migration.mjs';

function parseArgs(argv) {
  const opts = {
    simulateLocal: false,
    dryRun: false,
    action: '',
    issuer: process.env.KOMA_MCP_ISSUER || '',
    secret: process.env.MIGRATION_SECRET || '',
    input: '',
    output: '',
  };
  for (let i = 2; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--simulate-local') opts.simulateLocal = true;
    else if (a === '--dry-run') opts.dryRun = true;
    else if (['--freeze', '--unfreeze', '--status', '--import-do', '--verify-parity', '--rollback-export-do'].includes(a)) {
      opts.action = a.slice(2);
    } else if (a === '--issuer') opts.issuer = String(argv[++i] || '');
    else if (a === '--input') opts.input = String(argv[++i] || '');
    else if (a === '--output') opts.output = String(argv[++i] || '');
  }
  return opts;
}

async function callMigrationAdmin(issuerUrl, secret, action, body = {}) {
  if (!issuerUrl || !secret) {
    throw new Error('KOMA_MCP_ISSUER and MIGRATION_SECRET are required for remote admin actions.');
  }
  const endpoint = `${issuerUrl.replace(/\/+$/, '')}/admin/migration`;
  const res = await fetch(endpoint, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${secret}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify({ action, ...body }),
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { rawStatus: res.status }; }
  if (!res.ok) {
    throw new Error(`Admin action '${action}' failed with HTTP ${res.status}: ${JSON.stringify(json)}`);
  }
  return json;
}

async function runLocalSimulation() {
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
        name: 'cutover-sim',
        compatibilityDate: '2026-07-01',
        compatibilityFlags: ['global_fetch_strictly_public'],
        exports: { OAuthState: { type: 'durable-object', storage: 'sqlite' } },
        manifest: {
          mainModule: 'worker.mjs',
          modules: { 'worker.mjs': { type: 'esm', contents: script.outputFiles[0].text } },
        },
        env: {
          OAUTH_AUTHORITY: { type: 'text', value: 'durable-production' },
          OAUTH_STATE: { type: 'durable-object', worker: 'cutover-sim', exportName: 'OAuthState' },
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

  try {
    const admin = (action, body = {}) => mf.dispatchFetch('https://issuer.example.com/admin/migration', {
      method: 'POST',
      headers: { Authorization: 'Bearer fixture-migrate-secret', 'Content-Type': 'application/json' },
      body: JSON.stringify({ action, ...body }),
    });

    const future = Math.floor(Date.now() / 1000) + 3600;
    const kvSnapshot = [
      { key: 'grant:73123:g1', value: JSON.stringify({ id: 'g1', userId: '73123' }), expiration: future },
      { key: 'token:73123:g1:t1', value: JSON.stringify({ id: 't1', grantId: 'g1' }), expiration: future - 3000 },
      { key: 'token:73123:g-revoked:t2', value: JSON.stringify({ id: 't2', grantId: 'g-revoked' }), expiration: future - 3000 },
      { key: 'cimd:chatgpt', value: JSON.stringify({ client_id: 'https://client.example.com/meta' }), expiration: future + 7200 },
    ];

    // 1. Freeze traffic -> 503 with Retry-After, no 401
    const freezeRes = await admin('freeze', { reason: 'sim_cutover' });
    assert.equal(freezeRes.status, 200);
    const blockedToken = await mf.dispatchFetch('https://issuer.example.com/token', {
      method: 'POST',
      body: 'grant_type=refresh_token&refresh_token=dummy',
    });
    assert.equal(blockedToken.status, 503);
    assert.equal((await blockedToken.json()).reason, 'migration_freeze');

    // 2. Atomic import + parity verification
    const importRes = await admin('import-entries', { entries: kvSnapshot });
    assert.equal(importRes.status, 200);
    const importJson = await importRes.json();
    assert.equal(importJson.atomic, true);
    assert.equal(importJson.imported, 3);
    assert.equal(importJson.dropped.orphanTokens, 1);

    const verifyRes = await admin('verify-manifest', { entries: kvSnapshot });
    const verifyJson = await verifyRes.json();
    assert.equal(verifyJson.ok, true);

    // 3. Rollback export directly from DO state (never stale KV)
    const rollbackRes = await admin('export-snapshot');
    const rollbackJson = await rollbackRes.json();
    const parity = await verifyParity(kvSnapshot, rollbackJson.entries);
    assert.equal(parity.ok, true);

    // 4. Unfreeze resumes normal handling
    const unfreezeRes = await admin('unfreeze');
    assert.equal(unfreezeRes.status, 200);

    // 5. Interrupted write simulation on DurableStore throws & leaves zero partial entries
    const memoryWrites = [];
    const txStore = {
      data: new Map(),
      async putBatch(entries, hookPerEntry) {
        const snapshot = new Map(this.data);
        try {
          for (const item of entries) {
            if (hookPerEntry) hookPerEntry(item);
            this.data.set(item.key, item);
            memoryWrites.push(item.key);
          }
        } catch (err) {
          this.data = snapshot;
          throw err;
        }
      },
    };
    let count = 0;
    await assert.rejects(
      () => importSnapshotIntoDurableStore(txStore, kvSnapshot, Math.floor(Date.now() / 1000), {
        atomic: true,
        hookPerEntry: () => {
          count += 1;
          if (count === 2) throw new Error('simulated_mid_batch_interruption');
        },
      }),
      /simulated_mid_batch_interruption/,
    );
    assert.equal(txStore.data.size, 0, 'interrupted atomic import must roll back all partial entries');

    const emptyKvCheck = await reconcileKvSnapshot(kvSnapshot);
    const exportSanity = await exportSnapshotFromDurableStore({
      async get(k) { return rollbackJson.entries.find(e => e.key === k)?.value ?? null; },
      async list({ prefix = '' } = {}) {
        return {
          keys: rollbackJson.entries
            .filter(e => e.key.startsWith(prefix))
            .map(e => ({ name: e.key, expiration: e.expiration })),
          list_complete: true,
          cursor: '',
        };
      },
    });
    assert.equal(exportSanity.manifest.manifestSha256, emptyKvCheck.manifest.manifestSha256);

    console.log(JSON.stringify({
      ok: true,
      simulation: 'local_miniflare_do_cutover',
      manifestSha256: verifyJson.current.manifestSha256,
      imported: importJson.imported,
      dropped: importJson.dropped,
      freezeStatus: blockedToken.status,
      atomicRollbackOnInterruption: true,
    }, null, 2));
  } finally {
    await mf.dispose();
  }
}

async function main() {
  const opts = parseArgs(process.argv);
  if (opts.simulateLocal) {
    await runLocalSimulation();
    return;
  }
  if (!opts.action) {
    throw new Error('Specify --simulate-local or one of --freeze | --unfreeze | --status | --import-do | --verify-parity | --rollback-export-do');
  }
  if (opts.dryRun) {
    const entries = opts.input ? JSON.parse(fs.readFileSync(path.resolve(opts.input), 'utf8')) : [];
    const preview = await reconcileKvSnapshot(entries);
    console.log(JSON.stringify({ dryRun: true, action: opts.action, manifest: preview.manifest, dropped: preview.dropped }, null, 2));
    return;
  }
  if (opts.action === 'freeze' || opts.action === 'unfreeze' || opts.action === 'status') {
    const res = await callMigrationAdmin(opts.issuer, opts.secret, opts.action);
    console.log(JSON.stringify(res, null, 2));
    return;
  }
  if (opts.action === 'import-do' || opts.action === 'verify-parity') {
    if (!opts.input) throw new Error('--input <kv-snapshot.json> is required.');
    const entries = JSON.parse(fs.readFileSync(path.resolve(opts.input), 'utf8'));
    const adminAction = opts.action === 'import-do' ? 'import-entries' : 'verify-manifest';
    const res = await callMigrationAdmin(opts.issuer, opts.secret, adminAction, { entries });
    console.log(JSON.stringify(res, null, 2));
    if (!res.ok) process.exit(1);
    return;
  }
  if (opts.action === 'rollback-export-do') {
    const res = await callMigrationAdmin(opts.issuer, opts.secret, 'export-snapshot');
    if (opts.output) {
      fs.writeFileSync(path.resolve(opts.output), JSON.stringify(res.entries, null, 2) + '\n', { mode: 0o600 });
    }
    console.log(JSON.stringify({ ok: true, manifest: res.manifest, exportedCount: res.entries?.length || 0 }, null, 2));
  }
}

main().catch(err => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
