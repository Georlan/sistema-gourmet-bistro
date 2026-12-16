import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { KanbanOrderDetails, type KanbanOrderDetailsProps } from '../src/components/caixa/orders/KanbanOrderDetails';

const noop = () => {};
const props: KanbanOrderDetailsProps = {
  order: { id: 'qa', mesaId: 0, modalidade: 'retirada', deliveryStatus: 'producao',
    itens: [{ nome: 'Suco', preco: 10, status: 'preparando' }], total: 10 },
  actions: { close: noop, advanceDigitalOrder: noop, reprintProduction: noop, printFullTable: noop,
    printTableValues: noop, transferTable: noop, associateTable: noop, convertDeliveryToPickup: noop,
    cancelConsumption: noop, cancelOrder: noop },
  transfer: { targetId: '', onTargetChange: noop, isTransferring: false, tables: [] },
};
const render = (overrides: Partial<KanbanOrderDetailsProps>) =>
  renderToStaticMarkup(createElement(KanbanOrderDetails, { ...props, ...overrides }));

test('detail uses the queue capability and explains scheduled preparation without creating a second action', () => {
  const markup = render({ nextAction: { label: 'Iniciar preparo', disabled: true,
    disabledReason: 'Aguarde o horário de preparo', run: noop } });
  assert.match(markup, /Aguarde o horário de preparo/);
  assert.match(markup, /disabled="" aria-describedby="kd-action-reason"/);
  assert.match(markup, /Iniciar preparo/);
  assert.doesNotMatch(markup, /Pronto para retirada|Itens \(1\)/);
  assert.match(markup, /Total do pedido/);
});

test('partner dispatch replaces local dispatch and courier selection', () => {
  const markup = render({ order: { ...props.order, modalidade: 'delivery', deliveryStatus: 'pronto',
    courierAssignment: { value: null, options: [], loading: true, onChange: noop } },
    nextAction: { label: 'Entregar ao parceiro', requiresCourier: false, run: noop } });
  assert.match(markup, /Entregar ao parceiro/);
  assert.doesNotMatch(markup, /Despachar pedido|Entregador do pedido/);
});

test('table receipt stays independent of preparation and is not duplicated when finalizing', () => {
  const table = { order: { ...props.order, mesaId: 21 },
    salonActions: { addConsumption: noop, receive: noop, canReceive: true } };
  assert.match(render({ ...table, nextAction: { label: 'Pronto para servir', action: 'mark_ready', run: noop } }), />Receber</);
  const markup = render({ ...table, nextAction: { label: 'Receber e finalizar', action: 'finalize', run: noop } });
  assert.match(markup, /Receber e finalizar/);
  assert.doesNotMatch(markup, />Receber</);
});

test('an unavailable live action cannot reopen dispatch from the dialog snapshot', () => {
  const markup = render({ order: { ...props.order, modalidade: 'delivery', deliveryStatus: 'pronto',
    courierAssignment: { value: 7, options: [{ id: 7, nome: 'QA' }], onChange: noop } }, nextAction: null });
  assert.doesNotMatch(markup, /Despachar pedido|Entregador do pedido/);
});
