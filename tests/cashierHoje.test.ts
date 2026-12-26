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
  assert.match(html, /R\$[^<]*500</);
  assert.match(html, /R\$[^<]*250</);
  assert.match(html, /R\$[^<]*0</);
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
  assert.match(html, />-R\$[^<]*100</);
  assert.match(html, /R\$[^<]*0</);
  assert.match(html, /R\$[^<]*200</);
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
      store: { ...common.store, onlineOrderTypes: ['delivery','retirada'], effectiveChannels: {
        delivery: {configured:true,effective:'active',available_for_configuration:true},
        retirada: {configured:true,effective:'active',available_for_configuration:true},
        consumo_local: {configured:false,effective:'disabled',available_for_configuration:true},
      } },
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

  // Pausa do cardápio afeta todas as modalidades web, sem inferir estado do PDV.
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
        onlineOrderTypes: ['delivery','retirada','consumo_local'],
        effectiveChannels: Object.fromEntries(['delivery','retirada','consumo_local'].map(id => [id,{configured:true,effective:'paused_with_store' as const,available_for_configuration:true}])),
      },
      apiBaseUrl: 'http://localhost:8000',
      authorization: 'Bearer test',
      canToggleStore: true,
      storeBusy: false,
      onToggleStore: () => {},
      onNavigate: () => {},
      canNavigate: () => true,
    }),
  );
  assert.equal((pausedHtml.match(/Pausado com a loja/g) ?? []).length, 3);
  assert.match(pausedHtml, /Consumo no local/);
  assert.doesNotMatch(pausedHtml, />Desligar</);
});

import { isUpdateBadgeFresh } from '../src/components/caixa/hoje/CashierHojeGrowth';

test('Selo NOVO expira após 30 dias ou ao marcar como lida', () => {
  const now = Date.parse('2026-12-25T12:00:00Z');
  assert.equal(isUpdateBadgeFresh('2026-12-20', false, now), true);
  assert.equal(isUpdateBadgeFresh('2026-12-20', true, now), false);
  assert.equal(isUpdateBadgeFresh('2026-11-01', false, now), false);
});

import { CashierHojeWaiting, formatMonthOneLiner } from '../src/components/caixa/hoje/CashierHojeWaiting';

test('Mês em uma linha formata com e sem meta sem inventar dados', () => {
  assert.equal(
    formatMonthOneLiner({ recebido: 3913, inicio: '2026-12-01', meta: { valor: 10000, percentual: 39 } }),
    'Dezembro: R$\u00a03.913 de R$\u00a010.000 · 39%',
  );
  assert.equal(
    formatMonthOneLiner({ recebido: 530, inicio: '2026-12-01', meta: null }),
    'Dezembro: R$\u00a0530',
  );
});

test('Esperando por você lista pendências acionáveis com idade e some completamente quando vazio', () => {
  const emptyHtml = renderToStaticMarkup(
    React.createElement(CashierHojeWaiting, {
      pendingAcceptanceCount: 0,
      unreadCount: 0,
      onNavigate: () => {},
      canNavigate: () => true,
    }),
  );
  assert.equal(emptyHtml, '');

  const activeHtml = renderToStaticMarkup(
    React.createElement(CashierHojeWaiting, {
      pendingAcceptanceCount: 2,
      queueOldestMinutes: 14,
      unreadCount: 5,
      alerts: [{ id: 'estoque_minimo', quantidade: 3 }],
      onNavigate: () => {},
      canNavigate: () => true,
    }),
  );
  assert.match(activeHtml, /2 pedidos aguardando aceite/);
  assert.match(activeHtml, /14 min/);
  assert.match(activeHtml, /5 mensagens não lidas/);
  assert.match(activeHtml, /3 ingredientes em estoque crítico/);
});

import {
  buildCumulativeSeries,
  computeClientComparisonRange,
  resolveGranularityBuckets,
  sparklineDirection,
  variationTone,
} from '../src/components/caixa/hoje/inicioAnalyticsModel';

test('Início com gráficos: comparação justa de período parcial, base zero e semântica de cor', () => {
  const comp = computeClientComparisonRange('2026-12-01', '2026-12-26', '2026-12-26');
  assert.equal(comp.inicio, '2026-11-01');
  assert.equal(comp.fim, '2026-11-26');
  assert.equal(comp.rotulo, '01/11 — 26/11');

  // Base zero -> neutro, sem percentual falso
  assert.equal(variationTone(null, 'income'), 'neutral');
  // Desconto/estorno (cost) caindo é bom -> positive (verde)
  assert.equal(variationTone(-18.5, 'cost'), 'positive');
  assert.equal(variationTone(12.0, 'cost'), 'negative');
  // Receita (income) subindo é bom -> positive
  assert.equal(variationTone(12.0, 'income'), 'positive');

  // Sparkline segue direção real
  assert.equal(sparklineDirection([100, 120, 180, 240]), 'up');
  assert.equal(sparklineDirection([240, 180, 120, 80]), 'down');
  assert.equal(sparklineDirection([0, 0, 0, 0]), 'flat');
});

test('Início com gráficos: granularidade Auto, bloqueio <2 pontos, agregado por hora e acumulado', () => {
  const hourly = Array.from({ length: 24 }, (_, h) => ({
    hora: `${String(h).padStart(2, '0')}h`,
    bruto: h === 12 ? 300 : 0,
    estornos: 0,
    liquido: h === 12 ? 300 : 0,
    pedidos: h === 12 ? 5 : 0,
  }));
  const oneDay = [{ data: '2026-12-26', bruto: 300, estornos: 0, liquido: 300, pedidos: 5, parcial: true }];
  const autoOne = resolveGranularityBuckets('auto', oneDay, hourly);
  assert.equal(autoOne.resolved, 'hora');
  assert.equal(autoOne.available.diario, false);
  assert.equal(autoOne.aggregatedHourly, false);

  const monthDays = Array.from({ length: 26 }, (_, i) => ({
    data: `2026-12-${String(i + 1).padStart(2, '0')}`,
    bruto: 150,
    estornos: 0,
    liquido: 150,
    pedidos: 3,
    parcial: i === 25,
  }));
  const autoMonth = resolveGranularityBuckets('auto', monthDays, hourly);
  assert.equal(autoMonth.resolved, 'diario');
  assert.equal(autoMonth.available.mensal, false);
  assert.equal(autoMonth.available.semanal, true);

  const hourOverMonth = resolveGranularityBuckets('hora', monthDays, hourly);
  assert.equal(hourOverMonth.aggregatedHourly, true);

  const cum = buildCumulativeSeries(
    [
      { data: '2026-12-01', bruto: 100, estornos: 0, liquido: 100, pedidos: 2 },
      { data: '2026-12-02', bruto: 200, estornos: 0, liquido: 200, pedidos: 4, parcial: true },
    ],
    [
      { data: '2026-11-01', liquido: 0, pedidos: 0 },
      { data: '2026-11-02', liquido: 250, pedidos: 5 },
    ],
  );
  assert.equal(cum[0].variationPct, null); // base zero -> null
  assert.equal(cum[1].currAcc, 300);
  assert.equal(cum[1].prevAcc, 250);
  assert.equal(cum[1].variationPct, 20);
  assert.equal(cum[1].isToday, true);

  // Mês anterior mais longo (ex.: Nov 30d vs Out 31d): inclui todos os dias de comparação no acumulado final
  const longerPrev = buildCumulativeSeries(
    [{ data: '2026-11-01', bruto: 100, estornos: 0, liquido: 100, pedidos: 2 }],
    [
      { data: '2026-10-01', liquido: 100, pedidos: 2 },
      { data: '2026-10-02', liquido: 100, pedidos: 2 },
    ],
  );
  assert.equal(longerPrev.length, 2);
  assert.equal(longerPrev[1].currAcc, 100);
  assert.equal(longerPrev[1].prevAcc, 200);
  assert.equal(longerPrev[1].variationPct, -50);
});

test('Início apresenta pendências antigas confirmadas uma vez e mantém operador do turno', () => {
  const now = Date.parse('2026-12-25T18:00:00Z');
  const html = renderAgora({
    nowTimestamp: now, shiftOperator: 'Operador QA', forgottenShift: true, shiftDurationMinutes: 3000,
    pendingAcceptanceCount: 2, queueOldestMinutes: 90,
    chatHealth: 'healthy', waitingConversations: 3, waitingSince: now - 50*60000,
  });
  assert.match(html, /Operador QA/);
  assert.match(html, /2 pedidos aguardando aceite/);
  assert.match(html, /1h 30min/);
  assert.match(html, /3 conversas aguardando/);
  assert.match(html, /50 min/);
  assert.equal((html.match(/2 dias 2h/g) ?? []).length, 1);
});


test('Início não deduz espera de conversas degradadas e mantém uma ação para fila antiga', () => {
  const now = Date.parse('2026-12-25T18:00:00Z');
  const html = renderAgora({nowTimestamp:now, pendingAcceptanceCount:2, queueOldestMinutes:90,
    chatHealth:'degraded', waitingConversations:3, waitingSince:now-50*60000});
  assert.match(html,/2 pedidos aguardando aceite · mais antigo há 1h 30min/);
  assert.equal((html.match(/Revisar fila/g)??[]).length,1);
  assert.doesNotMatch(html,/conversas aguardando/);
});


test('Pausa histórica preserva motivo persistido e apresenta nome atual, responsável e retorno', () => {
  const html = renderAgora({store: {...common.store,status:'pausada',label:'Pausada',tone:'warning',acceptingOrders:false,
    pauseReason:'Pausa rápida pela tela Hoje',pauseActor:'Operador QA',pauseUntil:'2026-12-25T22:30:00Z'},
    nowTimestamp:Date.parse('2026-12-25T22:00:00Z')});
  assert.match(html,/Pausa manual/);
  assert.match(html,/Por Operador QA/);
  assert.match(html,/Retorno previsto.*19:30/);
  assert.doesNotMatch(html,/Pausa rápida pela tela Hoje/);
});


test('Saldo esperado em dinheiro só aparece quando confirmado pelo resumo do turno', () => {
  assert.doesNotMatch(renderAgora(), /Dinheiro esperado/);
  assert.match(renderAgora({shiftCashBalance: 0}), /Dinheiro esperado: R\$\s*0,00/);
  assert.doesNotMatch(renderAgora({shiftState:'closed',shiftCashBalance:100}), /Dinheiro esperado/);
});
