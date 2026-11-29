import test from 'node:test';
import assert from 'node:assert/strict';
import { billingNoticeTitle, type Billing } from '../src/components/caixa/settings/KomaBillingNotice';

const base: Billing = {
  status: 'due_soon',
  open_total: '79.90',
  due_at: '2026-12-01T03:00:00+00:00',
  grace_until: '2026-12-06T03:00:00+00:00',
  new_sales_allowed: true,
  invoice_id: null,
};

test('aviso distingue último dia grátis, vencimento, atraso e restrição', () => {
  assert.equal(billingNoticeTitle({...base, last_trial_day:true}), 'Hoje é o último dia do seu período grátis');
  assert.equal(billingNoticeTitle({...base, due_today:true}), 'Sua fatura KÔMA vence hoje');
  assert.equal(billingNoticeTitle({...base, status:'overdue'}), 'Sua fatura KÔMA venceu');
  assert.equal(billingNoticeTitle({...base, status:'restricted', last_trial_day:true}), 'Regularize a fatura para liberar novas vendas');
});
