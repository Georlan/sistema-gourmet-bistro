import test from 'node:test';
import assert from 'node:assert/strict';

import type { Order, OrderItem, Table } from '../src/types';
import { isKdsKitchenOrderEligible } from '../src/components/caixa/kitchen/kdsProjection';
import { isActiveOperationalOrder } from '../src/domain/operationalState';
import { projectCashierTableSlices } from '../src/domain/cashierOrderProjection';

const TABLE_5: Table = { id: 5, nome: 'Mesa 05', capacidade: 4 };
const NOW = Date.parse('2026-12-26T15:00:00.000Z');

const item = (id: string, status: OrderItem['status'], preco: number): OrderItem => ({
  id,
  produtoId: `p-${id}`,
  nome: `Produto ${id}`,
  preco,
  status,
  observacao: '',
  clienteNome: '',
  lancamentoId: `launch-${id}`,
});

test('KDS exclui pedidos cancelados e recusados da fila ativa', () => {
  for (const status of ['cancelado', 'cancelada', 'cancelled', 'recusado', 'rejected']) {
    assert.equal(
      isKdsKitchenOrderEligible(status),
      false,
      `KDS não pode exibir pedido com deliveryStatus=${status}`,
    );
  }
});

test('isActiveOperationalOrder exclui pedidos recusados e cancelados (pt/en)', () => {
  for (const status of ['recusado', 'recusada', 'rejected', 'cancelled']) {
    assert.equal(
      isActiveOperationalOrder({ status }),
      false,
      `Pedido com status=${status} não pode ser considerado ativo`,
    );
  }
});

test('projectTableClosing não soma itens em preparo de pedido digital na mesma mesaId', () => {
  const salonCheck: Order = {
    id: 'cmd-mesa-5',
    numeroPedido: 50,
    mesaId: 5,
    tipo: 'Consumo no Local',
    origemOperacional: 'garcom',
    garcomId: 'g1',
    garcomNome: 'Garçom',
    timestamp: NOW - 10 * 60_000,
    itens: [item('ready-1', 'pronto', 48)],
  };

  const digitalOrderSharingTable: Order = {
    id: 'cmd-digital-5',
    numeroPedido: 51,
    mesaId: 5,
    tipo: 'Retirada',
    origemOperacional: 'cardapio',
    deliveryStatus: 'producao',
    garcomId: 'g1',
    garcomNome: 'Online',
    timestamp: NOW - 5 * 60_000,
    itens: [item('dig-1', 'preparando', 30), item('dig-2', 'preparando', 20)],
  };

  const slices = projectCashierTableSlices([salonCheck, digitalOrderSharingTable], [TABLE_5], NOW);
  assert.equal(slices.tableOrdersReady.length, 1);
  assert.equal(slices.tableOrdersReady[0].itensEmPreparoCount, 0);
  assert.equal(slices.tableOrdersReady[0].temItensEmPreparo, false);
});
