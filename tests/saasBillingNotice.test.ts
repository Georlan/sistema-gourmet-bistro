import test from 'node:test';
import assert from 'node:assert/strict';
import {
  billingNoticeDescription,
  billingNoticeTitle,
  shouldRenderBillingNotice,
  type Billing,
} from '../src/components/caixa/settings/KomaBillingNotice';

const base: Billing = {
  status: 'due_soon',
  open_total: '79.90',
  due_at: '2026-12-01T03:00:00+00:00',
  grace_until: '2026-12-06T03:00:00+00:00',
  new_sales_allowed: true,
  invoice_id: null,
  can_manage_billing: true,
  plan_label: 'KÔMA Founders',
  expected_amount: '79.90',
  is_founder: true,
};

test('aviso distingue os 9 estados operacionais de cobrança', () => {
  assert.equal(billingNoticeTitle(base), 'Sua fatura KÔMA está próxima do vencimento');
  assert.equal(
    billingNoticeTitle({ ...base, last_trial_day: true }),
    'Hoje é o último dia do seu período grátis',
  );
  assert.match(
    billingNoticeDescription({ ...base, last_trial_day: true }),
    /KÔMA Founders — R\$\s*79,90\. Consulte sua próxima cobrança em Meu Plano\./,
  );
  assert.equal(billingNoticeTitle({ ...base, due_today: true }), 'Sua fatura KÔMA vence hoje');
  assert.equal(
    billingNoticeTitle({ ...base, status: 'current', invoice_id: 'inv-1', payment_state: 'pending' }),
    'Cobrança da assinatura aguardando pagamento',
  );
  assert.equal(billingNoticeTitle({ ...base, status: 'overdue' }), 'Sua fatura KÔMA venceu');
  assert.equal(
    billingNoticeTitle({ ...base, status: 'restricted', last_trial_day: true }),
    'Regularize a fatura para liberar novas vendas',
  );
  assert.equal(
    billingNoticeTitle({ ...base, status: 'overdue', payment_state: 'processing' }),
    'Pagamento da assinatura em processamento',
  );
  assert.equal(
    billingNoticeTitle({ ...base, status: 'current', payment_state: 'confirmed', recently_confirmed: true }),
    'Pagamento da assinatura confirmado',
  );
  assert.equal(
    billingNoticeTitle({ ...base, gateway_error: true, payment_state: 'gateway_error' }),
    'Falha temporária ao consultar o provedor de cobrança',
  );
});

test('não expõe aviso nem valores financeiros para funcionário sem permissão administrativa', () => {
  const staffPreDue: Billing = {
    status: 'current',
    open_total: null,
    due_at: null,
    new_sales_allowed: true,
    invoice_id: null,
    can_manage_billing: false,
  };
  assert.equal(shouldRenderBillingNotice(staffPreDue), false);

  const staffRestricted: Billing = {
    ...staffPreDue,
    status: 'restricted',
    new_sales_allowed: false,
  };
  assert.equal(shouldRenderBillingNotice(staffRestricted), true);
  assert.equal(billingNoticeTitle(staffRestricted), 'Novas vendas temporariamente restringidas');
  assert.doesNotMatch(billingNoticeDescription(staffRestricted), /79,90/);
});

test('distingue estorno integral vigente de inadimplência sem revelar cobrança ao funcionário', () => {
  const refunded = {
    ...base,
    status: 'restricted',
    restriction_reason: 'asaas_paid_period_refunded',
    payment_state: 'refunded',
    new_sales_allowed: false,
  };
  assert.equal(shouldRenderBillingNotice(refunded), true);
  assert.equal(billingNoticeTitle(refunded), 'Pagamento do período atual estornado');
  assert.match(billingNoticeDescription(refunded), /Meu Plano ou o suporte/);
  assert.match(billingNoticeDescription(refunded), /fechamento de caixa e histórico continuam disponíveis/);
  const staff = { ...refunded, can_manage_billing: false };
  assert.equal(billingNoticeTitle(staff), 'Novas vendas temporariamente restringidas');
  assert.doesNotMatch(billingNoticeDescription(staff), /estorn|79,90/i);
});
