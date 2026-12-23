import test from 'node:test';
import assert from 'node:assert/strict';
import { register } from 'node:module';
import { readFileSync } from 'node:fs';
import type { Billing } from '../src/components/caixa/settings/KomaBillingNotice';

register('./helpers/staticAssetsLoader.mjs', import.meta.url);
const {
  billingNoticeDescription,
  billingNoticeTitle,
  computeBillingPopoverStyle,
  shouldDisplayBillingNoticeInChrome,
  shouldRenderBillingNotice,
} = await import('../src/components/caixa/settings/KomaBillingNotice');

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

test('fatura em atraso ou restrita com contrato pendente preserva ambas as pendências', () => {
  const overdueWithContract: Billing = {
    ...base,
    status: 'overdue',
    invoice_id: 'inv-dual-1',
    contract_acceptance_pending: true,
  };
  assert.equal(billingNoticeTitle(overdueWithContract), 'Sua fatura KÔMA venceu');
  const overdueDesc = billingNoticeDescription(overdueWithContract);
  assert.match(overdueDesc, /Seu período gratuito terminou\./);
  assert.match(overdueDesc, /R\$\s*79,90/);
  assert.match(overdueDesc, /revise e aceite o contrato/i);

  const restrictedWithContract: Billing = {
    ...overdueWithContract,
    status: 'restricted',
    new_sales_allowed: false,
  };
  assert.equal(billingNoticeTitle(restrictedWithContract), 'Regularize sua assinatura');
  const restrictedDesc = billingNoticeDescription(restrictedWithContract);
  assert.match(restrictedDesc, /novas vendas bloqueadas/i);
  assert.match(restrictedDesc, /R\$\s*79,90/);
  assert.match(restrictedDesc, /revise e aceite o contrato/i);
});

test('computeBillingPopoverStyle ancora no gatilho sem vazar da viewport em desktop, mobile e teclado virtual', () => {
  const desktop = computeBillingPopoverStyle(
    { top: 8, bottom: 48, left: 780, right: 1010 },
    { width: 1366, height: 768 },
  );
  assert.equal(desktop.top, '56px');
  assert.equal(desktop.width, '368px');
  assert.equal(desktop.left, `${1010 - 368}px`);

  const mobile = computeBillingPopoverStyle(
    { top: 52, bottom: 96, left: 10, right: 350 },
    { width: 360, height: 640 },
  );
  assert.equal(mobile.top, '104px');
  assert.equal(mobile.left, '8px');
  assert.equal(mobile.width, '344px');
  assert.equal(mobile.maxHeight, '460px');

  const keyboardOpen = computeBillingPopoverStyle(
    { top: 52, bottom: 96, left: 10, right: 380 },
    { width: 390, height: 320, offsetTop: 0 },
  );
  assert.equal(keyboardOpen.top, '104px');
  assert.equal(keyboardOpen.maxHeight, `${320 - 104 - 8}px`);
});

test('KomaBillingNotice importa CSS dedicado sem blur nem transition all', () => {
  const tsx = readFileSync('src/components/caixa/settings/KomaBillingNotice.tsx', 'utf8');
  const css = readFileSync('src/components/caixa/settings/komaBillingNotice.css', 'utf8');
  assert.match(tsx, /import '\.\/komaBillingNotice\.css';/);
  assert.match(tsx, /createPortal\([\s\S]*document\.body/);
  assert.match(css, /z-index:\s*75;/);
  assert.doesNotMatch(css, /backdrop-filter\s*:\s*blur/i);
  assert.doesNotMatch(css, /transition\s*:[^;]*\ball\b/i);
});

test('atalho compacto de cobrança aparece em todas as telas sem duplicar o banner largo de Vendas desktop', () => {
  const restricted: Billing = {
    ...base,
    status: 'restricted',
    new_sales_allowed: false,
    contract_acceptance_pending: false,
  };
  // Fora de Vendas (salesBannerVisible: false): botão compacto/pop-up permanece visível em desktop e mobile.
  assert.equal(shouldDisplayBillingNoticeInChrome(restricted, { salesBannerVisible: false, isDesktop: true }), true);
  assert.equal(shouldDisplayBillingNoticeInChrome(restricted, { salesBannerVisible: false, isDesktop: false }), true);
  assert.equal(shouldDisplayBillingNoticeInChrome(base, { salesBannerVisible: false, isDesktop: true }), true);

  // Explicitamente oculto apenas quando visible: false.
  assert.equal(shouldDisplayBillingNoticeInChrome(restricted, { visible: false, isDesktop: true }), false);

  // Em Vendas desktop com bloqueio simples (salesBannerVisible: true): oculta chip no cabeçalho para não duplicar com o banner único.
  assert.equal(shouldDisplayBillingNoticeInChrome(restricted, { salesBannerVisible: true, isDesktop: true }), false);
  // Em Vendas mobile com bloqueio simples: mantém a barra compacta única.
  assert.equal(shouldDisplayBillingNoticeInChrome(restricted, { salesBannerVisible: true, isDesktop: false }), true);
  // Em Vendas desktop com pendência dupla (bloqueio + contrato) ou apenas vencida: exibe chip.
  assert.equal(
    shouldDisplayBillingNoticeInChrome({ ...restricted, contract_acceptance_pending: true }, { salesBannerVisible: true, isDesktop: true }),
    true,
  );
  assert.equal(shouldDisplayBillingNoticeInChrome({ ...base, status: 'overdue' }, { salesBannerVisible: true, isDesktop: true }), true);

  const caixaPanel = readFileSync('src/components/CaixaPanel.tsx', 'utf8');
  assert.match(caixaPanel, /salesBannerVisible=\{activeTab === 'operacao'\}/);
  assert.doesNotMatch(caixaPanel, /<KomaBillingNotice[\s\S]*?visible=\{activeTab === 'operacao'\}/);
  assert.match(caixaPanel, /activeTab === 'operacao' && paymentBlock/);
});

test('sidebars mostram apenas status do turno sem botão Fechar caixa fixo na lateral', () => {
  for (const path of [
    'src/components/caixa/navigation/CashierDesktopSidebar.tsx',
    'src/components/caixa/navigation/CashierMobileSidebar.tsx',
  ]) {
    const src = readFileSync(path, 'utf8');
    assert.doesNotMatch(src, /Fechar caixa/);
    assert.doesNotMatch(src, /caixa_fechamento/);
    assert.match(src, /handleSidebarNavigation\('financeiro'/);
  }
});
