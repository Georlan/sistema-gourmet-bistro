import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement, type ComponentProps } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { MesaConsumptionPanel } from '../src/components/mesas/MesaConsumptionPanel';
import { MesaTransferMergePanel } from '../src/components/mesas/MesaTransferMergePanel';
import { deriveTableOperationalState } from '../src/domain/operationalState';
import { getCustomerSubtotals, getTableTotal } from '../src/domain';
import type { Order } from '../src/types';

const NOW = Date.UTC(2026, 7, 30, 15);
const table = { id: 4, nome: 'Mesa 4', capacidade: 4 };

const multiLaunchCheck: Order[] = ['104-A', '104-B'].map((displayNumber, index) => ({
  id: 'chk-104',
  checkId: 'chk-104',
  lancamentoId: `launch-104-${index}`,
  displayNumber,
  numeroPedido: 104,
  mesaId: 4,
  garcomId: 'g-1',
  tipo: 'Consumo no Local',
  garcomNome: 'Carlos Garçom',
  timestamp: NOW - 10 * 60_000,
  statusComanda: 'aguardando_pagamento',
  valorPago: 20,
  itens: [{
    id: `item-104-${index}`,
    lancamentoId: `launch-104-${index}`,
    produtoId: `p-${index}`,
    nome: index === 0 ? 'Prato Principal' : 'Bebida',
    preco: index === 0 ? 50 : 15,
    observacao: '',
    clienteNome: 'Consumo Geral',
    status: 'entregue',
  }],
}));

const baseProps = (
  overrides: Partial<ComponentProps<typeof MesaConsumptionPanel>> = {},
): ComponentProps<typeof MesaConsumptionPanel> => ({
  table,
  operationalState: deriveTableOperationalState({ table, orders: multiLaunchCheck, now: NOW }),
  isPaymentLocked: true,
  orders: multiLaunchCheck,
  currentTime: NOW,
  activeRole: 'garcom',
  restauranteConfig: {
    taxa_servico_ativa: false,
    perm_garcom_fechar: true,
    perm_garcom_editar: true,
    perm_garcom_print: true,
    entitlements: { printing: true },
  },
  totalValue: getTableTotal(multiLaunchCheck),
  customerSubtotals: getCustomerSubtotals(multiLaunchCheck),
  canTransferTables: true,
  canTransferItems: true,
  isPrintingDirect: false,
  directPrintToast: '',
  confirmClear: false,
  setActiveTab: () => {},
  setTransferType: () => {},
  setSelectedOrderToPrint: () => {},
  setEditingItem: () => {},
  onPrintPreview: () => {},
  onPrintValues: () => {},
  onCloseTable: () => {},
  onCancelItem: () => {},
  ...overrides,
});

test('consumo deduplica valorPago por comanda entre múltiplos lançamentos, remove contradição e bloqueia edição/lançamento em fechamento', () => {
  const html = renderToStaticMarkup(createElement(MesaConsumptionPanel, baseProps()));
  assert.match(html, /Conta em fechamento · pagamento no Caixa\./);
  assert.match(html, /Aguardar recebimento no Caixa/);
  assert.match(html, /Já pago: R\$ 20,00/);
  assert.match(html, /Falta: R\$ 45,00/);
  assert.doesNotMatch(html, /Já pago: R\$ 40,00/);
  assert.doesNotMatch(html, /close-table-btn-consumo/);
  assert.doesNotMatch(html, /Lançar pedido/);
  assert.doesNotMatch(html, /Adicionar Itens/);
  assert.doesNotMatch(html, /Editar observação do item/);
});

test('fechar mesa em andamento exibe Encerrando… com botão desabilitado contra toque duplo quando permitido', () => {
  const openOrders = multiLaunchCheck.map(order => ({ ...order, statusComanda: null }));
  const html = renderToStaticMarkup(createElement(MesaConsumptionPanel, baseProps({
    orders: openOrders,
    operationalState: deriveTableOperationalState({ table, orders: openOrders, now: NOW }),
    isPaymentLocked: false,
    confirmClear: true,
    isClosingTable: true,
  })));
  assert.match(html, /id="close-table-btn-consumo"[^>]*disabled=""/);
  assert.match(html, /Encerrando…/);
});

test('CTA principal do garçom acompanha estado real: servir prontos, lançar pedido, solicitar conta e liberar mesa quitada', () => {
  const readyOrder: Order[] = [{
    ...multiLaunchCheck[0],
    statusComanda: null,
    valorPago: 0,
    itens: [{ ...multiLaunchCheck[0].itens[0], status: 'pronto' }],
  }];
  const readyHtml = renderToStaticMarkup(createElement(MesaConsumptionPanel, baseProps({
    orders: readyOrder,
    operationalState: deriveTableOperationalState({ table, orders: readyOrder, now: NOW }),
    isPaymentLocked: false,
    onDeliverItem: () => {},
    onRequestBill: () => {},
  })));
  assert.match(readyHtml, /id="waiter-serve-ready-btn"[^>]*>.*Servir prontos \(1\)/);

  const prepOrder: Order[] = [{
    ...multiLaunchCheck[0],
    statusComanda: null,
    valorPago: 0,
    itens: [{ ...multiLaunchCheck[0].itens[0], status: 'preparando' }],
  }];
  const prepHtml = renderToStaticMarkup(createElement(MesaConsumptionPanel, baseProps({
    orders: prepOrder,
    operationalState: deriveTableOperationalState({ table, orders: prepOrder, now: NOW }),
    isPaymentLocked: false,
    onRequestBill: () => {},
  })));
  assert.match(prepHtml, /id="waiter-launch-order-btn"[^>]*>.*Lançar pedido/);
  assert.match(prepHtml, /id="waiter-request-bill-secondary-btn"[^>]*>.*Solicitar conta/);

  const servedOrder: Order[] = [{
    ...multiLaunchCheck[0],
    statusComanda: null,
    valorPago: 0,
    itens: [{ ...multiLaunchCheck[0].itens[0], status: 'entregue' }],
  }];
  const servedHtml = renderToStaticMarkup(createElement(MesaConsumptionPanel, baseProps({
    orders: servedOrder,
    operationalState: deriveTableOperationalState({ table, orders: servedOrder, now: NOW }),
    isPaymentLocked: false,
    onRequestBill: () => {},
  })));
  assert.match(servedHtml, /id="waiter-request-bill-btn"[^>]*>.*Solicitar conta/);

  const settledOrders = multiLaunchCheck.map(order => ({ ...order, valorPago: 65 }));
  const settledHtml = renderToStaticMarkup(createElement(MesaConsumptionPanel, baseProps({
    orders: settledOrders,
    operationalState: deriveTableOperationalState({ table, orders: settledOrders, now: NOW }),
    isPaymentLocked: true,
  })));
  assert.match(settledHtml, /id="close-table-btn-consumo"[^>]*>.*Liberar mesa/);
});

test('painel de mesclagem não contém emojis e CashierCouriers protege ações contra toque duplo', () => {
  const mergedHtml = renderToStaticMarkup(createElement(MesaTransferMergePanel, {
    compact: true,
    activeTab: 'mesclar',
    table,
    orders: multiLaunchCheck,
    allOrders: multiLaunchCheck,
    salonTables: [table, { id: 5, nome: 'Mesa 5', capacidade: 4 }],
    originIds: [9],
    canTransferTables: true,
    canTransferItems: true,
    transferType: 'mesclar',
    selectedItemsForTransfer: [],
    confirmTransferTo: null,
    setTransferType: () => {},
    setSelectedItemsForTransfer: () => {},
    setConfirmTransferTo: () => {},
    setIsMoving: () => {},
    onTransferTable: async () => {},
    onTransferItems: () => {},
    onMergeTables: async () => {},
  }));
  assert.doesNotMatch(mergedHtml, /🚫/);
  assert.match(mergedHtml, /Mesclagem indisponível/);

  const couriersSrc = readFileSync(new URL('../src/components/caixa/orders/CashierCouriers.tsx', import.meta.url), 'utf8');
  const teamCouriersSrc = readFileSync(new URL('../src/components/caixa/team/EquipeEntregadoresTab.tsx', import.meta.url), 'utf8');
  assert.match(couriersSrc, /runOrderAction\(order\.id,\s*\(\)\s*=>\s*handleRejectPendingDeliveryOrder\(order\)\)/);
  assert.match(teamCouriersSrc, /runCourierAction\(courierKey/);
  assert.match(teamCouriersSrc, /if \(addingCourierRef\.current\) return;/);
});
