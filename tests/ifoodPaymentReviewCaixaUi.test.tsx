import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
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
    delivery_cliente: 'Cliente iFood',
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
        preco_unitario: 30,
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
        paymentMethod: 'meal_voucher',
        paymentNeedsReview: true,
        paymentReviewReason: 'inactive_internal_method',
      },
      transfer: baseTransfer,
      actions: baseActions,
    }),
  );
  assert.match(htmlWithReview, /Recebimento para revisar/);
  assert.match(htmlWithReview, /Motivo: inactive_internal_method/);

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
  assert.doesNotMatch(htmlClean, /Recebimento para revisar/);
});
