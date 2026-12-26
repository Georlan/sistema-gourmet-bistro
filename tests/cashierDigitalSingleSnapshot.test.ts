import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { isPendingDeliveryComanda, projectApiComandaToDeliveryView, projectDeliveryOrdersFromSharedSnapshot } from '../src/components/caixa/orders/deliveryOrderProjection';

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
