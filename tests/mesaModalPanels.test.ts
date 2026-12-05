import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement, isValidElement, type ComponentProps, type ReactElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { MesaConsumptionPanel } from '../src/components/mesas/MesaConsumptionPanel';
import { MesaTransferMergePanel } from '../src/components/mesas/MesaTransferMergePanel';
import { MesaPrintDialogs } from '../src/components/mesas/MesaPrintDialogs';
import { getCustomerSubtotals, getTableTotal } from '../src/domain';
import type { Order } from '../src/types';

const NOW = Date.UTC(2026, 7, 30, 15);
const table = { id: 7, nome: 'Mesa 7', capacidade: 4 };
const orders: Order[] = ['124-A', '124-AA'].map((displayNumber, index) => ({
  id: 'technical-check-124',
  checkId: 'technical-check-124',
  lancamentoId: `technical-launch-${index}`,
  displayNumber,
  numeroPedido: 124,
  mesaId: 7,
  garcomId: 'waiter-modal',
  tipo: 'Consumo no Local',
  garcomNome: 'Garçom Modal',
  timestamp: NOW - 12 * 60_000,
  statusComanda: null,
  itens: [{
    id: `technical-item-${index}`,
    lancamentoId: `technical-launch-${index}`,
    produtoId: `product-${index}`,
    nome: `Prato ${index}`,
    preco: index === 0 ? 112 : 48,
    observacao: '',
    clienteNome: 'Consumo Geral',
    status: index === 0 ? 'preparando' : 'pronto',
  }],
}));

const consumptionProps = (
  overrides: Partial<ComponentProps<typeof MesaConsumptionPanel>> = {},
): ComponentProps<typeof MesaConsumptionPanel> => ({
  table, orders, currentTime: NOW, activeRole: 'garcom',
  restauranteConfig: {
    taxa_servico_ativa: false,
    perm_garcom_fechar: false,
    perm_garcom_print: true,
    entitlements: { printing: true },
  },
  totalValue: getTableTotal(orders), customerSubtotals: getCustomerSubtotals(orders),
  canTransferTables: true, canTransferItems: true,
  isPrintingDirect: false, directPrintToast: '', confirmClear: false,
  setActiveTab: () => {}, setTransferType: () => {}, setSelectedOrderToPrint: () => {}, setEditingItem: () => {},
  onPrintPreview: () => {}, onPrintValues: () => {}, onCancelItem: () => {}, onDeliverItem: () => {},
  ...overrides,
});

const movementProps = (
  overrides: Partial<ComponentProps<typeof MesaTransferMergePanel>> = {},
): ComponentProps<typeof MesaTransferMergePanel> => ({
  activeTab: 'transferir', table, orders, allOrders: orders,
  salonTables: [table, { id: 8, nome: 'Mesa 8', capacidade: 4 }], originIds: [],
  canTransferTables: true, canTransferItems: true, transferType: 'parcial',
  selectedItemsForTransfer: [], confirmTransferTo: null,
  setTransferType: () => {}, setSelectedItemsForTransfer: () => {}, setConfirmTransferTo: () => {},
  setIsMoving: () => {},
  onTransferTable: async () => {}, onTransferItems: () => {}, onMergeTables: async () => {},
  ...overrides,
});

const printProps = (
  overrides: Partial<ComponentProps<typeof MesaPrintDialogs>> = {},
): ComponentProps<typeof MesaPrintDialogs> => ({
  table, orders, restaurantName: 'Restaurante Modal', activeWaiterNome: 'Garçom Modal',
  restauranteConfig: { taxa_servico_ativa: false },
  showPrintPreview: false, selectedOrderToPrint: null, printSuccess: false,
  setShowPrintPreview: () => {}, setSelectedOrderToPrint: () => {},
  ...overrides,
});

interface InspectableProps {
  title?: string;
  children?: ReactNode;
  id?: string;
  disabled?: boolean;
  onClick?: () => unknown;
}

function elements(node: ReactNode): ReactElement<InspectableProps>[] {
  if (Array.isArray(node)) return node.flatMap(elements);
  if (!isValidElement<InspectableProps>(node)) return [];
  return [node, ...elements(node.props.children)];
}

function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(textOf).join('');
  return isValidElement<InspectableProps>(node) ? textOf(node.props.children) : '';
}

test('consumo mantém lotes, IDs de DOM, valores e ações técnicas por lançamento', () => {
  const calls: unknown[] = [];
  const props = consumptionProps({
    setSelectedOrderToPrint: order => calls.push(['print', order.id, order.lancamentoId, order.displayNumber]),
    onDeliverItem: (checkId, itemId) => calls.push(['serve', checkId, itemId]),
  });
  const html = renderToStaticMarkup(createElement(MesaConsumptionPanel, props));
  assert.match(html, /id="placed-order-technical-launch-0"/);
  assert.match(html, /id="placed-order-technical-launch-1"/);
  assert.match(html, /124-A/);
  assert.match(html, /124-AA/);
  assert.match(html, /R\$ 160,00/);
  const nodes = elements(MesaConsumptionPanel(props));
  nodes.filter(node => node.type === 'button' && textOf(node.props.children) === 'Reimprimir')
    .forEach(node => node.props.onClick!());
  nodes.find(node => node.type === 'button' && textOf(node.props.children) === 'Servir')!.props.onClick!();
  assert.deepEqual(calls, [
    ['print', 'technical-check-124', 'technical-launch-0', '124-A'],
    ['print', 'technical-check-124', 'technical-launch-1', '124-AA'],
    ['serve', 'technical-check-124', 'technical-item-1'],
  ]);
});

test('consumo preserva permissões e só encaminha a confirmação de encerramento ao owner', () => {
  let confirmations = 0;
  const props = consumptionProps({ onCloseTable: () => { confirmations += 1; } });
  assert.doesNotMatch(renderToStaticMarkup(createElement(MesaConsumptionPanel, props)), /close-table-btn-consumo/);
  const allowed = { ...props, restauranteConfig: { perm_garcom_fechar: true }, confirmClear: true };
  const node = elements(MesaConsumptionPanel(allowed)).find(entry => entry.props.id === 'close-table-btn-consumo')!;
  assert.equal(textOf(node.props.children), 'Confirmar encerramento?');
  node.props.onClick!();
  assert.equal(confirmations, 1);
});

test('transferência parcial exige seleção e deixa confirmação/mutação com IDs técnicos no owner', async () => {
  const calls: unknown[] = [];
  const props = movementProps({
    setConfirmTransferTo: destination => calls.push(['confirm', destination]),
    setSelectedItemsForTransfer: selection => calls.push(['selection', selection]),
    onTransferItems: (ids, destination) => { calls.push(['transfer', ids, destination]); },
  });
  const target = (overrides = {}) => elements(MesaTransferMergePanel({ ...props, ...overrides }))
    .find(node => node.props.id === 'transfer-target-mesa-8')!;
  assert.equal(target().props.disabled, true);
  target().props.onClick!();
  assert.deepEqual(calls, []);

  const selection = { selectedItemsForTransfer: ['technical-item-1'] };
  target(selection).props.onClick!();
  assert.deepEqual(calls, [['confirm', 8]]);
  await target({ ...selection, confirmTransferTo: 8 }).props.onClick!();
  assert.deepEqual(calls, [
    ['confirm', 8], ['transfer', ['technical-item-1'], 8], ['selection', []], ['confirm', null],
  ]);
});

test('transferência parcial assíncrona preserva seleção durante processamento e em caso de falha, limpando apenas após sucesso', async () => {
  const events: unknown[] = [];
  let resolveTransfer!: (ok: boolean) => void;
  const baseProps = movementProps({
    selectedItemsForTransfer: ['technical-item-0', 'technical-item-1'],
    confirmTransferTo: 8,
    setIsMoving: value => events.push(['transferring', value]),
    setSelectedItemsForTransfer: selection => events.push(['selection', selection]),
    setConfirmTransferTo: destination => events.push(['confirm', destination]),
    onTransferItems: (ids, destination) => {
      events.push(['transfer', ids, destination]);
      return new Promise<boolean>(resolve => { resolveTransfer = resolve; });
    },
  });

  // 1. Clique confirma o envio mas não limpa a seleção enquanto a Promise está pendente
  const targetBtn = elements(MesaTransferMergePanel(baseProps))
    .find(node => node.props.id === 'transfer-target-mesa-8')!;
  targetBtn.props.onClick!();
  assert.deepEqual(events, [
    ['transferring', true],
    ['transfer', ['technical-item-0', 'technical-item-1'], 8],
  ]);

  // Enquanto isMoving=true, o botão de destino mostra estado de processamento e fica desabilitado contra duplo clique
  const pendingHtml = renderToStaticMarkup(createElement(MesaTransferMergePanel, {
    ...baseProps,
    isMoving: true,
  }));
  assert.match(pendingHtml, /Transferindo\.\.\./);
  const pendingTarget = elements(MesaTransferMergePanel({ ...baseProps, isMoving: true }))
    .find(node => node.props.id === 'transfer-target-mesa-8')!;
  assert.equal(pendingTarget.props.disabled, true);
  pendingTarget.props.onClick!();
  assert.equal(events.filter(e => Array.isArray(e) && e[0] === 'transfer').length, 1);

  // 2. Se o servidor rejeitar (resolve(false)), a seleção de itens é preservada para nova tentativa
  resolveTransfer(false);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(events, [
    ['transferring', true],
    ['transfer', ['technical-item-0', 'technical-item-1'], 8],
    ['transferring', false],
    ['confirm', null],
  ]);

  // 3. Em nova tentativa bem-sucedida (resolve(true)), a seleção e a confirmação são limpas após confirmação do servidor
  events.length = 0;
  targetBtn.props.onClick!();
  resolveTransfer(true);
  await new Promise(resolve => setTimeout(resolve, 0));
  assert.deepEqual(events, [
    ['transferring', true],
    ['transfer', ['technical-item-0', 'technical-item-1'], 8],
    ['selection', []],
    ['transferring', false],
    ['confirm', null],
  ]);
});

test('mesclagem preserva origem/destino e bloqueia mesa já mesclada', () => {
  const calls: unknown[] = [];
  const props = movementProps({
    activeTab: 'mesclar', confirmTransferTo: 8,
    onMergeTables: async (source, destination) => { calls.push([source, destination]); },
  });
  elements(MesaTransferMergePanel(props)).find(node => node.props.id === 'merge-target-mesa-free-8')!.props.onClick!();
  assert.deepEqual(calls, [[7, 8]]);
  const blocked = renderToStaticMarkup(createElement(MesaTransferMergePanel, {
    ...props, allOrders: [...orders, { ...orders[0], mesaId: 8, mesaOrigemId: 9 }],
  }));
  assert.match(blocked, /id="merge-target-mesa-8" disabled=""/);
  assert.match(blocked, /Limite Atingido/);
});

test('diálogos não habilitam impressão nem exibem sucesso sem handlers reais', () => {
  const html = renderToStaticMarkup(createElement(MesaPrintDialogs, printProps({
    showPrintPreview: true, selectedOrderToPrint: orders[1],
  })));
  assert.match(html, /id="finalize-physical-print-btn" disabled=""/);
  assert.equal((html.match(/disabled=""/g) || []).length, 3);
  assert.doesNotMatch(html, /enviada com sucesso/);
});

test('diálogos encaminham reimpressão, conta e lançamento sem confundir identidade humana com técnica', () => {
  const calls: unknown[] = [];
  const props = printProps({
    showPrintPreview: true, selectedOrderToPrint: orders[1],
    onPrintReceipt: valuesOnly => { calls.push(['receipt', valuesOnly]); },
    onPrintKitchenLaunch: launchId => { calls.push(['kitchen', launchId]); },
  });
  const nodes = elements(MesaPrintDialogs(props));
  for (const label of ['Reimpressão total', 'Imprimir Conta', 'Imprimir Via Cozinha']) {
    nodes.find(node => node.type === 'button' && textOf(node.props.children) === label)!.props.onClick!();
  }
  assert.deepEqual(calls, [['receipt', false], ['receipt', true], ['kitchen', 'technical-launch-1']]);
  const html = renderToStaticMarkup(createElement(MesaPrintDialogs, props));
  assert.match(html, /<strong>LOTE:<\/strong> #124-AA/);
  assert.doesNotMatch(html, /Apenas Valores|Extrato Completo|disabled=""|enviada com sucesso/);
});

test('editor recebe cliente e quantidade válida antes da confirmação', () => {
  const calls: unknown[] = [];
  const view = MesaConsumptionPanel(consumptionProps({ restauranteConfig: { perm_garcom_editar: true },
    setEditingItem: item => calls.push(item) }));
  const edit = elements(view).find(node => node.props.title === 'Editar observação do item')!;
  edit.props.onClick!();
  assert.deepEqual(calls, [{ id: 'technical-item-0', produtoId: 'product-0', nome: 'Prato 0',
    observacao: '', clienteNome: 'Consumo Geral', quantidade: 1, orderId: 'technical-check-124' }]);
});

test('cancelamento no painel de consumo desabilita lixeira no último item ativo da comanda ou quando há pagamento', () => {
  const singleOrder: Order[] = [{
    ...orders[0],
    itens: [orders[0].itens[0]],
  }];
  const singleHtml = renderToStaticMarkup(createElement(MesaConsumptionPanel, consumptionProps({
    orders: singleOrder,
    restauranteConfig: { perm_garcom_cancelar: true },
  })));
  assert.match(singleHtml, /id="cancel-item-btn-technical-item-0"[^>]*disabled=""/);
  assert.match(singleHtml, /Último item ativo da comanda — solicite o cancelamento do pedido ou liberação da mesa no Caixa\./);
  assert.match(singleHtml, /id="cancel-restriction-note-technical-item-0"/);
  assert.match(singleHtml, /Último item ativo da comanda: solicite o cancelamento do pedido no Caixa\./);

  const multiCalls: unknown[] = [];
  const multiProps = consumptionProps({
    orders,
    restauranteConfig: { perm_garcom_cancelar: true },
    onCancelItem: (itemId) => { multiCalls.push(itemId); },
  });
  const multiHtml = renderToStaticMarkup(createElement(MesaConsumptionPanel, multiProps));
  assert.doesNotMatch(multiHtml, /id="cancel-restriction-note-/);
  const multiNodes = elements(MesaConsumptionPanel(multiProps));
  const cancelBtn0 = multiNodes.find(node => node.props.id === 'cancel-item-btn-technical-item-0')!;
  assert.equal(Boolean(cancelBtn0.props.disabled), false);
  const prevConfirm = globalThis.confirm;
  globalThis.confirm = () => true;
  try {
    cancelBtn0.props.onClick!();
  } finally {
    globalThis.confirm = prevConfirm;
  }
  assert.deepEqual(multiCalls, ['technical-item-0']);

  const paidOrders: Order[] = orders.map((order, idx) => idx === 0 ? { ...order, valorPago: 20 } : order);
  const paidHtml = renderToStaticMarkup(createElement(MesaConsumptionPanel, consumptionProps({
    orders: paidOrders,
    restauranteConfig: { perm_garcom_cancelar: true },
  })));
  assert.match(paidHtml, /id="cancel-item-btn-technical-item-0"[^>]*disabled=""/);
  assert.match(paidHtml, /Há pagamento registrado nesta comanda\. Solicite o cancelamento ou estorno no Caixa\./);
  assert.match(paidHtml, /id="cancel-restriction-note-technical-item-0"/);
  assert.match(paidHtml, /Comanda com pagamento: solicite estorno ou cancelamento no Caixa\./);
});

