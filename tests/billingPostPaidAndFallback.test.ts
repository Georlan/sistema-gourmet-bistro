import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import {
  PENDING_BILLING_POLL_INTERVAL_MS,
  resolveSubscriptionPrimaryAction,
  shouldPollPendingBilling,
} from '../src/components/assinatura/SubscriptionControl';
import { canManageContractInvite } from '../src/super-admin/SuperAdminContractInviteCard';
import { hasSuperAdminPermission } from '../src/super-admin/SuperAdminRestaurant360';

register('./helpers/staticAssetsLoader.mjs', import.meta.url);
const {
  BILLING_NOTICE_ACTIVE_POLL_INTERVAL_MS,
  shouldPollPendingBillingNotice,
} = await import('../src/components/caixa/settings/KomaBillingNotice');

const readSource = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), 'utf8');

const appTsx = readSource('../src/App.tsx');
const subscriptionControl = readSource('../src/components/assinatura/SubscriptionControl.tsx');
const subscriptionManagerModal = readSource('../src/super-admin/SuperAdminSubscriptionManagerModal.tsx');
const restaurant360 = readSource('../src/super-admin/SuperAdminRestaurant360.tsx');
const contractInviteCard = readSource('../src/super-admin/SuperAdminContractInviteCard.tsx');
const superAdminPanel = readSource('../src/super-admin/SuperAdminPanel.tsx');
const komaBillingNotice = readSource('../src/components/caixa/settings/KomaBillingNotice.tsx');

test('Fallback sem WS: App.tsx dispara koma:billing-updated com source ws_reconnect ao reconectar', () => {
  assert.match(
    appTsx,
    /if \(isReconnect\)[\s\S]*window\.dispatchEvent\(new CustomEvent\('koma:billing-updated', \{ detail: \{ source: 'ws_reconnect' \} \}\)\)/,
  );
});

test('Fallback sem WS: SubscriptionControl ativa polling moderado (8s) com fatura open ou paymentState pending mesmo sem QR local, e desliga em loja adimplente', () => {
  assert.equal(PENDING_BILLING_POLL_INTERVAL_MS, 8000);

  // Open invoice without local charge/QR must poll
  assert.equal(
    shouldPollPendingBilling(
      { status: 'active', paymentState: null, currentInvoice: { id: 'inv-1', period: '2026-12', status: 'open', amount: '99.90' } },
      null,
    ),
    true,
  );

  // paymentState === 'pending' without local charge/QR must poll
  assert.equal(
    shouldPollPendingBilling(
      { status: 'active', paymentState: 'pending', currentInvoice: null },
      null,
    ),
    true,
  );

  // Local pending charge must poll
  assert.equal(
    shouldPollPendingBilling(
      { status: 'trialing', paymentState: null, currentInvoice: null },
      { status: 'pending' },
    ),
    true,
  );

  // Adimplente (paid/active, no open invoice) MUST NOT poll
  assert.equal(
    shouldPollPendingBilling(
      { status: 'active', paymentState: 'paid', currentInvoice: { id: 'inv-2', period: '2026-12', status: 'paid', amount: '99.90' } },
      null,
    ),
    false,
  );

  // Immediately stops when charge is approved
  assert.equal(
    shouldPollPendingBilling(
      { status: 'active', paymentState: 'pending', currentInvoice: { id: 'inv-3', period: '2026-12', status: 'open', amount: '99.90' } },
      { status: 'approved' },
    ),
    false,
  );

  // Canceled subscription never polls
  assert.equal(
    shouldPollPendingBilling(
      { status: 'canceled', paymentState: 'pending', currentInvoice: { id: 'inv-4', period: '2026-12', status: 'open', amount: '99.90' } },
      null,
    ),
    false,
  );

  // Source guards: respects !document.hidden and deduplicates in-flight polls
  assert.match(subscriptionControl, /if \(!active \|\| document\.hidden \|\| pollInFlightRef\.current\) return;/);
  assert.match(subscriptionControl, /PENDING_BILLING_POLL_INTERVAL_MS/);
});

test('Botão pós-pagamento: SubscriptionControl oculta VER OU PAGAR COBRANÇA quando assinatura está paga/ativa e sem cobrança em aberto', () => {
  // Paid/active with hostedInvoiceUrl -> Ver comprovante
  const receiptAction = resolveSubscriptionPrimaryAction(
    {
      status: 'active',
      paymentState: 'paid',
      nextDueAt: '2026-12-28T03:00:00Z',
      paidUntil: '2026-12-28T03:00:00Z',
      currentInvoice: {
        id: 'inv-paid',
        period: '2026-11',
        status: 'paid',
        amount: '99.90',
        hostedInvoiceUrl: 'https://www.asaas.com/i/comprovante-123',
      },
    },
    null,
    false,
  );
  assert.deepEqual(receiptAction, {
    kind: 'view_receipt',
    url: 'https://www.asaas.com/i/comprovante-123',
  });

  // Paid/active without hostedInvoiceUrl -> informative Próxima cobrança
  const nextBillingAction = resolveSubscriptionPrimaryAction(
    {
      status: 'active',
      paymentState: 'paid',
      nextDueAt: '2026-12-28T15:00:00Z',
      paidUntil: '2026-12-28T15:00:00Z',
      currentInvoice: {
        id: 'inv-paid-no-url',
        period: '2026-11',
        status: 'paid',
        amount: '99.90',
        hostedInvoiceUrl: null,
      },
    },
    null,
    false,
  );
  assert.equal(nextBillingAction.kind, 'next_billing_info');
  if (nextBillingAction.kind === 'next_billing_info') {
    assert.match(nextBillingAction.nextDateLabel, /^Próxima cobrança:/);
  }

  // Open invoice -> still allows Ver ou pagar cobrança
  assert.deepEqual(
    resolveSubscriptionPrimaryAction(
      {
        status: 'active',
        paymentState: 'pending',
        nextDueAt: '2026-12-28T03:00:00Z',
        paidUntil: null,
        currentInvoice: { id: 'inv-open', period: '2026-12', status: 'open', amount: '99.90' },
      },
      null,
      false,
    ),
    { kind: 'pay_or_view' },
  );

  // Delinquency restricted -> still allows Ver ou pagar cobrança
  assert.deepEqual(
    resolveSubscriptionPrimaryAction(
      { status: 'active', paymentState: null, nextDueAt: null, paidUntil: null, currentInvoice: null },
      null,
      true,
    ),
    { kind: 'pay_or_view' },
  );

  // Trialing -> allows early payment
  assert.deepEqual(
    resolveSubscriptionPrimaryAction(
      { status: 'trialing', paymentState: null, nextDueAt: '2026-12-28T03:00:00Z', paidUntil: null, currentInvoice: null },
      null,
      false,
    ),
    { kind: 'pay_or_view' },
  );

  // UI renders receipt/info states instead of payment button
  assert.match(subscriptionControl, /data-testid="subscription-view-receipt"/);
  assert.match(subscriptionControl, /data-testid="subscription-next-billing-info"/);
});

test('BUG-B5: SuperAdminSubscriptionManagerModal desabilita botão Assinatura recorrente Asaas vinculada quando providerSubscriptionId já existe', () => {
  assert.match(subscriptionManagerModal, /data-testid="asaas-recurring-subscription-linked"/);
  assert.match(subscriptionManagerModal, /disabled\s+aria-disabled="true"/);
  assert.match(subscriptionManagerModal, /if \(createRecurring && !replaceExisting && detail\?\.subscription\?\.providerSubscriptionId\) return;/);
});

test('BUG-B6: SuperAdminRestaurant360 e SuperAdminContractInviteCard respeitam permissões efetivas (operators/me ou prop) e ouvem koma:super-admin-sync', () => {
  assert.equal(hasSuperAdminPermission(['*'], 'billing:manage'), true);
  assert.equal(hasSuperAdminPermission(['tenants:read', 'billing:read'], 'billing:read'), true);
  assert.equal(hasSuperAdminPermission(['tenants:read', 'billing:read'], 'billing:manage'), false);
  assert.equal(hasSuperAdminPermission(['tenants:read'], ['onboarding:manage', 'billing:trial:extend']), false);
  assert.equal(hasSuperAdminPermission(['billing:trial:extend'], ['onboarding:manage', 'billing:trial:extend']), true);
  assert.equal(hasSuperAdminPermission([], 'tenants:suspend'), false);
  assert.equal(hasSuperAdminPermission(null, 'tenants:suspend'), true);

  assert.equal(canManageContractInvite(false, ['*']), false);
  assert.equal(canManageContractInvite(true, []), true);
  assert.equal(canManageContractInvite(undefined, ['commercial:read']), false);
  assert.equal(canManageContractInvite(undefined, ['commercial:manage']), true);
  assert.equal(canManageContractInvite(undefined, null), true);

  assert.match(restaurant360, /\/api\/super-admin\/operators\/me/);
  assert.match(restaurant360, /canManageCommercial/);
  assert.match(restaurant360, /canSuspendTenant/);
  assert.match(restaurant360, /window\.addEventListener\("koma:super-admin-sync"/);

  assert.match(contractInviteCard, /data-testid="contract-invite-readonly-notice"/);
  assert.match(contractInviteCard, /if \(!canManage \|\| sendBusy \|\| sendInFlightRef\.current\) return;/);
  assert.match(contractInviteCard, /window\.addEventListener\("koma:super-admin-sync"/);
});

test('P0-C: KomaBillingNotice usa polling ativo <= 10s (8s) em pendência e SuperAdminPanel reconcilia no fallback/reconexão', () => {
  assert.equal(BILLING_NOTICE_ACTIVE_POLL_INTERVAL_MS, 8000);
  assert.equal(
    shouldPollPendingBillingNotice({
      status: 'overdue',
      open_total: '99.90',
      due_at: '2026-12-10T03:00:00Z',
      new_sales_allowed: true,
      invoice_id: 'inv-1',
      payment_state: 'pending',
    }),
    true,
  );
  assert.equal(
    shouldPollPendingBillingNotice({
      status: 'current',
      open_total: null,
      due_at: null,
      new_sales_allowed: true,
      invoice_id: null,
      payment_state: 'confirmed',
      recently_confirmed: true,
    }),
    false,
  );
  assert.match(komaBillingNotice, /BILLING_NOTICE_ACTIVE_POLL_INTERVAL_MS/);
  assert.match(superAdminPanel, /if \(isReconnect\) \{\s*scheduleSync\("all"\);/);
  assert.match(superAdminPanel, /8_000/);
  assert.match(restaurant360, /data-testid="restaurant-360-billing-summary"/);
});
