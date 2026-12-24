import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CashierHojeAgora } from '../src/components/caixa/hoje/CashierHojeAgora';

const common = {
  shiftState: 'open' as const,
  shiftDurationMinutes: 75,
  forgottenShift: false,
  queueState: 'loaded' as const,
  pendingOrders: [
    { origemOperacional: 'cardapio' as const, canal: 'site' as const },
    { origemOperacional: 'caixa' as const, canal: 'site' as const },
    { origemOperacional: 'desconhecida' as const, canal: 'ifood' as const },
  ],
  onNavigate: () => {},
  onRetry: () => {},
};
const render = (props: Partial<React.ComponentProps<typeof CashierHojeAgora>> = {}) =>
  renderToStaticMarkup(React.createElement(CashierHojeAgora, { ...common, ...props }));

test('Agora usa a fila de aceite existente por origem e mostra a duração do turno', () => {
  const html = render();
  assert.match(html, /Caixa aberto/);
  assert.match(html, /1h 15min/);
  assert.match(html, /Cardápio online/);
  assert.match(html, /Balcão e caixa/);
  assert.match(html, /iFood/);
  assert.match(html, /Ver pedidos/);
  assert.doesNotMatch(html, /Mapa de construção|Em construção|Treinamento/);
});

test('Agora não apresenta zeros enquanto o estado inicial carrega ou falha', () => {
  for (const state of ['loading', 'error'] as const) {
    const html = render({ queueState: state });
    assert.doesNotMatch(html, /Nenhum pedido aguardando|Cardápio online|Caixa aberto/);
    if (state === 'error') assert.match(html, /Tentar novamente/);
    else assert.match(html, /Carregando/);
  }
});

test('sem pedido aguardando apresenta vazio real e alerta de turno apenas quando confirmado', () => {
  assert.match(render({ pendingOrders: [] }), /Nenhum pedido aguardando aceite/);
  assert.doesNotMatch(render({ pendingOrders: [] }), /Revisar turno/);
  assert.match(render({ pendingOrders: [], forgottenShift: true }), /Revisar turno/);
});
