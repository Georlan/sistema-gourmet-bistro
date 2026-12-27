import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import { getDigitalOrderPaymentSummary } from '../src/components/caixa/orders/digitalOrderPresentation';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  projectApiComandaToDeliveryView,
  reconcileDeliveryOrderAfterStatus,
} from '../src/components/caixa/orders/deliveryOrderProjection';

register('./helpers/staticAssetsLoader.mjs', import.meta.url);
const { KanbanOrderDetails } = await import('../src/components/caixa/orders/KanbanOrderDetails');

test('projectApiComandaToDeliveryView maps paymentNeedsReview and paymentReviewReason and preserves on reconcile', () => {
  const view = projectApiComandaToDeliveryView({
    id: 'c-ifood-1',
    numero_pedido: 42,
    tipo: 'Delivery',
    identificador: 'Cliente iFood',
    delivery_telefone: '11999990000',
    delivery_endereco: 'Rua Teste, 10',
    delivery_status: 'pendente',
    delivery_forma_pagamento: 'meal_voucher',
    delivery_taxa: 5,
    online_payment_status: 'approved',
    payment_needs_review: true,
    payment_review_reason: 'inactive_internal_method',
    source: { channel: 'ifood' },
    itens: [
      {
        id: 'it-1',
        produto_id: 'p-1',
        produto: { nome: 'Burger' },
        quantidade: 1,
        preco_unit: 30,
        status: 'pendente',
      },
    ],
  });

  assert.ok(view);
  assert.equal(view.paymentNeedsReview, true);
  assert.equal(view.paymentReviewReason, 'inactive_internal_method');

  const compactIncoming = {
    ...view,
    quantidadeItens: 0,
    itens: '',
    detailItems: [],
    paymentNeedsReview: undefined,
    paymentReviewReason: undefined,
  };
  const reconciled = reconcileDeliveryOrderAfterStatus(view, compactIncoming);
  assert.equal(reconciled.paymentNeedsReview, true);
  assert.equal(reconciled.paymentReviewReason, 'inactive_internal_method');
});

const baseTransfer = {
  targetId: '',
  onTargetChange: () => {},
  isTransferring: false,
  tables: [],
};

const baseActions = {
  close: () => {},
  advanceDigitalOrder: () => {},
  reprintProduction: () => {},
  printFullTable: () => {},
  printTableValues: () => {},
  transferTable: () => {},
  associateTable: () => {},
  convertDeliveryToPickup: () => {},
  cancelConsumption: () => {},
  cancelOrder: () => {},
};

test('KanbanOrderDetails renders Recebimento para revisar badge only when paymentNeedsReview is true', () => {
  const htmlWithReview = renderToStaticMarkup(
    createElement(KanbanOrderDetails, {
      order: {
        id: 'c-ifood-1',
        mesaId: 0,
        modalidade: 'delivery',
        deliveryStatus: 'pendente',
        total: 35,
        itens: [{ nome: 'Burger', preco: 30 }],
        onlinePaymentStatus: 'approved',
        partner: 'ifood',
        amountPaid: 35,
        amountDue: 0,
        paymentMethod: 'meal_voucher',
        paymentNeedsReview: true,
        paymentReviewReason: 'inactive_internal_method',
      },
      transfer: baseTransfer,
      actions: baseActions,
    }),
  );
  assert.match(htmlWithReview, /Recebimento para revisar/);
  assert.match(htmlWithReview, /Forma interna desativada/);
  assert.doesNotMatch(htmlWithReview, /inactive_internal_method/);
  assert.match(htmlWithReview, /Pago online no iFood/);
  assert.match(htmlWithReview, /Não cobrar/);

  const htmlClean = renderToStaticMarkup(
    createElement(KanbanOrderDetails, {
      order: {
        id: 'c-ifood-2',
        mesaId: 0,
        modalidade: 'delivery',
        deliveryStatus: 'pendente',
        total: 35,
        itens: [{ nome: 'Burger', preco: 30 }],
        onlinePaymentStatus: 'approved',
        paymentMethod: 'credit',
        paymentNeedsReview: false,
      },
      transfer: baseTransfer,
      actions: baseActions,
    }),
  );
  assert.doesNotMatch(htmlClean, /Recebimento para revisar|Não cobrar|Pago online no iFood/);
});

test('iFood pré-pago exige origem canônica, aprovação e saldo quitado para sinalizar não cobrança', () => {
  const order = {
    partner: 'ifood', pago: true, amountPaid: 49, amountDue: 0, total: 49,
    paymentMethod: 'pix', onlinePaymentStatus: 'approved',
  } as const;
  for (const paymentMethod of ['pix', 'credit', 'unknown']) {
    assert.equal(getDigitalOrderPaymentSummary({ ...order, paymentMethod }), 'PAGO ONLINE / NÃO COBRAR');
  }
  for (const changed of [
    { onlinePaymentStatus: 'pending' },
    { pago: false }, { amountDue: undefined }, { amountPaid: undefined }, { total: 0 },
    { pago: false, amountPaid: 20, amountDue: 29 }, { amountPaid: 20 },
  ]) {
    assert.equal(getDigitalOrderPaymentSummary({ ...order, ...changed }), 'Conferir saldo');
  }
  for (const changed of [{ partner: undefined }, { onlinePaymentStatus: null }]) {
    assert.doesNotMatch(getDigitalOrderPaymentSummary({ ...order, ...changed }), /PAGO ONLINE|NÃO COBRAR/);
  }
  for (const changed of [
    { amountPaid: undefined }, { amountDue: undefined }, { amountDue: 0.01 },
    { amountPaid: 20, amountDue: 29 }, { onlinePaymentStatus: 'pending_released' },
  ]) {
    const detail = renderToStaticMarkup(createElement(KanbanOrderDetails, {
      order: { ...order, id: 'qa-check', mesaId: 0, modalidade: 'delivery', itens: [], ...changed },
      transfer: baseTransfer, actions: baseActions,
    }));
    assert.match(detail, /Conferir pagamento/);
    assert.doesNotMatch(detail, /Não cobrar|Pago online no iFood|Cobrar na entrega/);
  }
});

test('iFood em dinheiro informa o saldo e o troco em português no cartão e no detalhe', () => {
  const view = projectApiComandaToDeliveryView({
    id: 'qa-cash', tipo: 'Delivery', source: { channel: 'ifood' }, delivery_status: 'aceito',
    delivery_forma_pagamento: 'cash', delivery_troco_para: 100, delivery_taxa: 7,
    itens: [{ id: 'item', produto: { nome: 'Lanche' }, preco_unit: 42, status: 'preparando' }],
  });
  assert.ok(view);
  assert.equal(view.pago, false);
  const summary = getDigitalOrderPaymentSummary(view);
  assert.match(summary, /A cobrar R\$\s*49,00.*Dinheiro.*Troco para R\$\s*100,00.*Levar R\$\s*51,00/);
  assert.doesNotMatch(summary, /PAGO ONLINE|NÃO COBRAR/);
  const detail = renderToStaticMarkup(createElement(KanbanOrderDetails, {
    order: { ...view, mesaId: 0, itens: view.detailItems! }, transfer: baseTransfer, actions: baseActions,
  }));
  assert.match(detail, /Cobrar na entrega.*49,00.*Dinheiro.*Troco para R\$\s*100,00/);
  assert.doesNotMatch(detail, /Não cobrar|Pago online/);
});

test('saldo não confirmado do iFood nunca aparece como pago, mesmo com zero projetado', () => {
  const pending = { partner: 'ifood' as const, amountDue: 0, pago: false, total: 49, paymentMethod: 'cash' };
  assert.equal(getDigitalOrderPaymentSummary(pending), 'Conferir saldo');
  assert.equal(getDigitalOrderPaymentSummary({ ...pending, amountDue: -5 }), 'Conferir saldo');
  assert.equal(getDigitalOrderPaymentSummary({ ...pending, amountDue: 49, paymentMethod: 'pix' }).includes('A cobrar'), true);
});
