import React, { Profiler } from 'react';
import { createRoot } from 'react-dom/client';
import { flushSync } from 'react-dom';
import { CaixaOrdersWorkspace, type CaixaOrdersWorkspaceProps } from '../../src/components/caixa/orders/CaixaOrdersWorkspace';
import type { DeliveryOrderView } from '../../src/components/caixa/orders/cashierWorkspaceTypes';

const noop = () => {};
const now = Date.UTC(2026, 11, 23, 12);
const row = (i: number): DeliveryOrderView => ({
  id: `bench-${i}`, numeroPedido: 1000 + i, cliente: `Cliente sintético ${i}`,
  telefone: '85900000000', itens: '1x Quentinha G', detailItems: [
    { nome: 'Quentinha G', observacao: 'Sem cebola, acompanhamentos separados' },
  ],
  total: 29.9, canal: 'site', origemOperacional: 'cardapio', isQuickSale: false,
  quantidadeItens: 1, modalidade: i % 5 === 0 ? 'retirada' : 'delivery',
  pago: false, status: 'producao',
  endereco: 'Rua Teste, 42, Centro, Limoeiro do Norte - CE, CEP 62930-000, Ref.: Portão azul',
  criadoEm: new Date(now - i * 60000).toISOString(), created_at: new Date(now - i * 60000).toISOString(),
});
const props = (rows: DeliveryOrderView[]): CaixaOrdersWorkspaceProps => ({
  columns: { tableProduction: [], digitalProduction: rows, tableClosing: [], digitalFinalization: [] },
  pendingCashPayments: [],
  search: { query: '', onChange: noop },
  acceptance: { orders: [], pendingOrderIds: new Set(), automatic: false, drawerOpen: false, onAutomaticChange: noop, onDrawerChange: noop },
  navigation: { stage: 'delivery', expandedCardIds: {}, onStageChange: noop, onToggleCard: noop },
  couriers: { options: [], loadState: 'loaded', selectedByOrderId: {}, onChange: noop, onRequestReassignment: noop },
  actions: { confirmCashPayment: noop, rejectCashPayment: noop, acceptDigitalOrder: noop, rejectDigitalOrder: noop,
    inspectTableOrder: noop, inspectDigitalOrder: noop, printConference: noop, markTableItemsReady: noop,
    advanceDigitalOrder: noop, dispatchDelivery: noop, openTablePayment: noop, finalizeDigitalOrder: noop },
  isLoading: false, now,
});
const host = document.getElementById('root')!;
(window as any).runKanbanBenchmark = (size: number, rounds = 7) => {
  const results = [];
  for (let i = 0; i <= rounds; i++) {
    const root = createRoot(host);
    let renderMs = 0;
    const onRender = (_id: string, _phase: string, duration: number) => { renderMs += duration; };
    const rows = Array.from({ length: size }, (_, j) => row(j));
    const paint = (data: DeliveryOrderView[]) => {
      renderMs = 0;
      const before = performance.now();
      flushSync(() => root.render(<Profiler id="kanban" onRender={onRender}><CaixaOrdersWorkspace {...props(data)} /></Profiler>));
      return { renderMs, commitMs: performance.now() - before, count: host.querySelectorAll('.orders-card--digital').length };
    };
    const mount = paint(rows);
    const arrival = paint([row(size), ...rows]);
    root.unmount();
    if (i > 0) results.push({ mount, arrival });
  }
  return results;
};
