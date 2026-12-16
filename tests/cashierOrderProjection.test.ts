import assert from 'node:assert/strict';
import test from 'node:test';
import type { Order, OrderItem, Table } from '../src/types';
import { deriveFinancialState, deriveProductionState } from '../src/domain/operationalState';
import {
  getLatestCashierCardKey,
  getCashierHumanOrderNumber,
  getCashierOrderSlaData,
  getCashierTableOrderPresentation,
  getDigitalOrderActionCapability,
  isCashierTableOrder,
  projectCashierDeliveryState,
  projectCashierTableSlices,
} from '../src/domain/cashierOrderProjection';
import { projectCashierSalonTables } from '../src/domain/cashierSalonProjection';

const NOW = Date.UTC(2026, 7, 30, 15, 30);
const TABLE: Table = { id: 7, capacidade: 4, nome: 'Varanda' };
const item = (id: string, status: OrderItem['status'], preco: number, extra: Partial<OrderItem> = {}): OrderItem => ({
  id, produtoId: `product-${id}`, nome: `Item ${id}`, preco,
  observacao: '', clienteNome: 'Consumo Geral', status, pago: false,
  lancamentoId: 'launch-24-a', ...extra,
});
const check = (itens: OrderItem[], extra: Partial<Order> = {}): Order => ({
  id: 'check-24', numeroPedido: 24, mesaId: 7, garcomId: 'waiter',
  garcomNome: 'Garçom', timestamp: NOW - 60_000, tipo: 'Consumo no Local',
  statusComanda: null, valorPago: 0, itens, ...extra,
});
const total = (order: Order) => order.itens.reduce((sum, entry) => sum + entry.preco, 0);
const slices = (orders: Order[]) => projectCashierTableSlices(orders, [TABLE], NOW);

test('fatias conservam R$112 em preparo + R$48 pronto sem inferir pedido de conta', () => {
  const order = check([
    item('a1', 'preparando', 64), item('a2', 'preparando', 48),
    item('b1', 'pronto', 48, { lancamentoId: 'launch-24-b' }),
  ]);
  const result = slices([order]);
  assert.deepEqual(result.tableOrdersInProduction.map(total), [112]);
  assert.deepEqual(result.tableOrdersReady.map(total), [48]);
  assert.equal(result.tableOrdersReady[0].contaPedida, false);
  assert.equal(result.tableOrdersReady[0].itensEmPreparoCount, 2);
  assert.equal(deriveFinancialState([order]), 'OPEN');
  assert.equal(result.tableOrdersInProduction[0].id, 'launch-24-a');
  assert.equal(result.tableOrdersInProduction[0].comandaId, 'check-24');
  assert.equal(result.tableOrdersInProduction[0].projectionScope, 'launch');
  assert.equal(result.tableOrdersReady[0].projectionScope, 'table');
});

test('conta pedida desloca R$160 integral sem apagar o preparo nem alterar items', () => {
  const order = check([item('a', 'preparando', 112), item('b', 'pronto', 48)], {
    statusComanda: 'aguardando_pagamento',
  });
  const result = slices([order]);
  assert.equal(result.tableOrdersInProduction.length, 0);
  assert.equal(total(result.tableOrdersReady[0]), 160);
  assert.equal(result.tableOrdersReady[0].contaPedida, true);
  assert.deepEqual(result.tableOrdersReady[0].itens.map(entry => entry.status), ['preparando', 'pronto']);
  assert.equal(deriveProductionState(result.tableOrdersReady[0].itens).preparingItemCount, 1);
  assert.equal(result.tableOrdersReady[0].itensEmPreparoCount, 1);
  assert.equal(deriveFinancialState([order]), 'AWAITING_PAYMENT');
});

test('todos prontos ainda OPEN; entregues sem conta pedida não criam fatia de fechamento', () => {
  const ready = check([item('a', 'pronto', 48), item('b', 'pronto', 112)]);
  const readyResult = slices([ready]);
  assert.equal(readyResult.tableOrdersInProduction.length, 0);
  assert.equal(total(readyResult.tableOrdersReady[0]), 160);
  assert.equal(readyResult.tableOrdersReady[0].contaPedida, false);
  const served = check([item('served', 'entregue', 160)]);
  assert.deepEqual(slices([served]), { tableOrdersInProduction: [], tableOrdersReady: [] });
  assert.equal(deriveFinancialState([served]), 'OPEN');
});

test('preparando pago permanece em produção; pago/cancelado não entra no fechamento', () => {
  const order = check([
    item('paid-preparing', 'preparando', 112, { pago: true }),
    item('unpaid-ready', 'pronto', 48),
    item('paid-ready', 'pronto', 200, { pago: true }),
    item('cancelled', 'cancelado', 300),
  ], { valorPago: 112 });
  const result = slices([order]);
  assert.deepEqual(result.tableOrdersInProduction[0].itens.map(entry => entry.id), ['paid-preparing']);
  assert.equal(total(result.tableOrdersInProduction[0]), 112);
  assert.equal(total(result.tableOrdersReady[0]), 48);
  assert.equal(result.tableOrdersReady[0].itensEmPreparoCount, 0);
  assert.equal(deriveFinancialState([order]), 'OPEN');
  const requested = slices([{ ...order, statusComanda: 'aguardando_pagamento' }]);
  assert.equal(total(requested.tableOrdersReady[0]), 48);
  assert.deepEqual(slices([check([item('cancelled', 'cancelado', 300)])]), {
    tableOrdersInProduction: [], tableOrdersReady: [],
  });
});

test('duas comandas e múltiplos lançamentos preservam IDs técnicos e agregado da mesa', () => {
  const result = slices([
    check([
      item('a', 'preparando', 64),
      item('b', 'preparando', 48, { lancamentoId: 'launch-24-b' }),
      item('ready-24', 'pronto', 20),
    ]),
    check([item('ready-25', 'pronto', 28)], {
      id: 'check-25', numeroPedido: 25, timestamp: NOW - 90 * 60_000,
    }),
  ]);
  assert.deepEqual(result.tableOrdersInProduction.map(order => order.id), ['launch-24-a', 'launch-24-b']);
  assert.deepEqual(result.tableOrdersInProduction.map(order => order.numeroPedido), [24, 24]);
  const closing = result.tableOrdersReady[0];
  assert.equal(result.tableOrdersReady.length, 1);
  assert.equal(closing.id, 'check-24');
  assert.deepEqual(closing.comandaIds, ['check-24', 'check-25']);
  assert.deepEqual(closing.numeroPedidos, [24, 25]);
  assert.deepEqual(closing.itens.map(entry => entry.comandaId), ['check-24', 'check-25']);
  assert.equal(closing.aberta_em, NOW - 90 * 60_000);
  assert.equal(total(closing), 48);
});

test('legado usa check.id sem fabricar lançamento/identidade e aceita alias items', () => {
  const legacy = check([item('legacy', 'preparando', 48, { lancamentoId: undefined })]);
  const result = slices([legacy]);
  assert.equal(result.tableOrdersInProduction[0].id, legacy.id);
  assert.equal(result.tableOrdersInProduction[0].lancamentoId, undefined);
  assert.equal(result.tableOrdersInProduction[0].displayNumber, undefined);
  const alias = { ...legacy, itens: undefined, items: legacy.itens } as unknown as Order;
  assert.deepEqual(slices([alias]), result);
  assert.deepEqual(slices([check([])]), { tableOrdersInProduction: [], tableOrdersReady: [] });
});

test('displayNumber só acompanha lançamento comprovado; agregado não assume primeiro pedido', () => {
  const order = check([
    item('a', 'preparando', 64),
    item('b', 'preparando', 48, { lancamentoId: 'launch-24-b' }),
    item('ready', 'pronto', 48),
  ], { lancamentoId: 'launch-24-a', displayNumber: '24-A' });
  const result = slices([order]);
  assert.deepEqual(result.tableOrdersInProduction.map(entry => entry.displayNumber), ['24-A', undefined]);
  assert.equal(getCashierHumanOrderNumber(result.tableOrdersInProduction[0]), '24-A');
  const presentation = getCashierTableOrderPresentation(result.tableOrdersInProduction[0], [TABLE]);
  assert.equal(presentation.title, 'Pedido 24-A');
  assert.match(presentation.subtitle, /Varanda/);
  assert.equal(result.tableOrdersReady[0].displayNumber, undefined);
  assert.equal(getCashierHumanOrderNumber({ ...result.tableOrdersReady[0], displayNumber: '24-A' }), '24');
  // Adding lancamentoId here would change the existing modal reprint route.
  assert.equal(result.tableOrdersInProduction[0].lancamentoId, undefined);
  assert.equal(getCashierHumanOrderNumber({ id: 'temp-order', displayNumber: '24-A' }), '…');
});

test('fatias mantêm precondição snapshot ativo; filtro terminal pertence ao Salão', () => {
  for (const status of ['fechada', 'fechado', 'cancelada', 'cancelado', 'finalizada', 'finalizado']) {
    const order = check([item('a', 'preparando', 48)], { status });
    assert.equal(slices([order]).tableOrdersInProduction.length, 1);
    const salon = projectCashierSalonTables([TABLE], [order], [], NOW)[0];
    assert.equal(salon.tableOrders.length, 0);
    assert.equal(salon.isOccupied, false);
  }
});

test('Salão conserva livre/ocupada/mesclada e consumo próprio, separado do financeiro', () => {
  assert.equal(projectCashierSalonTables([TABLE], [], [], NOW)[0].isOccupied, false);
  assert.equal(projectCashierSalonTables([TABLE], [check([])], [], NOW)[0].isOccupied, true);
  const ready = check([item('ready', 'pronto', 48), item('paid', 'entregue', 112, { pago: true })]);
  const salon = projectCashierSalonTables([TABLE], [ready], [], NOW)[0];
  assert.equal(salon.total, 160);
  assert.equal(salon.hasPendingPayment, false);
  assert.equal(salon.operational.production.hasReadyItems, true);
  assert.equal(salon.operational.financial, 'OPEN');
  assert.equal(projectCashierSalonTables([TABLE], [ready], [{ comanda_id: 'check-24' }], NOW)[0].hasPendingPayment, true);
  assert.equal(projectCashierSalonTables([{ ...TABLE, status: 'aguardando_pagamento' }], [], [], NOW)[0].hasPendingPayment, true);
  const merged = projectCashierSalonTables([{ id: 8, capacidade: 4 }], [check([], { mesaOrigemId: 8 })], [], NOW)[0];
  assert.equal(merged.isMerged, true);
  assert.equal(merged.displayMesaId, 7);
});

test('modalidade digital não entra nas fatias físicas, inclusive com mesaId positivo', () => {
  for (const tipo of ['Retirada', 'Entrega', 'delivery']) {
    const order = check([item('a', 'preparando', 48)], { tipo: tipo as Order['tipo'] });
    assert.equal(isCashierTableOrder(order), false);
    assert.equal(slices([order]).tableOrdersInProduction.length, 0);
  }
  assert.equal(isCashierTableOrder(check([], { mesaId: 0 })), false);
  assert.equal(slices([check([item('invalid-table', 'preparando', 48)], { mesaId: Number.NaN })]).tableOrdersInProduction.length, 0);
});

test('delivery mantém colunas, labels e alias legado sem inferir financeiro', () => {
  assert.equal(projectCashierDeliveryState('pendente').awaitingAcceptance, true);
  assert.equal(projectCashierDeliveryState('analise').awaitingAcceptance, true);
  assert.equal(projectCashierDeliveryState('producao').inProduction, true);
  assert.equal(projectCashierDeliveryState('pronto', 'retirada').label, 'Pronto para retirada');
  assert.equal(projectCashierDeliveryState('pronto', 'delivery').label, 'Pronto para sair');
  assert.equal(projectCashierDeliveryState('transito', 'delivery').label, 'Em rota');
  assert.equal(projectCashierDeliveryState('transito', 'retirada').label, 'Aguardando retirada');
  assert.equal(projectCashierDeliveryState('saiu_para_entrega').inFinalization, true);
  assert.equal(projectCashierDeliveryState('saiu_para_entrega').active, false);
  assert.equal(projectCashierDeliveryState('finalizado').active, false);
  assert.equal('financial' in projectCashierDeliveryState('pronto'), false);
});

test('SLA usa relógio explícito e preserva limiares, formatos e precedência de mesa', () => {
  for (const [minutes, tone] of [[14, 'is-normal'], [15, 'is-attention'], [25, 'is-attention'], [26, 'is-late']] as const) {
    const sla = getCashierOrderSlaData({ timestamp: NOW - minutes * 60_000 }, NOW);
    assert.equal(sla.minutes, minutes);
    assert.equal(sla.borderTopClass, tone);
    assert.equal(sla.label, `${minutes} MIN`);
  }
  assert.equal(getCashierOrderSlaData({ timestamp: NOW }, NOW).label, 'AGORA');
  assert.equal(getCashierOrderSlaData({ timestamp: NOW + 60_000 }, NOW).minutes, 0);
  assert.equal(getCashierOrderSlaData({ created_at: 'invalid' }, NOW).label, 'AGORA');
  const tableFirst = getCashierOrderSlaData({
    timestamp: NOW - 60_000, mesa: { aberta_em: NOW - 65 * 60_000 },
  }, NOW);
  assert.equal(tableFirst.label, '1h 5m');
  assert.equal(tableFirst.minutes, 65);
  assert.equal(getCashierOrderSlaData({ timestamp: NOW - 3000 * 60_000 }, NOW).label, '2d 2h');
});

test('projections não mutam entrada e relógio supre timestamp ausente de forma determinística', () => {
  const entry = Object.freeze(item('a', 'preparando', 48));
  const order = check([entry]);
  Object.freeze(order.itens);
  Object.freeze(order);
  const input = [order];
  Object.freeze(input);
  const first = slices(input);
  assert.deepEqual(slices(input), first);
  assert.equal(first.tableOrdersInProduction[0].itens[0], entry);
  const missingTime = { ...order, timestamp: undefined } as unknown as Order;
  assert.equal(slices([missingTime]).tableOrdersInProduction[0].timestamp, NOW);
});

test('relógio global não é consultado por projections; fallback capturado continua envelhecendo', () => {
  const originalNow = Date.now;
  Date.now = () => { throw new Error('Projection must use its explicit clock'); };
  try {
    const order = { ...check([item('a', 'preparando', 48)]), timestamp: undefined } as unknown as Order;
    const card = slices([order]).tableOrdersInProduction[0];
    assert.equal(getCashierOrderSlaData(card, NOW + 60_000).label, '1 MIN');
    assert.equal(projectCashierSalonTables([TABLE], [order], [], NOW)[0].isOccupied, true);
  } finally {
    Date.now = originalNow;
  }
});

test('getDigitalOrderActionCapability define capacidade canônica por status e modalidade', () => {
  // 1. O aceite mantém o pedido aguardando início de preparo
  const pendingPickup = getDigitalOrderActionCapability({ id: 'p-1', status: 'pendente', modalidade: 'retirada' });
  assert.equal(pendingPickup.action, 'accept');
  assert.equal(pendingPickup.targetStatus, 'aceito');
  assert.equal(pendingPickup.label, 'Aceitar pedido');
  assert.equal(pendingPickup.isAllowed, true);

  // 2. Em produção: retirada tem ação mark_ready ("Pronto para retirada")
  const producingPickup = getDigitalOrderActionCapability({ id: 'p-2', status: 'producao', modalidade: 'retirada' });
  assert.equal(producingPickup.action, 'mark_ready');
  assert.equal(producingPickup.targetStatus, 'pronto');
  assert.equal(producingPickup.label, 'Pronto para retirada');
  assert.equal(producingPickup.isAllowed, true);

  // 3. Em produção: delivery tem ação mark_ready ("Pronto para sair")
  const producingDelivery = getDigitalOrderActionCapability({ id: 'p-3', status: 'producao', modalidade: 'delivery' });
  assert.equal(producingDelivery.action, 'mark_ready');
  assert.equal(producingDelivery.targetStatus, 'pronto');
  assert.equal(producingDelivery.label, 'Marcar como pronto');
  assert.equal(producingDelivery.isAllowed, true);

  // 4. Pronto: delivery exige motoboy para despachar
  const readyDeliveryNoCourier = getDigitalOrderActionCapability(
    { id: 'p-4', status: 'pronto', modalidade: 'delivery' },
    { selectedCourierId: '' },
  );
  assert.equal(readyDeliveryNoCourier.action, 'dispatch');
  assert.equal(readyDeliveryNoCourier.targetStatus, 'transito');
  assert.equal(readyDeliveryNoCourier.isAllowed, false);
  assert.equal(readyDeliveryNoCourier.disabledReason, 'Selecione um entregador');

  const readyDeliveryWithCourier = getDigitalOrderActionCapability(
    { id: 'p-4', status: 'pronto', modalidade: 'delivery' },
    { selectedCourierId: 'mb-1', couriersLoaded: true },
  );
  assert.equal(readyDeliveryWithCourier.action, 'dispatch');
  assert.equal(readyDeliveryWithCourier.targetStatus, 'transito');
  assert.equal(readyDeliveryWithCourier.isAllowed, true);
  assert.equal(readyDeliveryWithCourier.label, 'Despachar pedido');

  // 5. Pronto: retirada tem ação finalize ("Confirmar retirada" se pago, "Receber pagamento" se a receber)
  const readyPickupPaid = getDigitalOrderActionCapability({ id: 'p-5', status: 'pronto', modalidade: 'retirada', pago: true });
  assert.equal(readyPickupPaid.action, 'finalize');
  assert.equal(readyPickupPaid.label, 'Confirmar retirada');
  assert.equal(readyPickupPaid.isAllowed, true);

  const readyPickupUnpaid = getDigitalOrderActionCapability({ id: 'p-6', status: 'pronto', modalidade: 'retirada', pago: false });
  assert.equal(readyPickupUnpaid.action, 'finalize');
  assert.equal(readyPickupUnpaid.label, 'Receber pagamento');
  assert.equal(readyPickupUnpaid.isAllowed, true);

  // 6. Mutação pendente bloqueia ação e exibe label progressivo
  const mutatingProducing = getDigitalOrderActionCapability(
    { id: 'p-7', status: 'producao', modalidade: 'retirada' },
    { isPendingMutation: true },
  );
  assert.equal(mutatingProducing.action, 'mark_ready');
  assert.equal(mutatingProducing.isAllowed, false);
  assert.equal(mutatingProducing.label, 'Marcando como pronto…');

  const mutatingReady = getDigitalOrderActionCapability(
    { id: 'p-8', status: 'pronto', modalidade: 'retirada', pago: true },
    { isPendingMutation: true },
  );
  assert.equal(mutatingReady.action, 'finalize');
  assert.equal(mutatingReady.isAllowed, false);
  assert.equal(mutatingReady.label, 'Finalizando…');
});


test('delivery pronto avança para fechamento antes do despacho, independente do pagamento', () => {
  assert.equal(projectCashierDeliveryState('pronto', 'delivery').inProduction, false);
  assert.equal(projectCashierDeliveryState('pronto', 'delivery').inFinalization, true);
  assert.equal(projectCashierDeliveryState('transito', 'delivery').inProduction, false);
  assert.equal(projectCashierDeliveryState('transito', 'delivery').inFinalization, true);
  assert.equal(projectCashierDeliveryState('pronto', 'retirada').inFinalization, true);
});

test('delivery aceito pode avançar a pronto em uma ação', () => {
  const accepted = getDigitalOrderActionCapability({ id: 'delivery', status: 'pendente', modalidade: 'delivery' });
  assert.equal(accepted.targetStatus, 'aceito');
  const start = getDigitalOrderActionCapability({ id: 'delivery', status: 'aceito', modalidade: 'delivery' });
  assert.equal(start.action, 'mark_ready');
  assert.equal(start.targetStatus, 'pronto');
  assert.equal(start.label, 'Marcar como pronto');
  assert.equal(projectCashierDeliveryState('aceito', 'delivery').inProduction, true);
});

test('latest card follows launch time across old tables and digital orders, with stable ties', () => {
  const cards = [
    { key: 'salon:old-launch', timestamps: [NOW - 60_000] },
    { key: 'salon:new-launch-same-check', timestamps: [NOW] },
    { key: 'digital:order', timestamps: [new Date(NOW - 1000).toISOString()] },
    { key: 'closing:missing', timestamps: [undefined, 'invalid'] },
  ];
  assert.equal(getLatestCashierCardKey(cards), 'salon:new-launch-same-check');
  assert.equal(getLatestCashierCardKey([...cards].reverse()), 'salon:new-launch-same-check');
  assert.equal(getLatestCashierCardKey([{ key: 'closing:ready', timestamps: [NOW + 1000, NOW - 5000] }, ...cards]), 'closing:ready');
  assert.equal(getLatestCashierCardKey([{ key: 'b', timestamps: [NOW] }, { key: 'a', timestamps: [NOW] }]), 'a');
  assert.equal(getLatestCashierCardKey([{ key: 'missing', timestamps: [null, undefined, ''] }]), null);
});

test('latest card preserves the calendar date and seconds of digital orders', () => {
  assert.equal(getLatestCashierCardKey([
    { key: 'digital:yesterday', timestamps: ['2026-10-08T23:59:00-03:00'] },
    { key: 'digital:today-a', timestamps: ['2026-10-09T10:00:01-03:00'] },
    { key: 'digital:today-z', timestamps: ['2026-10-09T10:00:59-03:00'] },
  ]), 'digital:today-z');
});

test('entrega concluída pelo entregador permanece em fechamento para recebimento', () => {
  const state = projectCashierDeliveryState('finalizado', 'delivery');
  assert.equal(state.inProduction, false);
  assert.equal(state.inFinalization, true);
  assert.equal(state.label, 'Entregue · receber');
  const action = getDigitalOrderActionCapability({id:'delivered-unpaid',status:'finalizado',modalidade:'delivery',pago:false});
  assert.equal(action.action, 'finalize');
  assert.equal(action.label, 'Receber pagamento');
  assert.equal(action.isAllowed, true);
});

test('aceite do iFood agendado não habilita preparo antes do horário', () => {
  const prep = '2026-12-07T22:15:00Z';
  const order = { id: 'scheduled-ifood', status: 'aceito', modalidade: 'retirada', ifoodPreparationStartsAt: prep };
  const due = Date.parse(prep);
  const early = getDigitalOrderActionCapability(order, { nowTimestamp: due - 1 });
  assert.equal(early.action, 'start_preparation');
  assert.equal(early.isAllowed, false);
  assert.equal(getDigitalOrderActionCapability(order, { nowTimestamp: due }).targetStatus, 'producao');
  assert.equal(getDigitalOrderActionCapability(order, { nowTimestamp: due }).isAllowed, true);
  assert.equal(getDigitalOrderActionCapability({ ...order, status: 'pendente' }).targetStatus, 'aceito');
  assert.equal(getDigitalOrderActionCapability({ ...order, ifoodPreparationStartsAt: null }).targetStatus, 'pronto');
});

test('retirada convertida preserva nome e telefone no preparo e fechamento', () => {
  const order = check([item('a', 'preparando', 24), item('b', 'pronto', 12)], {
    identificador: 'Aline QA', clientePhone: '85999990000',
  });
  const { tableOrdersInProduction, tableOrdersReady } = slices([order]);
  for (const lane of [tableOrdersInProduction, tableOrdersReady]) {
    assert.equal(lane[0].clientePhone, '85999990000');
    assert.match(getCashierTableOrderPresentation(lane[0], [TABLE]).supportingLabel, /Aline QA/);
  }
});

test('mesa com clientes diferentes não atribui um telefone ao grupo', () => {
  const { tableOrdersReady } = slices([
    check([item('a', 'pronto', 24)], { identificador: 'Aline QA', clientePhone: '85999990000' }),
    check([item('b', 'pronto', 12)], { id: 'check-25', numeroPedido: 25, identificador: 'Bruno QA' }),
  ]);
  assert.deepEqual(tableOrdersReady[0].customerNames, ['Aline QA', 'Bruno QA']);
  assert.equal(tableOrdersReady[0].clientePhone, null);
});
