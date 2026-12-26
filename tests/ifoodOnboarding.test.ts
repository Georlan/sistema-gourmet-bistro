import assert from 'node:assert/strict';
import test from 'node:test';

import {
  buildIfoodOnboardingPublicPayload,
  buildIfoodOnboardingTenantPayload,
  canEditIfoodMerchantId,
  clearPendingIfoodSubmission,
  ensureIfoodSubmissionKey,
  readPendingIfoodSubmission,
  formatCnpj,
  formatRequestAge,
  IFOOD_ONBOARDING_NEXT_STEPS,
  ifoodOnboardingJourneyIndex,
  isValidMerchantId,
  isValidNumericCnpj,
  maskCnpj,
  operatorActionsForStatus,
  validateIfoodOnboardingPublicForm,
} from '../src/domain/ifoodOnboarding';

const validForm = {
  restaurantName: 'Pizzaria Don Romano',
  contactName: 'João Romano',
  contactEmail: 'Joao@example.test',
  contactPhone: '(85) 99999-0000',
  cnpj: '11.222.333/0001-81',
  merchantId: '',
  password: 'qa'.repeat(12),
};

test('payload público usa o shape real da API, com a senha do KÔMA e sem plano/catálogo', () => {
  const payload = buildIfoodOnboardingPublicPayload(validForm);
  assert.deepEqual(payload, {
    contact_name: 'João Romano',
    contact_email: 'joao@example.test',
    contact_phone: '85999990000',
    restaurant_name: 'Pizzaria Don Romano',
    cnpj: '11222333000181',
    password: 'qa'.repeat(12),
  });
  assert.equal('email' in payload, false);
  assert.equal('phone' in payload, false);
  assert.equal('merchant_id' in payload, false);
});

test('senha obrigatória e limites do cadastro do responsável', () => {
  assert.ok(validateIfoodOnboardingPublicForm({ ...validForm, password: '' }));
  assert.ok(validateIfoodOnboardingPublicForm({ ...validForm, contactName: 'a'.repeat(101) }));
  assert.ok(validateIfoodOnboardingPublicForm({ ...validForm, contactEmail: 'a'.repeat(99) + '@example.test' }));
});

test('payload público inclui merchant_id só quando informado', () => {
  const merchant = '6cf96ed2-08fd-4d90-9e06-53966897f2af';
  const payload = buildIfoodOnboardingPublicPayload({ ...validForm, merchantId: merchant });
  assert.equal(payload.merchant_id, merchant);
});

test('validação do formulário curto do caminho iFood', () => {
  assert.equal(validateIfoodOnboardingPublicForm(validForm), null);
  assert.match(
    validateIfoodOnboardingPublicForm({ ...validForm, cnpj: '11.222.333/0001-82' }) || '',
    /CNPJ inválido/,
  );
  assert.match(
    validateIfoodOnboardingPublicForm({ ...validForm, merchantId: 'loja-123' }) || '',
    /ID da unidade inválido/,
  );
  assert.match(
    validateIfoodOnboardingPublicForm({ ...validForm, contactPhone: '9999' }) || '',
    /telefone válido/,
  );
  assert.match(
    validateIfoodOnboardingPublicForm({ ...validForm, contactEmail: 'sem-arroba' }) || '',
    /e-mail válido/,
  );
  // Senha do KÔMA exigida na UI: 8–72 caracteres e até 72 bytes UTF-8.
  assert.match(
    validateIfoodOnboardingPublicForm({ ...validForm, password: '' }) || '',
    /senha do KÔMA com 8 a 72/,
  );
  assert.match(
    validateIfoodOnboardingPublicForm({ ...validForm, password: 'curta12' }) || '',
    /senha do KÔMA com 8 a 72/,
  );
  assert.match(
    validateIfoodOnboardingPublicForm({ ...validForm, password: 'a'.repeat(73) }) || '',
    /senha do KÔMA com 8 a 72/,
  );
  assert.match(
    validateIfoodOnboardingPublicForm({ ...validForm, password: 'á'.repeat(40) }) || '',
    /senha do KÔMA com 8 a 72/,
  );
  assert.equal(
    validateIfoodOnboardingPublicForm({ ...validForm, password: 'a'.repeat(72) }),
    null,
  );
});

test('CNPJ numérico com dígito verificador, formatação e máscara parcial', () => {
  assert.equal(isValidNumericCnpj('11222333000181'), true);
  assert.equal(isValidNumericCnpj('11222333000182'), false);
  assert.equal(isValidNumericCnpj('11111111111111'), false);
  assert.equal(formatCnpj('11222333000181'), '11.222.333/0001-81');
  assert.equal(maskCnpj('11222333000181'), '11.***.***/0001-81');
  assert.equal(maskCnpj(null), '—');
});

test('merchant_id precisa ser UUID', () => {
  assert.equal(isValidMerchantId('6cf96ed2-08fd-4d90-9e06-53966897f2af'), true);
  assert.equal(isValidMerchantId('11222333000181'), false);
  assert.equal(isValidMerchantId(''), false);
});

test('jornada mostra um próximo passo por vez e saídas claras', () => {
  assert.equal(ifoodOnboardingJourneyIndex('received'), 0);
  assert.equal(ifoodOnboardingJourneyIndex('awaiting_store_approval'), 1);
  assert.equal(ifoodOnboardingJourneyIndex('verifying'), 2);
  assert.equal(ifoodOnboardingJourneyIndex('verified_ready_for_test'), 3);
  assert.match(IFOOD_ONBOARDING_NEXT_STEPS.awaiting_store_approval, /Portal do Parceiro/);
  assert.match(IFOOD_ONBOARDING_NEXT_STEPS.verified_ready_for_test, /não liga sozinho|desligado/);
  assert.match(IFOOD_ONBOARDING_NEXT_STEPS.rejected, /recusada/);
  assert.match(IFOOD_ONBOARDING_NEXT_STEPS.expired, /expirou/);
  assert.match(IFOOD_ONBOARDING_NEXT_STEPS.conflict, /divergência/);
});

test('ID da unidade só é editável antes do envio ao portal', () => {
  assert.equal(canEditIfoodMerchantId('received'), true);
  for (const status of ['conflict', 'awaiting_store_approval', 'verifying'] as const) {
    assert.equal(canEditIfoodMerchantId(status), false);
  }
  assert.equal(canEditIfoodMerchantId('verified_ready_for_test'), false);
  assert.equal(canEditIfoodMerchantId('rejected'), false);
});

test('payload do tenant existente reaproveita merchant e omite vazios', () => {
  assert.deepEqual(
    buildIfoodOnboardingTenantPayload({
      cnpj: '11.222.333/0001-81',
      merchantId: '6cf96ed2-08fd-4d90-9e06-53966897f2af',
      merchantName: 'Matriz',
    }),
    {
      cnpj: '11222333000181',
      merchant_id: '6cf96ed2-08fd-4d90-9e06-53966897f2af',
      merchant_name: 'Matriz',
    },
  );
  assert.deepEqual(
    buildIfoodOnboardingTenantPayload({ cnpj: '11222333000181', merchantId: '' }),
    { cnpj: '11222333000181' },
  );
});

test('ações do operador espelham as transições do backend', () => {
  assert.deepEqual(operatorActionsForStatus('received'), [
    'mark_requested', 'conflict', 'reject', 'revoke',
  ]);
  assert.deepEqual(operatorActionsForStatus('awaiting_store_approval'), ['record_approval', 'conflict', 'reject', 'revoke']);
  assert.deepEqual(operatorActionsForStatus('verifying'), ['verify', 'conflict', 'reject', 'revoke']);
  assert.deepEqual(operatorActionsForStatus('conflict'), ['mark_requested', 'reject', 'revoke']);
  assert.deepEqual(operatorActionsForStatus('verified_ready_for_test'), ['revoke']);
  assert.deepEqual(operatorActionsForStatus('operational_released'), []);
  assert.deepEqual(operatorActionsForStatus('rejected'), []);
  assert.deepEqual(operatorActionsForStatus('expired'), []);
});

test('idade da solicitação na fila do operador', () => {
  const now = new Date('2026-12-22T12:00:00Z');
  assert.equal(formatRequestAge('2026-12-22T11:59:30Z', now), 'agora');
  assert.equal(formatRequestAge('2026-12-22T11:30:00Z', now), 'há 30 min');
  assert.equal(formatRequestAge('2026-12-22T09:00:00Z', now), 'há 3 h');
  assert.equal(formatRequestAge('2026-12-20T12:00:00Z', now), 'há 2 dias');
  assert.equal(formatRequestAge(null, now), '—');
});


test('sem sessionStorage, a tentativa se mantém em memória até conclusão ou desistência', () => {
  const first = ensureIfoodSubmissionKey();
  assert.equal(ensureIfoodSubmissionKey(), first);
  clearPendingIfoodSubmission();
  assert.equal(readPendingIfoodSubmission(), null);
  assert.notEqual(ensureIfoodSubmissionKey(), first);
  clearPendingIfoodSubmission();
});

test('preparação assistida usa o ID existente e não pode autorizar pedido ou criar plano', async () => {
  const mod = await import('../src/domain/ifoodOnboarding');
  const form = {
    restaurantId: '10', cnpj: '11.222.333/0001-81',
    merchantId: '6cf96ed2-08fd-4d90-9e06-53966897f2af', merchantName: 'Loja QA',
    evidence: 'Responsável autorizou preparação.', ownerAuthorized: true,
  };
  assert.equal(mod.validateIfoodAssistedExistingForm(form), null);
  assert.ok(mod.validateIfoodAssistedExistingForm({ ...form, ownerAuthorized: false }));
  assert.ok(mod.validateIfoodAssistedExistingForm({ ...form, restaurantId: '6' }));
  assert.ok(mod.validateIfoodAssistedExistingForm({ ...form, merchantId: '' }));
  assert.deepEqual(mod.buildIfoodAssistedExistingPayload(form), {
    restaurante_id: 10, cnpj: '11222333000181', merchant_id: form.merchantId,
    merchant_name: 'Loja QA', evidence: form.evidence, owner_authorized: true,
  });
});
