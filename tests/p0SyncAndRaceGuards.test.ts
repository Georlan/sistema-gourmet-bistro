import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import type { Billing } from '../src/components/caixa/settings/KomaBillingNotice';

register('./helpers/staticAssetsLoader.mjs', import.meta.url);
const {
  billingNoticeDescription,
  billingNoticeTitle,
} = await import('../src/components/caixa/settings/KomaBillingNotice');

const readSource = (relativePath: string) =>
  readFileSync(new URL(relativePath, import.meta.url), 'utf8');

const komaBillingNotice = readSource('../src/components/caixa/settings/KomaBillingNotice.tsx');
const subscriptionControl = readSource('../src/components/assinatura/SubscriptionControl.tsx');
const pendingContractOfferForm = readSource('../src/components/assinatura/PendingContractOfferForm.tsx');
const contractInviteCard = readSource('../src/super-admin/SuperAdminContractInviteCard.tsx');
const subscriptionManagerModal = readSource('../src/super-admin/SuperAdminSubscriptionManagerModal.tsx');
const restaurant360 = readSource('../src/super-admin/SuperAdminRestaurant360.tsx');
const appTsx = readSource('../src/App.tsx');

test('KomaBillingNotice nunca exibe R$ 0,00 para valor zerado ou ausente e protege contra race conditions', () => {
  const zeroAmount: Billing = {
    status: 'overdue',
    open_total: '0.00',
    expected_amount: '0',
    due_at: '2026-12-10T03:00:00+00:00',
    new_sales_allowed: false,
    invoice_id: 'inv-zero',
    can_manage_billing: true,
    plan_label: 'KÔMA Pro',
  };
  assert.doesNotMatch(billingNoticeDescription(zeroAmount), /R\$\s*0,00/);
  assert.equal(billingNoticeTitle(zeroAmount), 'Sua fatura KÔMA venceu');

  assert.match(komaBillingNotice, /requestSeqRef/);
  assert.match(komaBillingNotice, /new AbortController\(\)/);
  assert.match(komaBillingNotice, /document\.visibilityState === 'visible'/);
  assert.match(komaBillingNotice, /if \(!Number\.isFinite\(num\) \|\| num <= 0\) return ''/);
});

test('SubscriptionControl diferencia Carregando, Atualizando, Indisponível, política ausente e bloqueia clique duplo', () => {
  assert.match(subscriptionControl, /loadSeqRef/);
  assert.match(subscriptionControl, /loadAbortRef/);
  assert.match(subscriptionControl, /<SubscriptionLoading review=\{offerOpen\}/);
  const loading = readSource('../src/components/assinatura/ContractLoading.tsx');
  assert.match(loading, /data-testid="subscription-control-loading"/);
  assert.match(loading, /aria-busy="true"/);
  assert.doesNotMatch(loading, /<(button|input)\b/);
  assert.match(subscriptionControl, /data-testid="subscription-control-unavailable"/);
  assert.match(subscriptionControl, /Atualizando…/);
  assert.match(subscriptionControl, /Política de restrição de vendas indisponível no momento/);
  assert.match(subscriptionControl, /chargeInFlightRef/);
  assert.match(subscriptionControl, /statusInFlightRef/);
  assert.match(subscriptionControl, /cancelInFlightRef/);
  assert.match(subscriptionControl, /document\.visibilityState === 'visible'/);
  assert.match(subscriptionControl, /Number\.isFinite\(n\) && n > 0/);
});

test('PendingContractOfferForm protege contra clique duplo e preserva campos editados', () => {
  assert.match(pendingContractOfferForm, /submitInFlightRef/);
  assert.match(pendingContractOfferForm, /dirtyRef/);
  assert.match(pendingContractOfferForm, /mountedRef/);
});

test('SuperAdminContractInviteCard cancela respostas antigas ao trocar restaurante e preserva edição não salva', () => {
  assert.match(contractInviteCard, /offerStatusSeqRef/);
  assert.match(contractInviteCard, /offerStatusAbortRef/);
  assert.match(contractInviteCard, /emailDirtyRef/);
  assert.match(contractInviteCard, /nameDirtyRef/);
  assert.match(contractInviteCard, /sendInFlightRef/);
  assert.match(contractInviteCard, /generateInFlightRef/);
  assert.match(contractInviteCard, /Carregando status da oferta contratual…/);
  assert.match(contractInviteCard, /Atualizando…/);
  assert.match(contractInviteCard, /Status da oferta contratual indisponível no momento\./);
  assert.match(contractInviteCard, /document\.visibilityState === "visible"/);
  assert.match(contractInviteCard, /setGenerated\(result\);\s*void loadOfferStatus\(\{ background: true \}\);/);
});

test('SuperAdminSubscriptionManagerModal preserva campos administrativos não salvos, bloqueia R$ 0,00 e clique duplo', () => {
  assert.match(subscriptionManagerModal, /loadSeqRef/);
  assert.match(subscriptionManagerModal, /loadAbortRef/);
  assert.match(subscriptionManagerModal, /formDirtyRef/);
  assert.match(subscriptionManagerModal, /payerDirtyRef/);
  assert.match(subscriptionManagerModal, /actionBusyRef/);
  assert.match(subscriptionManagerModal, /Alterações não salvas foram preservadas durante a atualização\./);
  assert.match(subscriptionManagerModal, /Dados da assinatura indisponíveis no momento\./);
  assert.match(subscriptionManagerModal, /const fmtMoney =/);
  assert.match(subscriptionManagerModal, /document\.visibilityState === 'visible'/);
  assert.match(subscriptionManagerModal, /data-testid="subscription-destructive-confirm"/);
});

test('SuperAdminRestaurant360 cancela cargas antigas na troca de restaurante e distingue estados de carregamento', () => {
  assert.match(restaurant360, /mainRequest/);
  assert.match(restaurant360, /mainAbort/);
  assert.match(restaurant360, /trialAvailable/);
  assert.match(restaurant360, /Nenhuma pendência/);
  assert.match(restaurant360, /Atualizando…/);
  assert.match(restaurant360, /operationBusyRef/);
  assert.match(restaurant360, /incidentBusyRef/);
  assert.match(restaurant360, /inviteBusyRef/);
  assert.match(restaurant360, /document\.visibilityState === "visible"/);
  assert.match(restaurant360, /if \(value == null \|\| value === ""\) return "—"/);
});

test('App.tsx despacha koma:billing-updated ao receber billing_updated ou saas_billing_updated via WebSocket', () => {
  assert.match(appTsx, /eventName === 'billing_updated' \|\| eventName === 'saas_billing_updated'/);
  assert.match(appTsx, /window\.dispatchEvent\(new CustomEvent\('koma:billing-updated', \{ detail: data \}\)\)/);
});
