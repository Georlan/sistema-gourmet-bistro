import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CashierHojeAgora } from '../src/components/caixa/hoje/CashierHojeAgora';
import { CashierHojeChart, computeCleanAxisMax } from '../src/components/caixa/hoje/CashierHojeChart';

const common = {
  onlineMenu: true,
  store: {
    status: 'aberta' as const,
    label: 'Aberta',
    detail: '',
    tone: 'success' as const,
    tokens: { background: '', border: '', text: '', dot: '' },
    acceptingOrders: true,
    pauseReason: null,
    pauseUntil: null,
    opening: null,
  },
  shiftState: 'open' as const,
  shiftDurationMinutes: 75,
  forgottenShift: false,
  pendingAcceptanceCount: 0,
  onNavigate: () => {},
  onRetry: () => {},
};

const renderAgora = (props: Partial<React.ComponentProps<typeof CashierHojeAgora>> = {}) =>
  renderToStaticMarkup(React.createElement(CashierHojeAgora, { ...common, ...props }));

test('Hoje Agora exibe Loja e Caixa sem Fila nem Conversas', () => {
  const html = renderAgora();
  assert.match(html, /Loja/);
  assert.match(html, /Aberta/);
  assert.match(html, /Caixa/);
  assert.match(html, /Aberto/);
  assert.match(html, /1h 15min/);
  assert.doesNotMatch(html, /Fila de aceite|aguardando resposta|mensagens não lidas/i);
  assert.doesNotMatch(html, /Aprendendo seu ritmo/i);
});

test('Exceção é 0 ou 1 item e nunca duplica destino com o botão primário', () => {
  // Tudo em dia: zero exceção
  const okHtml = renderAgora();
  assert.doesNotMatch(okHtml, /koma-hoje__exception/);
  assert.equal((okHtml.match(/class="koma-hoje__primary"/g) ?? []).length, 1);

  // Turno esquecido (78 dias 2h): botão primário vira Revisar turno, sem exceção duplicada
  const forgottenHtml = renderAgora({
    forgottenShift: true,
    shiftDurationMinutes: 78 * 1440 + 120,
  });
  assert.match(forgottenHtml, /Revisar turno/);
  assert.match(forgottenHtml, /78 dias 2h/);
  assert.doesNotMatch(forgottenHtml, /koma-hoje__exception/);
  assert.equal((forgottenHtml.match(/class="koma-hoje__primary"/g) ?? []).length, 1);

  // Caixa fechado: pill vinho, primária Abrir caixa, sem exceção duplicando caixa
  const closedHtml = renderAgora({ shiftState: 'closed' });
  assert.match(closedHtml, /koma-hoje__pill--wine/);
  assert.match(closedHtml, /Fechado/);
  assert.match(closedHtml, /Abrir caixa/);
  assert.equal((closedHtml.match(/class="koma-hoje__primary"/g) ?? []).length, 1);

  // Loja pausada: pill âmbar + motivo + duração, primária Reabrir loja, sem botão Pausar loja
  const pausedHtml = renderAgora({
    store: {
      ...common.store,
      status: 'pausada',
      label: 'Pausada',
      tone: 'warning',
      acceptingOrders: false,
      pauseReason: 'Cozinha lotada',
      pauseStartedAt: '2026-12-25T12:00:00Z',
    },
    nowTimestamp: Date.parse('2026-12-25T12:25:00Z'),
  });
  assert.match(pausedHtml, /koma-hoje__pill--warning/);
  assert.match(pausedHtml, /Pausada/);
  assert.match(pausedHtml, /Cozinha lotada/);
  assert.match(pausedHtml, /25 min/);
  assert.match(pausedHtml, /Reabrir loja/);
  assert.doesNotMatch(pausedHtml, /Pausar loja/);
  assert.equal((pausedHtml.match(/class="koma-hoje__primary"/g) ?? []).length, 1);
});

test('Eixo Y arredonda para inteiros limpos sem decimais inúteis', () => {
  assert.equal(computeCleanAxisMax(436.1, 'recebido'), 500);
  assert.equal(computeCleanAxisMax(218.1, 'recebido'), 300);
  assert.equal(computeCleanAxisMax(0, 'recebido'), 100);
  assert.equal(computeCleanAxisMax(7, 'pedidos'), 8);
  assert.equal(computeCleanAxisMax(14, 'pedidos'), 16);
  assert.equal(computeCleanAxisMax(18, 'pedidos'), 20);
  assert.equal(computeCleanAxisMax(0, 'pedidos'), 2);
});

test('Gráfico compacto desenha zero real, destaca hoje e usa eixo limpo sem interação', () => {
  const html = renderToStaticMarkup(
    React.createElement(CashierHojeChart, {
      cutoff: '2026-12-25T15:28:00-03:00',
      month: {
        recebido: 538.3,
        pedidos: 18,
        ticket_medio: 29.91,
        inicio: '2026-12-01',
        variacao_recebido_pct: -35.9,
        meta: null,
        dias: [
          { data: '2026-12-01', total: 0, quantidade_pedidos: 0 },
          { data: '2026-12-15', total: 436.1, quantidade_pedidos: 14 },
          { data: '2026-12-16', total: 102.2, quantidade_pedidos: 4 },
          { data: '2026-12-25', total: 0, quantidade_pedidos: 0 },
        ],
      },
    }),
  );

  // Eixo limpo 0 / 250 / 500 (sem 218,1 ou 436,1)
  assert.match(html, />500</);
  assert.match(html, />250</);
  assert.match(html, />0</);
  assert.doesNotMatch(html, /218,1|436,1|-35,9%/);

  // Zero real (ponto) + dia atual destacado
  assert.match(html, /koma-hoje__zero-dot/);
  assert.match(html, /koma-hoje__zero-dot is-today/);
  assert.match(html, /Hoje/);

  // Controle segmentado deslizante entre Recebido e Contas
  assert.match(html, /koma-hoje__segmented-thumb/);
  assert.match(html, />Recebido</);
  assert.match(html, />Contas</);
});

test('Gráfico preserva recebimento líquido negativo com escala assinada', () => {
  const html = renderToStaticMarkup(
    React.createElement(CashierHojeChart, {
      cutoff: '2026-12-25T15:28:00-03:00',
      month: {
        recebido: 120,
        pedidos: 4,
        ticket_medio: 30,
        inicio: '2026-12-01',
        variacao_recebido_pct: null,
        meta: null,
        dias: [
          { data: '2026-12-15', total: 200, quantidade_pedidos: 4 },
          { data: '2026-12-16', total: -80, quantidade_pedidos: 0 },
          { data: '2026-12-25', total: 0, quantidade_pedidos: 0 },
        ],
      },
    }),
  );

  assert.match(html, /koma-hoje__bar is-negative/);
  assert.match(html, />-100</);
  assert.match(html, />0</);
  assert.match(html, />200</);
  assert.equal((html.match(/koma-hoje__zero-dot/g) ?? []).length, 1);
});

import { CashierHojeNumbers } from '../src/components/caixa/hoje/CashierHojeNumbers';
import { CashierHojeGoal } from '../src/components/caixa/hoje/CashierHojeGoal';

test('Hoje em números exibe zero real sem frase motivacional e comparação só com base', () => {
  const zeroHtml = renderToStaticMarkup(
    React.createElement(CashierHojeNumbers, {
      data: {
        hoje: { recebido: 0, pedidos: 0, ticket_medio: 0 },
        corte_local: '2026-12-25T15:28:00-03:00',
        fuso: 'America/Fortaleza',
        ritmo: { amostras: 2, mediana: null, p25: null, p75: null, metodo: 'mesmo_dia' },
      },
    }),
  );
  assert.match(zeroHtml, /Recebido hoje/);
  assert.match(zeroHtml, />R\$\s*0</);
  assert.doesNotMatch(zeroHtml, /vs\. típico|Aprendendo seu ritmo/i);

  const compHtml = renderToStaticMarkup(
    React.createElement(CashierHojeNumbers, {
      data: {
        hoje: { recebido: 150, pedidos: 5, ticket_medio: 30 },
        corte_local: '2026-12-25T15:28:00-03:00',
        fuso: 'America/Fortaleza',
        ritmo: { amostras: 6, mediana: 100, p25: 80, p75: 120, metodo: 'mesmo_dia' },
      },
    }),
  );
  assert.match(compHtml, /\+50% vs\. típico \(R\$\s*100\)/);
  assert.match(compHtml, /Contas pagas/);
});

test('Meta do mês não renderiza sem meta configurada', () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(CashierHojeGoal, {
      cutoff: '2026-12-25T15:28:00-03:00',
      month: {
        recebido: 538.3,
        pedidos: 18,
        ticket_medio: 29.91,
        inicio: '2026-12-01',
        variacao_recebido_pct: null,
        meta: null,
        dias: [],
      },
    }),
  );
  assert.equal(emptyHtml, '');

  const withGoalHtml = renderToStaticMarkup(
    React.createElement(CashierHojeGoal, {
      cutoff: '2026-12-25T15:28:00-03:00',
      month: {
        recebido: 500,
        pedidos: 18,
        ticket_medio: 29.91,
        inicio: '2026-12-01',
        variacao_recebido_pct: null,
        meta: { valor: 1000, percentual: 50 },
        dias: [],
      },
    }),
  );
  assert.match(withGoalHtml, /Meta do mês/);
  assert.match(withGoalHtml, /50%/);
});

import { CashierHojeChannels } from '../src/components/caixa/hoje/CashierHojeChannels';

test('Canais de venda exibe Entrega, Retirada e Consumo no local com estado real', () => {
  const html = renderToStaticMarkup(
    React.createElement(CashierHojeChannels, {
      onlineMenu: true,
      store: common.store,
      activeOrderTypes: ['delivery', 'retirada'],
      apiBaseUrl: 'http://localhost:8000',
      authorization: 'Bearer test',
      canToggleStore: true,
      storeBusy: false,
      onToggleStore: () => {},
      onNavigate: () => {},
      canNavigate: () => true,
    }),
  );
  assert.match(html, /Cardápio online/);
  assert.match(html, /Entrega/);
  assert.match(html, /Retirada/);
  assert.match(html, /Consumo no local/);
  assert.match(html, /Desligado/);
  assert.doesNotMatch(html, /99Food|Keeta/i);

  // Loja pausada: Entrega e Retirada mostram Pausado com a loja (nunca Ativo!)
  const pausedHtml = renderToStaticMarkup(
    React.createElement(CashierHojeChannels, {
      onlineMenu: true,
      store: {
        ...common.store,
        status: 'pausada',
        label: 'Pausada',
        tone: 'warning',
        acceptingOrders: false,
        pauseReason: 'Cozinha lotada',
      },
      activeOrderTypes: ['delivery', 'retirada', 'consumo_local'],
      apiBaseUrl: 'http://localhost:8000',
      authorization: 'Bearer test',
      canToggleStore: true,
      storeBusy: false,
      onToggleStore: () => {},
      onNavigate: () => {},
      canNavigate: () => true,
    }),
  );
  assert.equal((pausedHtml.match(/Pausado com a loja/g) ?? []).length, 2);
  assert.match(pausedHtml, /Consumo no local/);
});

import { isUpdateBadgeFresh } from '../src/components/caixa/hoje/CashierHojeGrowth';

test('Selo NOVO expira após 30 dias ou ao marcar como lida', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  assert.equal(isUpdateBadgeFresh('2026-12-20', false, now), true);
  assert.equal(isUpdateBadgeFresh('2026-12-20', true, now), false);
  assert.equal(isUpdateBadgeFresh('2026-11-01', false, now), false);
});
