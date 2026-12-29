import assert from 'node:assert/strict';
import test from 'node:test';

import {
  assertNonProductionTarget,
  assertNotProtectedTenant,
  confirmPreviewPlan,
  createOpsTrace,
  createPreviewPlan,
  executeConfirmedPlan,
  formatOpsTraceLine,
  redactSensitiveText,
  shaMatches,
} from '../scripts/lib/ops-contract.mjs';

test('shaMatches matches abbreviated and full commit SHAs case-insensitively', () => {
  const full = '3d9422397abc1234567890abcdef1234567890ab';
  assert.equal(shaMatches('3d9422397abc', full), true);
  assert.equal(shaMatches(full, '3D9422397ABC'), true);
  assert.equal(shaMatches('deadbeef', full), false);
  assert.equal(shaMatches('', full), false);
});

test('assertNonProductionTarget blocks all production KÔMA hosts', () => {
  for (const prodHost of [
    'sistema-gourmet-bistro-production.up.railway.app',
    'sistema-gourmet-bistro.pages.dev',
    'app.komafood.com.br',
    'central.komafood.com.br',
  ]) {
    assert.throws(
      () => assertNonProductionTarget(`https://${prodHost}`, prodHost),
      /bloqueado contra produção/i,
    );
  }
  const okUrl = assertNonProductionTarget('https://homolog.example.test', 'homolog.example.test');
  assert.equal(okUrl.hostname, 'homolog.example.test');
});

test('assertNotProtectedTenant blocks Tenant ID 6 mutations and redacts PII/secrets in traces', () => {
  assert.throws(() => assertNotProtectedTenant(6, 'qa-start'), /tenant protegido ID 6/);
  assert.throws(() => assertNotProtectedTenant(1, 'qa_purge'), /tenant protegido ID 1/);
  assert.equal(assertNotProtectedTenant(12, 'qa-start'), 12);

  const raw = 'Erro para dono@loja.com Bearer abcdef1234567890 CPF 123.456.789-00';
  const masked = redactSensitiveText(raw);
  assert.doesNotMatch(masked, /dono@loja\.com/);
  assert.doesNotMatch(masked, /abcdef1234567890/);
  assert.doesNotMatch(masked, /123\.456\.789-00/);

  const builder = createOpsTrace({
    command: 'ops:triage',
    mode: 'read',
    targetEnv: 'production',
    actor: 'dono@loja.com',
    tenantId: 12,
    traceId: 'trace-123',
  });
  builder.addStep('probe', 'ok', 'Bearer secret_token_value_12345', 14.2);
  const trace = builder.finish({ ok: true, summary: 'Concluido para dono@loja.com' });
  assert.equal(trace.schema_version, '1.0');
  assert.equal(trace.actor, '[redacted-email]');
  assert.match(trace.steps[0].detail, /\[redacted-token\]/);
  assert.match(formatOpsTraceLine(trace), /^\[ops-trace\] id=trace-123 cmd=ops:triage mode=read env=production tenant=12 ok=true/);
});

test('preview -> confirm -> apply contract enforces Tenant ID 6 block, fingerprint, TTL, and confirmation phrase', async () => {
  const now = Date.parse('2026-12-15T10:00:00.000Z');

  // Tenant ID 6 protected mutation generates blocked preview
  const blocked = createPreviewPlan({
    action: 'catalog:upsert',
    tenantId: 6,
    summary: 'Teste bloqueado no tenant 6',
    changes: [{ op: 'add', item: 'Teste' }],
    riskLevel: 'medium',
    isProtectedTenantMutation: true,
    now,
  });
  assert.equal(blocked.ready_to_confirm, false);
  assert.throws(
    () => confirmPreviewPlan(blocked, { expectedFingerprint: blocked.fingerprint, confirmationPhrase: 'CONFIRMAR', now }),
    /Plano bloqueado/,
  );

  // High risk without idempotencyKey is blocked
  const missingKey = createPreviewPlan({
    action: 'onboarding:contract-invite',
    tenantId: 15,
    summary: 'Gerar convite sem chave',
    changes: [{ tenantId: 15 }],
    riskLevel: 'high',
    now,
  });
  assert.equal(missingKey.ready_to_confirm, false);

  // Valid preview -> confirm -> apply flow
  const preview = createPreviewPlan({
    action: 'catalog:upsert',
    targetEnv: 'homologation',
    tenantId: 15,
    actor: 'komandinha',
    summary: 'Adicionar 2 itens no cardápio da loja 15',
    changes: [{ op: 'create', id: 'x-bacon', price: 29.9 }],
    riskLevel: 'high',
    idempotencyKey: 'cat-15-v1',
    ttlMinutes: 10,
    now,
  });
  assert.equal(preview.stage, 'preview');
  assert.equal(preview.ready_to_confirm, true);

  // Drift protection
  assert.throws(
    () => confirmPreviewPlan(preview, { expectedFingerprint: 'wrong-fp', confirmationPhrase: 'CONFIRMAR', now }),
    /Fingerprint divergente/,
  );

  // Expiration protection
  assert.throws(
    () => confirmPreviewPlan(preview, {
      expectedFingerprint: preview.fingerprint,
      confirmationPhrase: 'CONFIRMAR',
      now: now + 11 * 60_000,
    }),
    /Prévia expirada/,
  );

  // Missing confirmation phrase
  assert.throws(
    () => confirmPreviewPlan(preview, { expectedFingerprint: preview.fingerprint, confirmationPhrase: '  ', now }),
    /Confirmação explícita obrigatória/,
  );

  // Cannot skip confirm stage
  await assert.rejects(
    () => executeConfirmedPlan(preview, async () => ({ applied: true }), { now }),
    /precisa estar no estágio confirmed/,
  );

  // Valid confirmation & execution
  const confirmed = confirmPreviewPlan(preview, {
    expectedFingerprint: preview.fingerprint,
    confirmationPhrase: 'APLICAR_LOJA_15',
    expectedPhrase: 'APLICAR_LOJA_15',
    actor: 'founder',
    now: now + 60_000,
  });
  assert.equal(confirmed.stage, 'confirmed');

  const applied = await executeConfirmedPlan(
    confirmed,
    async (plan, trace) => {
      trace.addStep('api-call', 'ok', `POST canonical for tenant ${plan.tenant_id}`);
      return { createdCount: plan.changes.length };
    },
    { now: now + 120_000 },
  );
  assert.equal(applied.stage, 'applied');
  assert.equal(applied.result.createdCount, 1);
  assert.equal(applied.trace.ok, true);
  assert.equal(applied.trace.steps.length, 2);

  // Post-confirmation immutability (deepFreeze)
  assert.throws(() => {
    (confirmed.changes[0] as { price: number }).price = 0.01;
  }, TypeError);
});

test('preview and confirmed plans reject payload mutations before confirm and before apply', async () => {
  const now = Date.parse('2026-12-15T10:00:00.000Z');
  const preview = createPreviewPlan({
    action: 'catalog:upsert',
    targetEnv: 'homologation',
    tenantId: 15,
    actor: 'komandinha',
    summary: 'Atualizar preço de item na loja 15',
    changes: [{ op: 'update', id: 'x-bacon', price: 29.9 }],
    riskLevel: 'high',
    idempotencyKey: 'cat-15-v2',
    now,
  });

  // Mutating preview.changes before confirmation must be caught by fingerprint recomputation
  const mutatedPreview = structuredClone(preview);
  (mutatedPreview.changes[0] as { price: number }).price = 0.01;
  assert.throws(
    () => confirmPreviewPlan(mutatedPreview, {
      expectedFingerprint: preview.fingerprint,
      confirmationPhrase: 'APLICAR_LOJA_15',
      now: now + 10_000,
    }),
    /Fingerprint divergente/,
  );

  // Confirming clean preview and then passing a tampered unfrozen clone to executeConfirmedPlan must fail
  const confirmed = confirmPreviewPlan(preview, {
    expectedFingerprint: preview.fingerprint,
    confirmationPhrase: 'APLICAR_LOJA_15',
    now: now + 10_000,
  });
  const tamperedConfirmed = structuredClone(confirmed);
  (tamperedConfirmed.changes[0] as { price: number }).price = 0.01;
  let executorCalled = false;
  await assert.rejects(
    () => executeConfirmedPlan(tamperedConfirmed, async () => {
      executorCalled = true;
      return {};
    }, { now: now + 20_000 }),
    /Fingerprint divergente/,
  );
  assert.equal(executorCalled, false);
});

test('fingerprint binds risk, protected blocks, expiry, confirmation and exact raw content', async () => {
  const now = Date.parse('2026-12-15T10:00:00.000Z');
  const create = (email = 'um@loja.test') => createPreviewPlan({
    action: 'onboarding:qa', tenantId: 14, summary: 'Teste de contrato completo',
    changes: [{ email }], riskLevel: 'high', idempotencyKey: 'qa-14', now,
  });
  const preview = create();
  const alternate = create('outro@loja.test');
  assert.deepEqual(preview.changes, alternate.changes);
  assert.notEqual(preview.fingerprint, alternate.fingerprint);
  for (const patch of [
    { expires_at: '2099-12-31T10:00:00Z' },
    { risk_level: 'low' },
    { requires_explicit_confirmation: false },
    { actor: 'outro-operador' },
  ]) {
    assert.throws(() => confirmPreviewPlan({ ...preview, ...patch }, { expectedFingerprint: preview.fingerprint, confirmationPhrase: 'CONFIRMAR', now }), /Fingerprint divergente/);
  }
  assert.throws(() => confirmPreviewPlan({ ...preview, expires_at: 'invalid' }, { expectedFingerprint: preview.fingerprint, confirmationPhrase: 'CONFIRMAR', now }), /validade inválida/);
  const confirmed = confirmPreviewPlan(preview, { expectedFingerprint: preview.fingerprint, confirmationPhrase: 'CONFIRMAR', now });
  await assert.rejects(() => executeConfirmedPlan({ ...confirmed, confirmed_at: 'invalid' }, async () => assert.fail('executor called'), { now }), /confirmação ausente ou alterada/);
  await assert.rejects(() => executeConfirmedPlan({ ...preview, stage: 'confirmed' }, async () => assert.fail('executor called'), { now }), /confirmação ausente ou alterada/);
  const blocked = createPreviewPlan({ action: 'qa', tenantId: 1, summary: 'Teste protegido', changes: [], isProtectedTenantMutation: true, now });
  assert.equal(blocked.ready_to_confirm, false);
});

test('structured trace redacts artifacts and private URLs, preserving nonsecret metadata', () => {
  const trace = createOpsTrace().finish({ ok: true, artifacts: {
    token: 'arbitrary-private-token', password: 'arbitrary-private-password',
    nested: { url: 'https://example.test/menu?qa_token=123.abcdef', email: 'contato@loja.test' },
    count: 2,
  } });
  assert.doesNotMatch(JSON.stringify(trace), /arbitrary-private|123\.abcdef|contato@loja\.test/);
  assert.equal(trace.artifacts.count, 2);
});
