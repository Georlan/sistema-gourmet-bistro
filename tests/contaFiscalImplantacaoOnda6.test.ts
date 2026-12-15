import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { isQaPreviewsEnabled, QA_FEATURE_PREVIEWS, QA_PREVIEWS_STATUS_LABEL } from '../src/config/qaPreviews';
import { resolveAccountCapabilityMatrix, splitCommercialModules } from '../src/config/subscriptionPlans';
import { QaFeaturePreviews } from '../src/components/assinatura/QaFeaturePreviews';

const source = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

test('B6: módulos e dispositivos são separados a partir de product-contract.json com autoridade de entitlements', () => {
  const { modules, devices } = splitCommercialModules();

  assert.deepEqual(
    devices.map((entry) => entry.id),
    ['totem', 'tablet_menu', 'smartpos', 'tef'],
  );
  assert.ok(modules.some((entry) => entry.id === 'kitchen_printing'));
  assert.ok(modules.some((entry) => entry.id === 'fiscal'));

  // Sem entitlements autorizados do servidor, nenhuma capacidade operacional é marcada como ativa.
  const withoutBackend = resolveAccountCapabilityMatrix('pro', undefined);
  assert.equal(withoutBackend.every((cap) => cap.active === false && cap.authoritative === false), true);
  assert.equal(withoutBackend.find((cap) => cap.id === 'printing')?.includedInPlan, true);
  assert.equal(withoutBackend.find((cap) => cap.id === 'loyalty')?.includedInPlan, false);

  const withBackend = resolveAccountCapabilityMatrix('pro', {
    printing: true,
    kds: true,
    waiter_app: true,
    inventory: true,
    advanced_reports: true,
    courier_app: true,
    loyalty: false,
    coupons: false,
  });
  assert.equal(withBackend.find((cap) => cap.id === 'printing')?.active, true);
  assert.equal(withBackend.find((cap) => cap.id === 'loyalty')?.active, false);
  assert.equal(withBackend.every((cap) => cap.authoritative === true), true);
});

test('QA previews: flag permanece desligada em produção e só ativa em QA explícito', () => {
  assert.equal(
    isQaPreviewsEnabled({
      envFlag: undefined,
      hostname: 'app.komafood.com.br',
      search: '?qa_previews=1',
      sessionFlag: '1',
    }),
    false,
  );
  assert.equal(
    isQaPreviewsEnabled({
      envFlag: undefined,
      hostname: 'koma.pages.dev',
      search: '?qa_previews=1',
      sessionFlag: '1',
    }),
    false,
  );
  assert.equal(
    isQaPreviewsEnabled({
      envFlag: undefined,
      hostname: '127.0.0.1',
      search: '',
      sessionFlag: null,
    }),
    false,
  );
  assert.equal(
    isQaPreviewsEnabled({
      envFlag: undefined,
      hostname: '127.0.0.1',
      search: '?qa_previews=1',
      sessionFlag: null,
    }),
    true,
  );
  assert.equal(
    isQaPreviewsEnabled({
      envFlag: '1',
      hostname: 'app.komafood.com.br',
      search: '',
      sessionFlag: null,
    }),
    true,
  );
});

test('QA previews: Totem/tablet, balança/peso e rodízio exibem estado honesto e zero botão de salvar/cobrar/prometer data', () => {
  assert.deepEqual(
    QA_FEATURE_PREVIEWS.map((item) => item.id),
    ['totem_tablet', 'balanca_peso', 'rodizio'],
  );

  const html = renderToStaticMarkup(createElement(QaFeaturePreviews, { contextLabel: 'Conta & assinatura' }));
  assert.ok(html.includes(QA_PREVIEWS_STATUS_LABEL));
  assert.ok(html.includes('Totem &amp; Tablet de autoatendimento'));
  assert.ok(html.includes('Balança &amp; Prato por peso'));
  assert.ok(html.includes('Rodízio &amp; Buffet por pessoa'));
  assert.doesNotMatch(html, />(Salvar|Contratar|Ativar|Cobrar|Pagar|Confirmar pedido)</i);
  assert.doesNotMatch(html, /previsão:|lançamento em \d{2}\/\d{2}/i);
});

test('B6 vs B10: Conta & assinatura e Fiscal separam explicitamente SaaS KÔMA de NFC-e do restaurante', () => {
  const assinatura = source('src/components/assinatura/AssinaturaPixTab.tsx');
  const docs = source('src/components/assinatura/ContractDocumentsPanel.tsx');
  const fiscal = source('src/components/caixa/settings/CashierFiscalSettings.tsx');

  assert.match(assinatura, /Faturamento SaaS do KÔMA ≠ Fiscal do restaurante/);
  assert.match(assinatura, /resolveAccountCapabilityMatrix/);
  assert.match(docs, /não substitui documentos fiscais \(NFC-e\) do restaurante/);
  assert.match(fiscal, /Fiscal do restaurante \(NFC-e · SEFAZ\)/);
  assert.match(fiscal, /Faturamento SaaS do KÔMA \(separado\)/);
  assert.match(fiscal, /Pendências atuais/);
  assert.ok(fiscal.indexOf('<header') < fiscal.indexOf('<CashierFiscalProducts'));
});

test('B13/B14: implantação, migração assistida e ajuda mantêm fluxo direto sem tocar QuickMenuImportModal', () => {
  const setupPanel = source('src/components/caixa/settings/CashierInitialSetupPanel.tsx');
  const support = source('src/components/app/CustomerSupportWidget.tsx');
  const onboarding = source('src/components/onboarding/FirstAccessOnboarding.tsx');

  assert.match(setupPanel, /1\. Primeiros passos da implantação/);
  assert.match(setupPanel, /2\. Importação de cardápio e migração assistida/);
  assert.match(setupPanel, /3\. Ajuda operacional e suporte/);
  assert.match(setupPanel, /loadState === 'loaded' && summary !== null/);
  assert.match(setupPanel, /catalog-assistance-unavailable/);
  assert.match(setupPanel, /CatalogAssistanceUpload/);
  assert.match(setupPanel, /openCustomerSupport/);
  assert.match(support, /id: 'implantacao'/);
  assert.match(support, /id: 'fiscal'/);
  assert.match(support, /id: 'conta_assinatura'/);
  assert.match(onboarding, /3 caminhos diretos para começar/);
});
