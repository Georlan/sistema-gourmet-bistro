import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import {
  PANEL_FEATURE_REGISTRY,
  getPanelFeatureMeta,
  getPendingFeatureMeta,
  getPendingFeaturesByTier,
  isFeatureLockedForCapabilities,
  isFeaturePending,
} from '../src/config/panelFeatureStatus';
import { PendingFeaturePlaceholder } from '../src/components/shared/PendingFeaturePlaceholder';
import {
  CASHIER_SIDEBAR_GROUPS,
  getCashierNavigationTarget,
} from '../src/components/caixa/navigation/cashierNavigation';

test('registry contains every required P1, P2 and grouped P3 entry with honest statuses', () => {
  // P1
  for (const id of ['inicio', 'pix_online', 'treinamento']) {
    assert.equal(isFeaturePending(id), true, `${id} must be pending`);
    assert.equal(getPendingFeatureMeta(id)?.tier, 'P1');
  }
  assert.equal(isFeaturePending('integracoes_status'), false, 'integracoes_status points to real active integrations');
  assert.deepEqual(getPanelFeatureMeta('integracoes_status')?.activeDestination, {
    tab: 'impressao_salao',
    subTab: 'integracoes',
  });

  // Início planned blocks
  const inicioBlocks = getPendingFeatureMeta('inicio')?.plannedBlocks?.map((b) => b.id) ?? [];
  assert.deepEqual(inicioBlocks, [
    'vendas_dia_mes',
    'ticket_medio',
    'meta',
    'origem',
    'formas_pagamento',
    'alertas',
    'onboarding_pct',
  ]);

  // Pix Online planned blocks
  const pixBlocks = getPendingFeatureMeta('pix_online')?.plannedBlocks?.map((b) => b.id) ?? [];
  assert.deepEqual(pixBlocks, ['saldo', 'extrato', 'chaves', 'qr', 'limites', 'saque']);

  // Treinamento planned blocks
  const trainingBlocks = getPendingFeatureMeta('treinamento')?.plannedBlocks?.map((b) => b.id) ?? [];
  assert.deepEqual(trainingBlocks, ['primeiro_produto', 'primeiro_pedido', 'fechar_caixa']);

  // P2
  const requiredP2 = [
    'rel_receita_campanha',
    'rel_recuperacao_inativo',
    'rel_aniversario',
    'rel_avaliacoes',
    'est_importacao_nfe',
    'est_cmv_produto',
    'rep_comparativo_semanal',
    'rep_funil_visita_pedido',
    'rep_tempo_entrega',
    'online_cupom_boas_vindas',
    'online_prova_social',
    'online_pausa_programada',
    'online_banner_campanha',
    'kds_tempo_pedido',
    'kds_chamada_pronto',
    'fin_recorrencia_anexo',
    'fiscal_nfce_homologacao',
    'fiscal_xml_contador',
    'equipe_permissao_fina',
    'equipe_senha_gerente',
    'equipe_historico_alteracoes',
    'entregas_rota_agrupada',
    'entregas_acerto_entregador',
  ];
  for (const id of requiredP2) {
    assert.equal(isFeaturePending(id), true, `${id} must be pending`);
    assert.equal(getPendingFeatureMeta(id)?.tier, 'P2');
  }

  // P3 — strictly ONE grouped "Candidatos" entry
  const p3Entries = getPendingFeaturesByTier('P3');
  assert.equal(p3Entries.length, 1, 'P3 must be ONE grouped Candidatos entry');
  assert.equal(p3Entries[0].id, 'candidatos_p3');
  assert.equal(p3Entries[0].label, 'Candidatos');
  assert.equal(p3Entries[0].plannedBlocks?.length, 11);
});

test('registry copy contains zero promised dates and zero fake currency/percentage metrics', () => {
  const datePattern = /\b(202\d|Q[1-4]\s*202\d|\d{1,2}\/\d{1,2}(?:\/\d{2,4})?)\b/i;
  const fakeMetricPattern = /R\$\s*\d|\b\d{1,3}%\b/;

  for (const entry of Object.values(PANEL_FEATURE_REGISTRY)) {
    const texts = [
      entry.summary,
      entry.missingRequirement,
      ...(entry.plannedBlocks ?? []).flatMap((b) => [b.label, b.description]),
    ];
    for (const text of texts) {
      assert.doesNotMatch(text, datePattern, `Found date-like copy in ${entry.id}: ${text}`);
      assert.doesNotMatch(text, fakeMetricPattern, `Found fake metric copy in ${entry.id}: ${text}`);
    }
  }
});

test('PendingFeaturePlaceholder renders honest pending badge, empty blocks, and zero active buttons', () => {
  const inicio = getPendingFeatureMeta('inicio');
  assert.ok(inicio);

  const html = renderToStaticMarkup(
    React.createElement(PendingFeaturePlaceholder, { feature: inicio, locked: true }),
  );

  assert.match(html, /Pendente/);
  assert.match(html, /Em construção/);
  assert.match(html, /Fora do plano atual/);
  assert.doesNotMatch(html, /<button\b/i, 'Placeholder must not render active action buttons');
  assert.doesNotMatch(html, /R\$\s*\d/);
  assert.doesNotMatch(html, /backdrop-blur/);
});

test('promoting a feature from pending to active happens from the single registry', () => {
  const mutableRegistry = PANEL_FEATURE_REGISTRY as Record<string, { status: 'active' | 'pending' }>;
  const previous = mutableRegistry.pix_online.status;
  try {
    assert.equal(isFeaturePending('pix_online'), true);
    assert.ok(getPendingFeatureMeta('pix_online'));
    mutableRegistry.pix_online.status = 'active';
    assert.equal(isFeaturePending('pix_online'), false);
    assert.equal(getPendingFeatureMeta('pix_online'), undefined);
  } finally {
    mutableRegistry.pix_online.status = previous;
  }
});

test('capability helper respects plan entitlements lock state', () => {
  assert.equal(
    isFeatureLockedForCapabilities('est_importacao_nfe', { inventory: false }),
    true,
  );
  assert.equal(
    isFeatureLockedForCapabilities('est_importacao_nfe', { inventory: true }),
    false,
  );
});

test('owner navigation exposes Início and Pix Online without duplicating active integrations', () => {
  const operacaoGroup = CASHIER_SIDEBAR_GROUPS.find((g) => g.category === 'Operação');
  assert.equal(operacaoGroup?.items[0]?.id, 'inicio');
  assert.deepEqual(getCashierNavigationTarget('inicio'), { tab: 'inicio', subTab: 'resumo' });
  assert.deepEqual(getCashierNavigationTarget('inicio_mapa'), { tab: 'inicio', subTab: 'mapa' });
  assert.deepEqual(getCashierNavigationTarget('inicio_treinamento'), { tab: 'inicio', subTab: 'treinamento' });
  assert.deepEqual(getCashierNavigationTarget('caixa_pix_online'), { tab: 'financeiro', subTab: 'pix_online' });
  assert.deepEqual(getCashierNavigationTarget('config_integracoes'), { tab: 'impressao_salao', subTab: 'integracoes' });
});
