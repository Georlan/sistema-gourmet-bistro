import assert from 'node:assert/strict';
import test from 'node:test';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

import { OPS_ENTRYPOINTS, findOpsIntents, resolveDispatcherCommand, verifyOpsCatalog } from '../scripts/ops-index.mjs';
import { buildOnboardingPreview, parseArgs } from '../scripts/ops-onboarding.mjs';

test('ops-index catalog maps all package.json ops scripts and existing script files cleanly', () => {
  const check = verifyOpsCatalog(process.cwd());
  assert.equal(check.ok, true, `Catalog drift: ${JSON.stringify(check)}`);
  assert.ok(OPS_ENTRYPOINTS.length >= 15);
  for (const entry of OPS_ENTRYPOINTS) {
    assert.ok(['read-only', 'preview-and-apply', 'isolated-qa-only'].includes(entry.safety));
    assert.ok(entry.command.startsWith('npm run ') || entry.command.startsWith('node scripts/'));
  }
});

test('ops-index dispatcher resolves non-package scripts safely without touching package.json', () => {
  const smoke = resolveDispatcherCommand('smoke:prod', ['--json']);
  assert.equal(smoke.entry.npmScript, null);
  assert.deepEqual(smoke.args, ['scripts/production-smoke.mjs', '--json']);

  const soak = resolveDispatcherCommand('ops:mcp:soak', ['--once']);
  assert.deepEqual(soak.args, ['scripts/mcp-continuity-soak.mjs', '--preflight', '--once']);

  assert.throws(() => resolveDispatcherCommand('nao-existe'), /Ponto de entrada desconhecido/);
  assert.throws(() => resolveDispatcherCommand('ops:provision', ['--input', 'briefing.txt']), /--dry-run ou --apply explícito/);
  assert.throws(() => resolveDispatcherCommand('ops:provision', ['--apply']), /--idempotency-key/);
  assert.deepEqual(resolveDispatcherCommand('ops:provision', ['--dry-run']).args, ['scripts/koma-provision.mjs', '--dry-run']);
  assert.throws(() => resolveDispatcherCommand('ops:deprovision', ['--execute']), /--fingerprint/);
});

test('ops-onboarding parseArgs handles dry-run, json and flags cleanly', () => {
  const parsed = parseArgs([
    'qa-start',
    '14',
    '--reason',
    'Homologação do cardápio inicial',
    '--hours=12',
    '--dry-run',
    '--json',
  ]);
  assert.equal(parsed.command, 'qa-start');
  assert.deepEqual(parsed.positionals, ['14']);
  assert.equal(parsed.flags['dry-run'], true);
  assert.equal(parsed.flags.json, true);
  assert.equal(parsed.flags.hours, '12');
});

test('ops-onboarding buildOnboardingPreview blocks Tenant ID 6 qa-start and builds valid preview for QA tenant', () => {
  assert.throws(
    () => buildOnboardingPreview({ command: 'qa-start', tenantId: 6, flags: { reason: 'Teste bloqueado no ID 6' } }),
    /tenant protegido ID 6/,
  );

  const preview = buildOnboardingPreview({
    command: 'qa-start',
    tenantId: 14,
    flags: { reason: 'Homologação inicial da loja 14', hours: '24' },
  });
  assert.equal(preview.stage, 'preview');
  assert.equal(preview.ready_to_confirm, true);
  assert.equal(preview.tenant_id, 14);
  assert.match(preview.fingerprint, /^[a-f0-9]{64}$/);
});

test('ops-index discovers intention with concrete read/preview/apply/check contracts, without dispatching', () => {
  assert.equal(findOpsIntents('Cadastre foto do cardápio')[0]?.id, 'catalog.draft');
  assert.equal(findOpsIntents('Configure atendimento presencial')[0]?.id, 'configuration.presential');
  const existing = findOpsIntents('Corrija os preços desses produtos')[0];
  assert.equal(existing?.id, 'catalog.existing');
  assert.equal(existing.command, null);
  assert.match(existing.apply, /não despachável/i);
  assert.equal(findOpsIntents('Adicione estes complementos')[0]?.id, 'catalog.existing');
  const draft = findOpsIntents('cadastre foto')[0];
  assert.match(draft.retry, /mesma confirmação/);
  assert.equal(findOpsIntents('erro crítico')[0]?.id, 'support.investigate');
  assert.deepEqual(findOpsIntents('inexistente'), []);
  const presential = findOpsIntents('presencial')[0];
  assert.match(presential.apply, /expected_order_types/);
  assert.match(presential.retry, /409/);
  assert.equal(presential.command, null);
});

function runOnboarding(args: string[], apiUrl: string) {
  return new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
    const child = spawn(process.execPath, ['scripts/ops-onboarding.mjs', ...args], {
      env: { ...process.env, KOMA_API_URL: apiUrl, KOMA_SUPERADMIN_TOKEN: 'synthetic-session' },
    });
    let out = '', err = '';
    child.stdout.on('data', chunk => { out += chunk; });
    child.stderr.on('data', chunk => { err += chunk; });
    child.on('error', reject);
    child.on('close', status => resolve({ status, out, err }));
  });
}

test('onboarding CLI: no implicit writes, explicit confirmed live preview, stale state and replay blocked', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'koma-onboarding-ops-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  let posts = 0, active = false, slug = 'lab-14';
  const server = createServer((req, res) => {
    assert.equal(req.headers.authorization, 'Bearer synthetic-session');
    res.setHeader('Content-Type', 'application/json');
    if (req.method === 'GET' && req.url === '/api/super-admin/onboarding/restaurantes/14/release') {
      return res.end(JSON.stringify({ restaurant: { id: '14', slug }, operationalQa: { active }, subscription: null, trialStarted: false, onboarding: { provisionalPreparation: true } }));
    }
    if (req.method === 'POST' && req.url === '/api/super-admin/onboarding/restaurantes/14/operational-qa') {
      posts++;
      active = true;
      return res.end(JSON.stringify({ restaurantId: '14', qaActive: true }));
    }
    res.statusCode = 404;
    res.end('{}');
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const url = `http://127.0.0.1:${address.port}`;
  const args = ['qa-start', '14', '--reason', 'Homologação sintética isolada'];
  const offline = await runOnboarding(args, url);
  assert.equal(offline.status, 0, offline.err);
  assert.equal(JSON.parse(offline.out).can_apply, false);
  assert.equal(posts, 0);
  const implicit = await runOnboarding([...args, '--apply'], url);
  assert.notEqual(implicit.status, 0);
  for (const id of ['1', '6', '14broken']) {
    const blocked = await runOnboarding(['qa-start', id, '--reason', args[3]], url);
    assert.notEqual(blocked.status, 0);
  }
  assert.equal(posts, 0);
  const planFile = join(directory, 'plan.json');
  const preview = await runOnboarding([...args, '--dry-run', '--plan-file', planFile], url);
  assert.equal(preview.status, 0, preview.err);
  assert.equal((await stat(planFile)).mode & 0o077, 0);
  const plan = JSON.parse(await readFile(planFile, 'utf8'));
  const apply = [...args, '--apply', '--plan-file', planFile, '--fingerprint', plan.fingerprint, '--confirm', 'CONFIRMAR', '--json'];
  const wrong = await runOnboarding([...apply.slice(0, -1), '--hours', '48'], url);
  assert.notEqual(wrong.status, 0);
  slug = 'drift';
  const stale = await runOnboarding(apply, url);
  assert.notEqual(stale.status, 0);
  assert.equal(posts, 0);
  slug = 'lab-14';
  const applied = await runOnboarding(apply, url);
  assert.equal(applied.status, 0, applied.err);
  assert.equal(JSON.parse(applied.out).verified, true);
  assert.equal(posts, 1);
  // Even if the QA state externally returns to its original value, a consumed local plan will never send again.
  active = false;
  const repeated = await runOnboarding(apply, url);
  assert.notEqual(repeated.status, 0);
  assert.equal(posts, 1);
});
