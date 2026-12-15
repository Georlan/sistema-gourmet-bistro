import assert from 'node:assert/strict';
import test from 'node:test';

import { OPS_ENTRYPOINTS, resolveDispatcherCommand, verifyOpsCatalog } from '../scripts/ops-index.mjs';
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
