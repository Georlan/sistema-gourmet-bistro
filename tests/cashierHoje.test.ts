import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CashierHojeAgora } from '../src/components/caixa/hoje/CashierHojeAgora';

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
  cleanAxisMax,
  computeClientComparisonRange,
  computeSignedAxis,
  resolveGranularityBuckets,
  sparklineDirection,
  variationTone,
  type InicioPanoramaPayload,
} from '../src/components/caixa/hoje/inicioAnalyticsModel';
import { CashierHojeAnalytics, type AnalyticsSharedState } from '../src/components/caixa/hoje/CashierHojeAnalytics';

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

test('Início com gráficos: escala assinada, acumulado sem drift de centavos e ticket null sem pedidos', () => {
  // Escala assinada preserva valores negativos abaixo de zero
  const signed = computeSignedAxis([180, -75, 0]);
  assert.equal(signed.hasNegative, true);
  assert.equal(signed.max, 200);
  assert.equal(signed.min, -100);
  assert.deepEqual(signed.ticks, [200, 0, -100]);

  const allNeg = computeSignedAxis([-30, -120]);
  assert.equal(allNeg.hasNegative, true);
  assert.equal(allNeg.max, 0);
  assert.equal(allNeg.min, -200);
  assert.deepEqual(allNeg.ticks, [0, -100, -200]);

  const allPos = computeSignedAxis([10, 45]);
  assert.equal(allPos.hasNegative, false);
  assert.equal(allPos.max, 50);
  assert.equal(allPos.min, 0);
  assert.deepEqual(allPos.ticks, [50, 25, 0]);

  // Buckets sem pedidos retornam ticket null (nunca 0 fabricado)
  const dailyWithZero = [
    { data: '2026-12-01', bruto: 100.1, estornos: 0, liquido: 100.1, pedidos: 2 },
    { data: '2026-12-02', bruto: 0, estornos: 45.2, liquido: -45.2, pedidos: 0 },
  ];
  const hourlyEmpty = Array.from({ length: 24 }, (_, h) => ({
    hora: `${String(h).padStart(2, '0')}h`,
    bruto: 0,
    estornos: 0,
    liquido: 0,
    pedidos: 0,
  }));
  const res = resolveGranularityBuckets('diario', dailyWithZero, hourlyEmpty);
  assert.equal(res.buckets[0].ticket, 50.05);
  assert.equal(res.buckets[1].ticket, null);

  // Arredondamento ROUND_HALF_UP consistente com money() do backend (half-cent positivo e negativo)
  const dailyHalfCent = [
    { data: '2026-12-01', bruto: 2.01, estornos: 0, liquido: 2.01, pedidos: 2 },
    { data: '2026-12-02', bruto: 0, estornos: 2.05, liquido: -2.05, pedidos: 2 },
  ];
  const resHalfCent = resolveGranularityBuckets('diario', dailyHalfCent, hourlyEmpty);
  assert.equal(resHalfCent.buckets[0].ticket, 1.01);
  assert.equal(resHalfCent.buckets[1].ticket, -1.03);

  // Acumulado soma em centavos exatos sem drift IEEE-754 e preserva negativo
  const cum = buildCumulativeSeries(
    [
      { data: '2026-12-01', bruto: 0.1, estornos: 0, liquido: 0.1, pedidos: 1 },
      { data: '2026-12-02', bruto: 0.2, estornos: 0.5, liquido: -0.3, pedidos: 1 },
    ],
    [
      { data: '2026-11-01', liquido: 10, pedidos: 1 },
      { data: '2026-11-02', liquido: 10, pedidos: 1 },
    ],
  );
  assert.equal(cum[0].currAcc, 0.1);
  assert.equal(cum[1].currAcc, -0.2);

  // Renderização SSR do CashierHojeAnalytics com estorno > bruto e ticket null
  const payload: InicioPanoramaPayload = {
    periodo: {
      inicio: '2026-12-20',
      fim: '2026-12-21',
      hora_inicio: '00:00',
      hora_fim: '23:59',
      inclui_hoje: false,
      parcial_ate: null,
      corte_local: '2026-12-26T14:30:00-03:00',
      fuso: 'America/Fortaleza',
    },
    comparacao: { inicio: '2026-12-18', fim: '2026-12-19', rotulo: '18/12 — 19/12', tem_base: true },
    kpis: {
      valor_total: { atual: -80, anterior: 100, variacao_pct: -180, pedidos_atual: 0, pedidos_anterior: 2 },
      ticket_medio: { atual: null, anterior: 50, variacao_pct: null, pedidos_atual: 0, pedidos_anterior: 2 },
    },
    series: {
      diario: [
        { data: '2026-12-20', bruto: 20, estornos: 0, liquido: 20, pedidos: 0 },
        { data: '2026-12-21', bruto: 0, estornos: 100, liquido: -100, pedidos: 0 },
      ],
      diario_anterior: [
        { data: '2026-12-18', liquido: 50, pedidos: 1 },
        { data: '2026-12-19', liquido: 50, pedidos: 1 },
      ],
      horario: hourlyEmpty,
    },
    meta: null,
    composicao: [
      { id: 'vendas_brutas', label: 'Vendas brutas', kind: 'income', atual: 20, anterior: 100, variacao_pct: -80 },
      { id: 'estornos', label: 'Estornos', kind: 'cost', atual: 100, anterior: 0, variacao_pct: null },
      { id: 'receita_liquida', label: 'Receita líquida', kind: 'income', atual: -80, anterior: 100, variacao_pct: -180 },
    ],
    origens: [],
  };
  const sharedState: AnalyticsSharedState = {
    todayIso: '2026-12-26',
    query: { preset: 'personalizado', inicio: '2026-12-20', fim: '2026-12-21', horaInicio: '00:00', horaFim: '23:59' },
    setQuery: () => {},
    metric: 'valor_total',
    setMetric: () => {},
    granularity: 'diario',
    setGranularity: () => {},
    privacyHidden: false,
    setPrivacyHidden: () => {},
    data: payload,
    loading: false,
    showSkeleton: false,
    error: null,
    refresh: () => {},
  };
  const html = renderToStaticMarkup(
    React.createElement(CashierHojeAnalytics, {
      apiBaseUrl: 'http://localhost:8000',
      authorization: 'Bearer test',
      hasAdvancedReports: true,
      sharedState,
    }),
  );

  // Ticket médio sem pedidos exibe "—", nunca R$ 0,00
  const ticketMatch = html.match(/data-kpi="ticket_medio"[\s\S]*?<\/button>/);
  assert.ok(ticketMatch, 'KPI ticket_medio deveria renderizar');
  assert.match(ticketMatch[0], />—<\/div>/);
  assert.doesNotMatch(ticketMatch[0], /R\$\s*0,00/);

  // Barras negativas renderizadas abaixo da linha de zero com classe is-negative e eixo negativo
  assert.match(html, /koma-hoje__svg-bar is-negative/);
  assert.match(html, /koma-hoje__svg-zero-line/);
  assert.match(html, /-R\$\s*100/);

  // Meta mensal não aparece fora de mês-calendário
  assert.doesNotMatch(html, /da meta de/);
});

// As garantias abaixo substituem os testes de Mes/Chart/Numbers/Goal,
// que já não são donos de nenhuma superfície do Início desde #2046.
function renderCurrentPanorama(payload: InicioPanoramaPayload, metric: AnalyticsSharedState['metric'] = 'valor_total') {
  const sharedState: AnalyticsSharedState = {
    todayIso: '2026-12-26',
    query: { preset: 'este_mes', inicio: payload.periodo.inicio, fim: payload.periodo.fim, horaInicio: '00:00', horaFim: '23:59' },
    setQuery: () => {},
    metric,
    setMetric: () => {},
    granularity: 'diario',
    setGranularity: () => {},
    privacyHidden: false,
    setPrivacyHidden: () => {},
    data: payload,
    loading: false,
    showSkeleton: false,
    error: null,
    refresh: () => {},
  };
  return renderToStaticMarkup(React.createElement(CashierHojeAnalytics, {
    apiBaseUrl: 'http://localhost:8000', authorization: 'Bearer test', hasAdvancedReports: true, sharedState,
  }));
}

function panoramaForRetiredGuarantees(): InicioPanoramaPayload {
  return {
    periodo: {
      inicio: '2026-12-01', fim: '2026-12-26', hora_inicio: '00:00', hora_fim: '23:59',
      inclui_hoje: true, parcial_ate: '15:28', corte_local: '2026-12-26T15:28:00-03:00', fuso: 'America/Fortaleza',
    },
    comparacao: { inicio: '2026-11-01', fim: '2026-11-26', rotulo: '01/11 — 26/11', tem_base: false },
    kpis: {
      valor_total: { atual: 538.3, anterior: 0, variacao_pct: null, pedidos_atual: 18, pedidos_anterior: 0 },
      ticket_medio: { atual: 29.91, anterior: null, variacao_pct: null, pedidos_atual: 18, pedidos_anterior: 0 },
    },
    series: {
      diario: [
        { data: '2026-12-01', bruto: 0, estornos: 0, liquido: 0, pedidos: 0 },
        { data: '2026-12-15', bruto: 436.1, estornos: 0, liquido: 436.1, pedidos: 14 },
        { data: '2026-12-16', bruto: 102.2, estornos: 0, liquido: 102.2, pedidos: 4 },
        { data: '2026-12-26', bruto: 0, estornos: 0, liquido: 0, pedidos: 0, parcial: true },
      ],
      diario_anterior: [
        { data: '2026-11-01', liquido: 0, pedidos: 0 },
        { data: '2026-11-15', liquido: 0, pedidos: 0 },
        { data: '2026-11-16', liquido: 0, pedidos: 0 },
        { data: '2026-11-26', liquido: 0, pedidos: 0 },
      ],
      horario: [],
    },
    meta: null,
    composicao: [],
    origens: [],
  };
}

test('Panorama usa eixo monetário legível e inteiro no eixo independente de pedidos, sem barras de valor fictícias em dias zerados', () => {
  assert.deepEqual(computeSignedAxis([0, 436.1, 102.2, 0]).ticks, [500, 250, 0]);
  assert.equal(cleanAxisMax(0), 100);
  // A escala 1/2/5 vigente em #2046 não é o antigo arredondamento em degraus.
  const axis = computeSignedAxis([218.1]);
  assert.ok(axis.max >= 218.1);
  assert.ok(axis.ticks.every(Number.isInteger));

  const html = renderCurrentPanorama(panoramaForRetiredGuarantees());
  const chart = html.match(/<svg class="koma-hoje__svg-chart"[^>]*>[\s\S]*?<\/svg>/)?.[0];
  assert.ok(chart);
  assert.match(chart, /R\$\s*500<\/text>/);
  assert.match(chart, /R\$\s*250<\/text>/);
  assert.match(chart, /R\$\s*0<\/text>/);
  // O eixo tem marcas inteiras; o detalhe acessível conserva os centavos reais.
  const moneyTicks = [...chart.matchAll(/text-anchor="end" class="koma-hoje__svg-axis">([^<]+)<\/text>/g)].map(m => m[1]);
  assert.deepEqual(moneyTicks.map(tick => tick.replace(/\s/g, '')), ['R$500', 'R$250', 'R$0']);
  assert.match(chart, /aria-label="[^"]*R\$\s*436,10; 14 pedidos"/);
  // Os retângulos dos dias sem venda têm altura zero, não barras fictícias.
  const bars = [...chart.matchAll(/<rect[^>]*class="koma-hoje__svg-bar[^"]*"[^>]*height="([\d.]+)px"/g)].map(m => Number(m[1]));
  assert.equal(bars.length, 4);
  assert.deepEqual(bars.map(height => height > 0), [false, true, true, false]);
  // A série independente de pedidos contém os quatro dias.
  const orderSeries = chart.match(/<g aria-hidden="true" style="pointer-events:none">[\s\S]*?<\/g>/)?.[0];
  assert.ok(orderSeries);
  assert.equal((orderSeries.match(/class="koma-hoje__svg-order-dot/g) ?? []).length, 4);
  assert.match(chart, /koma-hoje__svg-axis is-today"[^>]*>26\/12<\/text>/);
  assert.match(chart, /26\/12\/2026 \(Parcial até agora\)/);
  const quantityTicks = [...chart.matchAll(/text-anchor="start" class="koma-hoje__svg-axis">(\d+)<\/text>/g)].map(m => Number(m[1]));
  assert.equal(quantityTicks.length, 3);
  assert.ok(quantityTicks[0] >= 14);
  assert.equal(quantityTicks[2], 0);
  assert.ok(quantityTicks.every(Number.isInteger));

  // Pedidos têm indicador selecionável, mantendo a série independente.
  assert.match(html, /aria-pressed="true" data-kpi="valor_total"/);
  const ticketHtml = renderCurrentPanorama(panoramaForRetiredGuarantees(), 'ticket_medio');
  assert.match(ticketHtml, /aria-pressed="true" data-kpi="ticket_medio"/);
  assert.match(ticketHtml, /Ticket médio por período/);
});

test('Panorama distingue zero confirmado e ticket indefinido, não fabrica comparação e mostra só meta configurada', () => {
  const base = panoramaForRetiredGuarantees();
  const zeroKpi = { atual: 0, anterior: 0, variacao_pct: null, pedidos_atual: 0, pedidos_anterior: 0 };
  const zero = renderCurrentPanorama({
    ...base,
    kpis: { valor_total: zeroKpi, ticket_medio: { ...zeroKpi, atual: null } },
    series: { ...base.series, diario: base.series.diario.map(d => ({ ...d, bruto: 0, liquido: 0, pedidos: 0 })) },
  });
  const value = zero.match(/data-kpi="valor_total"[\s\S]*?<\/button>/)?.[0];
  const ticket = zero.match(/data-kpi="ticket_medio"[\s\S]*?<\/button>/)?.[0];
  assert.ok(value && ticket);
  assert.match(value, /R\$\s*0,00<\/div>/);
  assert.match(value, /Sem base/);
  assert.match(ticket, />—<\/div>/);
  assert.doesNotMatch(value, /[+-]?\d+%/);
  assert.doesNotMatch(zero, /Aprendendo seu ritmo|vs\. típico|da meta de|koma-hoje__svg-goal-line/i);

  const withGoal = renderCurrentPanorama({
    ...base,
    comparacao: { ...base.comparacao, tem_base: true },
    kpis: {
      ...base.kpis,
      valor_total: { atual: 150, anterior: 100, variacao_pct: 50, pedidos_atual: 5, pedidos_anterior: 4 },
    },
    meta: { valor: 1000, realizada: 500, percentual: 50 },
  });
  assert.match(withGoal, /\+50(?:,0)?%/);
  assert.match(withGoal, /vs\. 01\/11 — 26\/11/);
  assert.match(withGoal, /50,0%<\/strong> da meta de\s*R\$\s*1\.000/);
  assert.match(withGoal, /koma-hoje__svg-goal-line/);
});

test('Início só mostra exceções Pix autorizadas, com idade e escopo sem duplicar valor', () => {
  const now = Date.parse('2026-12-26T15:30:00Z');
  const render = (canOpen: boolean, current: number, previous: number, oldest: string | null) =>
    renderToStaticMarkup(React.createElement(CashierHojeWaiting, {
      pendingAcceptanceCount: 0,
      canNavigate: id => canOpen && id === 'caixa_pix_online',
      onNavigate: () => {},
      nowTimestamp: now,
      pixReview: { count: current + previous, current_count: current, previous_count: previous, oldest_at: oldest },
    }));
  assert.equal(render(false, 2, 1, null), '');
  assert.equal(render(true, 0, 0, null), '');
  const active = render(true, 2, 1, '2026-12-26T11:10:00-03:00');
  assert.match(active, /Recebimentos Pix · 3 para conferir/);
  assert.match(active, /2 no turno atual · 1 anterior · Mais antiga há 1h 20min/);
  assert.doesNotMatch(active, /R\$/);
  assert.doesNotMatch(render(true, 1, 0, null), /anterior|Mais antiga/);
});
