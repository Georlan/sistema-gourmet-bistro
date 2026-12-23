import assert from 'node:assert/strict';
import test from 'node:test';
import { getCardDestination, getCardUrgency, getOrderLaneWeight } from '../src/components/caixa/orders/cashierCardPresentation';

test('operational destination uses persisted neighborhood and labeled reference, never city or CEP', () => {
  const address = 'Rua Teste, 42, Casa 2, Centro, Limoeiro do Norte - CE, CEP 62930-000, Ref.: Portão azul';
  assert.equal(getCardDestination({ endereco: address, deliveryNeighborhood: 'Centro' }), 'Centro · Portão azul');
  assert.equal(getCardDestination({ endereco: 'Rua Teste, 42, Limoeiro do Norte - CE, CEP 62930-000' }), 'Rua Teste, 42');
  assert.equal(getCardDestination({ endereco: 'Local não estruturado, Limoeiro do Norte, CEP 62930-000' }), 'Ver endereço no detalhe');
  assert.equal(getCardDestination({ endereco: 'Rua Teste, 42, Ref.: Portão azul' }), 'Portão azul');
  assert.equal(getCardDestination({ endereco: 'Rua Teste, 42', deliveryNeighborhood: 'Centro' }), 'Centro');
});

test('age uses existing 15/25 minute bands, differentiates old orders and respects future preparation', () => {
  const now = Date.UTC(2026, 11, 23, 12);
  for (const [minutes, expected] of [[0, 'new'], [14, 'new'], [15, 'attention'], [25, 'attention'], [26, 'late'], [119, 'late'], [120, 'old']] as const) {
    assert.equal(getCardUrgency(minutes, now).kind, expected);
  }
  assert.equal(getCardUrgency(300, now, new Date(now + 60000).toISOString()).kind, 'scheduled');
  assert.equal(getCardUrgency(300, now, new Date(now + 3600000).toISOString(), new Date(now - 60000).toISOString()).kind, 'old');
});

test('lanes use bounded density bands without hiding empty or sparse queues', () => {
  assert.ok(getOrderLaneWeight(0) < getOrderLaneWeight(1));
  assert.ok(getOrderLaneWeight(1) < getOrderLaneWeight(4));
  assert.ok(getOrderLaneWeight(4) < getOrderLaneWeight(5));
  assert.equal(getOrderLaneWeight(5), getOrderLaneWeight(200));
});
