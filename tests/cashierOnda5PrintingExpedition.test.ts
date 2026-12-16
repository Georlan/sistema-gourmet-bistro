import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { CaixaOrdersWorkspace, type CaixaOrdersWorkspaceProps } from '../src/components/caixa/orders/CaixaOrdersWorkspace';
import { CashierPickups } from '../src/components/caixa/orders/CashierPickups';
import { CashierCouriers } from '../src/components/caixa/orders/CashierCouriers';
import type { DeliveryOrderView } from '../src/components/caixa/orders/cashierWorkspaceTypes';

const NOW = Date.UTC(2026, 11, 15, 14, 0);
const FUTURE_PREP = new Date(NOW + 45 * 60_000).toISOString();
const FUTURE_SCHED = new Date(NOW + 90 * 60_000).toISOString();
const noop = () => {};

test('CashierPrintingSettings apresenta sequência operacional em 4 passos e separa equipamentos da Cozinha', () => {
  const printing = readFileSync('src/components/caixa/settings/CashierPrintingSettings.tsx', 'utf8');
  assert.match(printing, /Equipamentos e impressão/);
  assert.match(printing, /Status e diagnóstico do agente/);
  assert.match(printing, /Praças e destinos/);
  assert.match(printing, /Teste controlado/);
  assert.match(printing, /Fila de jobs/);
  assert.match(printing, /Abrir fila da Cozinha/);
  assert.match(printing, /não confirma saída física no papel/);
  assert.match(printing, /Impressão não incluída no Kôma Pocket/);

  const idx1 = printing.indexOf('Status e diagnóstico do agente');
  const idx2 = printing.indexOf('Praças e destinos');
  const idx3 = printing.indexOf('Teste controlado');
  const idx4 = printing.indexOf('Fila de jobs');
  assert.ok(idx1 > 0 && idx1 < idx2 && idx2 < idx3 && idx3 < idx4);
});

const scheduledPickup: DeliveryOrderView = {
  id: 'sched-pickup-1',
  numeroPedido: 511,
  cliente: 'Clara Agendada',
  telefone: '85999990011',
  itens: '1x Combo Executivo',
  total: 64,
  canal: 'site',
  origemOperacional: 'cardapio',
  isQuickSale: false,
  quantidadeItens: 1,
  modalidade: 'retirada',
  pago: true,
  confirmedPaymentMethod: 'pix',
  status: 'aceito',
  scheduledFor: FUTURE_SCHED,
  ifoodPreparationStartsAt: FUTURE_PREP,
  criadoEm: '14:00',
};

const quickPickupReady: DeliveryOrderView = {
  id: 'quick-pickup-2',
  numeroPedido: 512,
  cliente: 'Balcão',
  telefone: '',
  itens: '1x Suco',
  total: 18,
  canal: 'site',
  origemOperacional: 'caixa',
  isQuickSale: true,
  quantidadeItens: 1,
  modalidade: 'retirada',
  pago: false,
  amountDue: 18,
  status: 'pronto',
  criadoEm: '14:00',
};

const scheduledPartnerDelivery: DeliveryOrderView = {
  id: 'sched-partner-delivery-3',
  numeroPedido: 513,
  cliente: 'Marcos Parceiro',
  telefone: '85999990022',
  itens: '1x Pizza Grande',
  total: 80,
  canal: 'ifood',
  partner: 'ifood',
  sourceChannel: 'ifood',
  deliveredBy: 'marketplace',
  origemOperacional: 'cardapio',
  isQuickSale: false,
  quantidadeItens: 1,
  modalidade: 'delivery',
  endereco: 'Av. Beira Mar, 1200',
  pago: false,
  amountDue: 80,
  status: 'pronto',
  scheduledFor: FUTURE_SCHED,
  criadoEm: '14:00',
};

function workspaceProps(orders: DeliveryOrderView[]): CaixaOrdersWorkspaceProps {
  return {
    columns: { tableProduction: [], digitalProduction: orders.filter((o) => o.status !== 'pronto'), tableClosing: [], digitalFinalization: orders.filter((o) => o.status === 'pronto') },
    pendingCashPayments: [],
    search: { query: '', onChange: noop },
    acceptance: { orders: [], pendingOrderIds: new Set<string>(), automatic: false, drawerOpen: false, onAutomaticChange: noop, onDrawerChange: noop },
    navigation: { stage: 'digital', expandedCardIds: {}, onStageChange: noop, onToggleCard: noop },
    couriers: { options: [{ id: 7, nome: 'Lucas', ativo: true }], loadState: 'loaded', selectedByOrderId: {}, onChange: noop, onRequestReassignment: noop },
    actions: {
      confirmCashPayment: noop, rejectCashPayment: noop, acceptDigitalOrder: noop, rejectDigitalOrder: noop,
      inspectTableOrder: noop, inspectDigitalOrder: noop, printConference: noop, markTableItemsReady: noop,
      advanceDigitalOrder: noop, dispatchDelivery: noop, openTablePayment: noop, finalizeDigitalOrder: noop,
    },
    isLoading: false,
    now: NOW,
  };
}

test('CaixaOrdersWorkspace destaca agendados, janela de preparo, modo parceiro e filtro único sem segunda fila', () => {
  const html = renderToStaticMarkup(createElement(CaixaOrdersWorkspace, workspaceProps([
    scheduledPickup,
    quickPickupReady,
    scheduledPartnerDelivery,
  ])));
  assert.match(html, /2 pedidos agendados ou em janela de preparo no turno/);
  assert.match(html, /Filtrar agendados \(2\)/);
  assert.match(html, /Agendado para/);
  assert.match(html, /Preparo a partir de/);
  assert.match(html, /Aguarde o horário de preparo/);
  assert.match(html, /Entrega parceiro/);
  assert.match(html, /Balcão rápido/);
});

test('CashierPickups destaca agendados, bloqueia avanço antes da janela e diferencia Balcão rápido', () => {
  const html = renderToStaticMarkup(createElement(CashierPickups, {
    query: '',
    setQuery: noop,
    activeSubTab: 'retiradas',
    hasDeliverySnapshot: true,
    deliveryOrders: [scheduledPickup, quickPickupReady],
    deliveryOrdersLoadState: 'loaded',
    apiBaseUrl: 'http://127.0.0.1:8000',
    authHeaders: {},
    now: NOW,
    handleAcceptPendingDeliveryOrder: async () => {},
    handleRejectPendingDeliveryOrder: noop,
    handleAdvanceDigitalOrder: async () => {},
    handleFinalizeDigitalOrder: async () => {},
    openDeliveryOrderDetails: noop,
  }));
  assert.match(html, /1 agendada\(s\)/);
  assert.match(html, /Filtrar agendadas/);
  assert.match(html, /Agendado para/);
  assert.match(html, /Preparo a partir de/);
  assert.match(html, /Aguarde o horário de preparo/);
  assert.match(html, /Balcão rápido/);
});

test('CashierCouriers destaca agendados e trata entrega pelo parceiro sem exigir entregador interno', () => {
  const html = renderToStaticMarkup(createElement(CashierCouriers, {
    query: '',
    setQuery: noop,
    activeSubTab: 'entregas',
    hasDeliverySnapshot: true,
    deliveryOrders: [scheduledPartnerDelivery],
    deliveryOrdersLoadState: 'loaded',
    selectedMotoboys: {},
    setSelectedMotoboys: noop,
    motoboys: [{ id: 7, nome: 'Lucas Motoboy', ativo: true }],
    motoboysLoadState: 'loaded',
    handleDespacharKanban: async () => {},
    handleFinalizarPedido: async () => true,
    handleAcceptPendingDeliveryOrder: async () => {},
    handleRejectPendingDeliveryOrder: noop,
    handleAdvanceDigitalOrder: async () => {},
    openDeliveryOrderDetails: noop,
    onRequestCourierReassignment: noop,
    onRequestFulfillmentConversion: noop,
    onOpenCourierTeam: noop,
    apiBaseUrl: 'http://127.0.0.1:8000',
    authHeaders: {},
    now: NOW,
  }));
  assert.match(html, /1 agendada\(s\)/);
  assert.match(html, /Filtrar agendadas/);
  assert.match(html, /Agendado para/);
  assert.match(html, /Entrega pelo parceiro/);
  assert.match(html, /Entregar ao parceiro/);
  assert.doesNotMatch(html, /Selecionar entregador\.\.\./);
  assert.match(html, /Gerenciar entregadores/);
});
