import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import type { Order } from '../src/types';
import {
  projectDeliveryOrdersFromSharedSnapshot,
  reconcileDeliveryOrderAfterStatus,
} from '../src/components/caixa/orders/deliveryOrderProjection';
import {
  mergeOperationalSnapshotPreservingOptimisticOrders,
  preserveOptimisticOrderIdentity,
} from '../src/components/app/data/operationalOrderMapping';

const source = (path: string) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');

test('optimistic Caixa delivery keeps the operational information needed by the Kanban', () => {
  const now = Date.now();
  const optimistic: Order = {
    id: `temp-${now}`,
    mesaId: 0,
    garcomId: 'c-01',
    garcomNome: 'Caixa 1',
    timestamp: now,
    created_at: new Date(now).toISOString(),
    tipo: 'Entrega',
    valorPago: 0,
    identificador: 'Cliente Teste',
    clienteId: 'customer-1',
    clientePhone: '88999999999',
    statusComanda: null,
    deliveryStatus: 'producao',
    deliveryAddress: 'Rua Teste, 123',
    deliveryTax: 5,
    origemOperacional: 'caixa',
    mesaOrigemId: null,
    mesaTransferidaDe: null,
    itens: [
      {
        id: 'temp-item-1',
        produtoId: 'p-1',
        nome: 'Hambúrguer',
        preco: 20,
        observacao: 'sem cebola',
        clienteNome: 'Cliente Teste',
        status: 'preparando',
      },
    ],
  };

  const [projected] = projectDeliveryOrdersFromSharedSnapshot([optimistic]);
  assert.ok(projected);
  assert.equal(projected.id, optimistic.id);
  assert.equal(projected.cliente, 'Cliente Teste');
  assert.equal(projected.telefone, '88999999999');
  assert.equal(projected.endereco, 'Rua Teste, 123');
  assert.equal(projected.total, 25);
  assert.equal(projected.origemOperacional, 'caixa');
  assert.equal(projected.modalidade, 'delivery');
  assert.equal(projected.status, 'producao');
});

test('delivery hydration never replaces a known customer with the generic placeholder', () => {
  const base = {
    id: 'order-1',
    telefone: '88999999999',
    itens: '1x Hambúrguer',
    detailItems: [],
    total: 20,
    canal: 'site',
    origemOperacional: 'caixa',
    isQuickSale: false,
    quantidadeItens: 1,
    modalidade: 'retirada',
    pago: false,
    status: 'producao',
    endereco: '',
    criadoEm: '12:00',
  } as const;

  const previous = { ...base, cliente: 'Georlan' } as any;
  const incoming = { ...base, cliente: 'Cliente Sem Nome' } as any;
  assert.equal(reconcileDeliveryOrderAfterStatus(previous, incoming).cliente, 'Georlan');

  const authoritative = { ...base, cliente: 'Nome Atualizado' } as any;
  assert.equal(reconcileDeliveryOrderAfterStatus(previous, authoritative).cliente, 'Nome Atualizado');
});

test('authoritative refresh never drops an in-flight order merely because the table already exists', () => {
  const existing = {
    id: 'c-existing',
    mesaId: 14,
    timestamp: 1,
    tipo: 'Consumo no Local',
    itens: [{ id: 'old-item', nome: 'Item antigo', status: 'preparando', preco: 10 }],
  } as Order;
  const pending = {
    id: 'temp-new-batch',
    mesaId: 14,
    timestamp: 2,
    tipo: 'Consumo no Local',
    itens: [{ id: 'temp-item', nome: 'Novo item', status: 'preparando', preco: 20 }],
  } as Order;

  const merged = mergeOperationalSnapshotPreservingOptimisticOrders([existing], [existing, pending]);

  assert.equal(merged.length, 2);
  assert.ok(merged.some((order) => order.id === 'c-existing'));
  assert.ok(merged.some((order) => order.id === 'temp-new-batch'));
});

test('temp to confirmed reconciliation never regresses a known customer name', () => {
  const optimistic = {
    id: 'temp-identity',
    identificador: 'georlan',
  } as Order;
  const mapped = {
    id: 'confirmed-identity',
    identificador: '',
  } as Order;

  assert.equal(
    preserveOptimisticOrderIdentity(optimistic, mapped).identificador,
    'georlan',
  );
  assert.equal(
    preserveOptimisticOrderIdentity(
      optimistic,
      { ...mapped, identificador: 'Nome Atualizado' },
    ).identificador,
    'Nome Atualizado',
  );
});

test('PDV reconciles or rolls back the temporary order instead of leaving duplicate cards', () => {
  const pdv = source('src/components/caixa/pdv/useCashierPdv.ts');
  const operational = source('src/components/app/data/useOperationalOrders.ts');
  const cashierOrders = source('src/components/caixa/orders/useCashierOrders.ts');

  assert.match(pdv, /koma_optimistic_order_reconcile/);
  assert.match(pdv, /koma_optimistic_order_remove/);
  assert.match(operational, /koma_optimistic_order_reconcile/);
  assert.match(operational, /String\(order\.id\) !== tempId/);
  assert.match(cashierOrders, /initialDigitalSnapshot\?\.active \|\| \[\]/);
  assert.doesNotMatch(cashierOrders, /projectDeliveryOrdersFromSharedSnapshot\(orders\)/);
});

test('temporary salon card stays visible but cannot send item mutations before confirmation', () => {
  const workspace = source('src/components/caixa/orders/CaixaOrdersWorkspace.tsx');

  assert.match(workspace, /startsWith\('temp-'\)/);
  assert.match(workspace, /disabled=\{isPendingConfirmation\}/);
  assert.match(workspace, /Aguardando confirmação…/);
  assert.match(workspace, /if \(isPendingConfirmation\) return;/);
});

test('PDV models fulfillment separately from optional table association', () => {
  const pdv = source('src/components/caixa/pdv/useCashierPdv.ts');
  const view = source('src/components/caixa/pdv/CashierPdvView.tsx');

  assert.match(pdv, /export type PdvOrderType = 'pickup' \\| 'delivery' \\| 'dine_in'/);
  assert.match(pdv, /DEFAULT_PDV_ORDER_TYPES/);
  assert.match(pdv, /useState<PdvOrderType>/);
  assert.match(pdv, /mesa_id: orderType === 'delivery' \? null : mesaId \|\| null/);
  assert.doesNotMatch(pdv, /Selecione a mesa de destino antes de lançar o pedido/);
  assert.match(pdv, /getElementById\('pdv-target-table'\)/);

  assert.match(view, /pdvOrderType === 'dine_in'/);
  assert.match(view, /<CashierPdvTablePicker/);
  assert.match(view, /selectedId=\{pdvTargetMesaId\}/);
  assert.match(view, /const changeServiceType = \(next: PdvOrderType\)/);
  assert.match(view, /if \(next === 'delivery'\) setPdvTargetMesaId\(0\)/);
  assert.match(view, /changeServiceType\(type\.id\)/);
  assert.match(view, /id: 'dine_in', label: 'Consumo local'/);
});

test('customer lookup keeps validation and cancellation while removing artificial wait', () => {
  const pdv = source('src/components/caixa/pdv/useCashierPdv.ts');

  assert.match(pdv, /normalizedPhone\.length < 10 \|\| normalizedPhone\.length > 11/);
  assert.match(pdv, /new AbortController\(\)/);
  assert.match(pdv, /controller\.abort\(\)/);
  assert.match(pdv, /\}, 180\);/);
  assert.doesNotMatch(pdv, /\}, 350\);/);
});

test('order modal associates eligible unlinked orders to a table through the dedicated endpoint', () => {
  const orders = source('src/components/caixa/orders/useCashierOrders.ts');
  const details = source('src/components/caixa/orders/KanbanOrderDetails.tsx');
  const presentation = source('src/components/caixa/orders/digitalOrderPresentation.ts');
  const owner = source('src/components/CaixaPanel.tsx');

  assert.match(orders, /\/comandas\/\$\{encodeURIComponent\(primaryComandaId\)\}\/associar-mesa\/\$\{targetMesaId\}/);
  assert.match(orders, /Pedidos de delivery não podem ser associados a uma mesa/);
  const picker = source('src/components/caixa/orders/CashierTableDestinations.tsx');
  assert.match(picker, /Vincular mesa/);
  assert.match(details, /selectedCanAssociateTable/);
  assert.match(details, /'retirada', 'pickup', 'dine_in', 'consumo_local', 'consumo no local'/);
  assert.match(picker, /actions\.associateTable\(\)/);
  assert.match(picker, /role="radiogroup"/);
  assert.match(presentation, /EM ATENDIMENTO/);
  assert.match(picker, /Esta mesa já possui consumo/);
  assert.match(picker, /data-occupied/);
  assert.match(owner, /associateTable: handleAssociateSelectedKanbanTable/);
  assert.match(owner, /pdvTableOptions\.map/);
});


test('PDV keeps payment optional at launch and persists it when informed', () => {
  const pdv = source('src/components/caixa/pdv/useCashierPdv.ts');
  const view = source('src/components/caixa/pdv/CashierPdvView.tsx');

  assert.match(pdv, /pdvPaymentMethod/);
  assert.doesNotMatch(pdv, /Escolha a forma de pagamento da entrega ou retirada/);
  assert.match(pdv, /delivery_forma_pagamento:/);
  assert.match(view, /Pagamento/);
  assert.match(view, /opcional agora/);
  assert.match(view, /PAYMENT_LABELS/);
  assert.match(view, /disabled=\{offline \|\| pdvRecovery === 'edited' \|\| pdvCart\.length === 0 \|\| isLoading \|\| cartHasUnavailableItems\}/);
});
