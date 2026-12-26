import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import { isPendingDeliveryComanda, projectApiComandaToDeliveryView, projectDeliveryOrdersFromSharedSnapshot } from '../src/components/caixa/orders/deliveryOrderProjection';
import { getDigitalOrderPaymentSummary } from '../src/components/caixa/orders/digitalOrderPresentation';
import { CourierPayment } from '../src/components/courier/CourierPayment';

const rawOrder = (delivery_status: string, id: string) => ({
  id, tipo: 'Delivery', delivery_status, fechada: false,
  identificador: `Pedido ${id}`, criado_em: '2026-11-14T12:00:00Z',
  itens: [{ id: `${id}-item`, status: 'pronto', preco_unit: 15, produto: { nome: 'Prato' } }],
  lancamentos: [{ id: `${id}-launch`, origem: 'cardapio' }],
});

test('fila de aceite é subconjunto exato do snapshot ativo do backend', () => {
  const snapshot = ['pendente', 'analise', 'recebido', 'pending', 'aceito', 'producao', 'pronto', 'transito']
    .map((status, index) => rawOrder(status, `order-${index}`));
  const pending = snapshot.filter(isPendingDeliveryComanda);
  assert.deepEqual(pending.map((order) => order.delivery_status), ['pendente', 'analise', 'recebido', 'pending']);
  const projected = pending.map(projectApiComandaToDeliveryView).filter(Boolean);
  // Every known pending alias admitted by the backend must remain visible.
  assert.deepEqual(projected.map((order) => order?.id), pending.map((order) => order.id));
  assert.deepEqual(projected.map((order) => order?.status), ['pendente', 'analise', 'pendente', 'pendente']);
  assert.equal(isPendingDeliveryComanda(null), false);
});

test('Caixa lê uma projeção autoritativa para pedidos ativos e pendentes', () => {
  const file = readFileSync(new URL('../src/components/caixa/orders/useCashierOrders.ts', import.meta.url), 'utf8');
  const read = file.slice(file.indexOf('const readDeliveryOrders = async'), file.indexOf('const deliveryReadRef'));
  assert.match(read, /\/comandas\/delivery\/ativos/);
  assert.doesNotMatch(read, /\/comandas\/delivery\/pendentes/);
  assert.match(read, /data\.filter\(isPendingDeliveryComanda\)/);
  assert.match(read, /pendingDeliveryMutationRef\.current/);
});

test('aliases de ciclo conhecidos pelo domínio preservam estado nas duas projeções sem ressuscitar terminais', () => {
  const cases = [
    ['accepted', 'aceito'], ['preparando', 'producao'], ['em_preparo', 'producao'], ['preparing', 'producao'],
    ['ready', 'pronto'], ['saiu_entrega', 'transito'], ['dispatched', 'transito'],
    ['recebido', 'pendente'], ['pending', 'pendente'],
    ['concluido', 'finalizado'], ['concluído', 'finalizado'], ['entregue', 'finalizado'], ['completed', 'finalizado'],
  ] as const;
  for (const [raw, normalized] of cases) {
    const dedicated = projectApiComandaToDeliveryView(rawOrder(raw, 'synthetic'));
    assert.equal(dedicated?.status, normalized, raw);
    const [shared] = projectDeliveryOrdersFromSharedSnapshot([{
      id: 'synthetic', tipo: 'Entrega', deliveryStatus: raw, origemOperacional: 'cardapio',
      itens: [{ id: 'item', nome: 'Prato', preco: 15, status: 'pronto', pago: false }],
    } as any]);
    assert.equal(shared?.status, normalized, raw);
  }
  for (const raw of ['cancelado', 'cancelled', 'recusado', 'rejected', 'unexpected', '__proto__', 'constructor', '']) {
    assert.equal(projectApiComandaToDeliveryView(rawOrder(raw, 'terminal')), null, raw);
  }
});

test('pagamento parcial R$20/R$40 com online_payment_status approved nunca aparece quitado no Caixa nem no Entregador', () => {
  const partialApi = {
    id: 'partial-online-40',
    tipo: 'Delivery',
    delivery_status: 'transito',
    fechada: false,
    identificador: 'Cliente Parcial',
    criado_em: '2026-11-14T12:00:00Z',
    valor_pago: 20,
    online_payment_status: 'approved',
    delivery_forma_pagamento: 'pix',
    itens: [{ id: 'it-1', status: 'pronto', preco_unit: 40, produto: { nome: 'Combo' } }],
    lancamentos: [{ id: 'l-1', origem: 'cardapio' }],
  };

  const projectedPartial = projectApiComandaToDeliveryView(partialApi);
  assert.ok(projectedPartial);
  assert.equal(projectedPartial.pago, false);
  assert.equal(projectedPartial.amountPaid, 20);
  assert.equal(projectedPartial.amountDue, 20);
  const partialSummary = getDigitalOrderPaymentSummary(projectedPartial);
  assert.match(partialSummary, /A cobrar R\$\s*20,00/);
  assert.doesNotMatch(partialSummary, /^Pago/);

  // Mesmo finalizado em delivery aberto, saldo parcial pendente não pode sumir da projeção
  const finalizedPartial = projectApiComandaToDeliveryView({ ...partialApi, delivery_status: 'finalizado' });
  assert.ok(finalizedPartial);
  assert.equal(finalizedPartial.pago, false);
  assert.equal(finalizedPartial.amountDue, 20);

  // Projeção compartilhada (shared snapshot) deve concordar 100%
  const [sharedPartial] = projectDeliveryOrdersFromSharedSnapshot([{
    id: 'partial-online-40',
    tipo: 'Delivery',
    deliveryStatus: 'transito',
    origemOperacional: 'cardapio',
    valorPago: 20,
    onlinePaymentStatus: 'approved',
    paymentMethod: 'pix',
    itens: [{ id: 'it-1', nome: 'Combo', preco: 40, status: 'pronto', pago: false }],
  } as any]);
  assert.equal(sharedPartial?.pago, false);
  assert.equal(sharedPartial?.amountPaid, 20);
  assert.equal(sharedPartial?.amountDue, 20);

  // Integral R$40/R$40 e tolerância de 1 centavo (R$39,99/R$40) são quitados
  const projectedFull = projectApiComandaToDeliveryView({ ...partialApi, valor_pago: 40 });
  assert.equal(projectedFull?.pago, true);
  assert.equal(projectedFull?.amountDue, 0);

  const projectedTolerance = projectApiComandaToDeliveryView({ ...partialApi, valor_pago: 39.99 });
  assert.equal(projectedTolerance?.pago, true);
  assert.equal(projectedTolerance?.amountDue, 0);

  // Entregador (CourierPayment): parcial exibe cobrança de R$ 20,00 e nunca "Já pago"/"Não cobrar"
  const courierPartialHtml = renderToStaticMarkup(createElement(CourierPayment, {
    payment: {
      status: 'collect',
      method: 'pix',
      amount_due: 20,
      amount_paid: 20,
      is_partial: true,
      change_for: null,
      change_amount: null,
      change_needs_check: false,
    },
    legacyDue: 20,
    orderTotal: 40,
    isPaidLegacy: false,
  }));
  assert.match(courierPartialHtml, /Receber na entrega/);
  assert.match(courierPartialHtml, /20,00/);
  assert.match(courierPartialHtml, /Pagamento parcial/);
  assert.doesNotMatch(courierPartialHtml, /Já pago|Não cobrar/);

  // Entregador (CourierPayment): integral R$40/R$40 exibe "Já pago" e "Não cobrar"
  const courierPaidHtml = renderToStaticMarkup(createElement(CourierPayment, {
    payment: {
      status: 'paid',
      method: 'pix',
      amount_due: 0,
      amount_paid: 40,
      is_partial: false,
      change_for: null,
      change_amount: null,
      change_needs_check: false,
    },
    legacyDue: 0,
    orderTotal: 40,
    isPaidLegacy: true,
  }));
  assert.match(courierPaidHtml, /Já pago/);
  assert.match(courierPaidHtml, /Não cobrar/);
});
