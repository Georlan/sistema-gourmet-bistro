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
    { origemOperacional: 'desconhecida' as const, canal: 'ifood' as const, sourceChannel: 'ifood' as const },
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
  assert.match(html, /Atender agora/);
  assert.doesNotMatch(html, /Mapa de construção|Em construção|Treinamento/);
});

test('Agora não apresenta zeros enquanto o estado inicial carrega ou falha', () => {
  for (const state of ['loading', 'error'] as const) {
    const html = render({ queueState: state });
    assert.doesNotMatch(html, /Nenhum pedido aguardando|Cardápio online/);
    assert.match(html,/Caixa aberto/);
    if (state === 'error') assert.match(html, /Tentar novamente/);
    else assert.match(html, /Carregando/);
  }
});

test('sem pedido aguardando apresenta vazio real e alerta de turno apenas quando confirmado', () => {
  assert.match(render({ pendingOrders: [] }), /Nenhum pedido aguardando aceite/);
  assert.doesNotMatch(render({ pendingOrders: [] }), /Revisar turno/);
  assert.match(render({ pendingOrders: [], forgottenShift: true }), /Revisar turno/);
});

import { CashierHojeFinanceiro } from '../src/components/caixa/hoje/CashierHojeFinanceiro';
const daily = {
  hoje: { recebido: 130, pedidos: 1, ticket_medio: 130 },
  corte_local: '2026-08-17T12:00:00-03:00',
  fuso: 'America/Fortaleza',
  ritmo: { amostras: 4, mediana: 80, p25: 60, p75: 100, metodo: 'mesmo_dia_semana_mesmo_horario' },
};

test('Hoje apresenta valores do servidor e compara o mesmo dia da semana até o horário', () => {
  const html = renderToStaticMarkup(React.createElement(CashierHojeFinanceiro, { state: 'loaded', data: daily, onRetry: () => {}, onReports: () => {} }));
  assert.match(html, /130,00/);
  assert.match(html, /62,5%/);
  assert.match(html, /12:00/);
  assert.match(html, /Ticket médio/);
  assert.match(html, /Ver relatórios/);
});

test('sem base anterior, não inventa variação; erro oferece nova leitura', () => {
  const html = renderToStaticMarkup(React.createElement(CashierHojeFinanceiro, { state: 'loaded', data: {...daily, ritmo: { amostras: 2, mediana: null, p25: null, p75: null, metodo: 'mesmo_dia_semana_mesmo_horario' }}, onRetry: () => {}, onReports: () => {} }));
  assert.doesNotMatch(html, /62,5%|0%/);
  assert.match(html, /Aprendendo seu ritmo/);
  const error = renderToStaticMarkup(React.createElement(CashierHojeFinanceiro, { state: 'error', data: null, onRetry: () => {}, onReports: () => {} }));
  assert.doesNotMatch(error, /R\$\s*0/);
  assert.match(error, /Tentar novamente/);
});

test('Agora não conduz o operador à fila bloqueada pelo turno fechado', () => {
  const closed = render({shiftState:'closed'});
  assert.match(closed, /Abrir caixa/);
  assert.doesNotMatch(closed, /Ver pedidos/);
  assert.doesNotMatch(render({canNavigate: () => false}), /Ver caixa|Ver pedidos/);
});

import { calendarGoalPace } from '../src/components/relatorios/monthlyGoalPace';
test('meta referencia dias civis, inclui hora parcial e não projeta sem base', () => {
  const history = Array.from({length: 7}, (_, i) => ({
    data: `2026-12-0${i+1}`, total: 100, quantidade_pedidos: 1,
  }));
  const pace = calendarGoalPace('2026-12-24T12:00:00-03:00', 3910, 10000, history)!;
  assert.equal(pace.days,31);
  assert.equal(pace.elapsed,23.5);
  assert.ok(Math.abs(pace.expected - 10000 * 23.5/31) < 1e-6);
  assert.ok(pace.deviation < 0);
  assert.equal(pace.neededDaily,6090/7.5);
  assert.ok(Math.abs(pace.projection! - 3910/23.5*31)<1e-6);
  assert.equal(calendarGoalPace('2027-02-01T04:00:00-03:00',100,5000)?.projection,null);
  assert.equal(calendarGoalPace('2027-02-01T04:00:00-03:00',100,0),null);
});

import { naturalVariation } from '../src/components/caixa/hoje/todayPresentation';
test('XmR exige 15 observações completas do grupo, exclui dia parcial e dia sem recebimentos', () => {
  const rows = Array.from({length:31},(_,i)=>({data:`2026-12-${String(i+1).padStart(2,'0')}`,total:i%2?100:120,quantidade_pedidos:1}));
  const stats=naturalVariation(rows,'2026-12-31','2026-12-30','recebido');
  assert.ok(stats.count>=15 && stats.count<24);
  assert.ok(stats.limits?.provisional);
  const sample=rows.filter(r=>r.data<'2026-12-31' && ![0,6].includes(new Date(`${r.data}T12:00:00Z`).getUTCDay())).map(r=>r.total);
  const expectedMean=sample.reduce((s,v)=>s+v,0)/sample.length;
  const expectedMR=sample.slice(1).reduce((s,v,i)=>s+Math.abs(v-sample[i]),0)/(sample.length-1);
  assert.ok(Math.abs(stats.limits!.upper-(expectedMean+2.66*expectedMR))<1e-6);
  assert.equal(naturalVariation(rows.slice(0,10),'2026-12-31','2026-12-30','recebido').limits,null);
  assert.equal(naturalVariation(rows.map(r=>({...r,quantidade_pedidos:0})),'2026-12-31','2026-12-30','recebido').limits,null);
});

import { resolveTodayAlert, type TodayAlert } from '../src/components/caixa/hoje/CashierHojeAlertas';
test('alerta de pedidos com turno fechado não envia o lojista à fila bloqueada', () => {
  const alert: TodayAlert = {id:'aceite_atrasado',title:'2 pedidos aguardando aceite',action:'vendas_pedidos',severity:'critical'};
  assert.equal(resolveTodayAlert(alert,'open',()=>true)?.action,'vendas_pedidos');
  assert.equal(resolveTodayAlert(alert,'closed',()=>true)?.action,'caixa_turno_atual');
  assert.equal(resolveTodayAlert(alert,'closed',id=>id!=='vendas_pedidos'),null);
  assert.equal(resolveTodayAlert(alert,'closed',id=>id!=='caixa_turno_atual'),null);
});

test('a janela de oito semanas inclui turno sem venda e não substitui o limite teórico por zero', () => {
  const history = Array.from({length:56}, (_,i)=>({
    data:new Date(Date.UTC(2026,11,24-56+i)).toISOString().slice(0,10),
    total:i%2?100:0, quantidade_pedidos:i%2?10:0, aberto:true,
  }));
  const measure = (rows: typeof history, ref='2026-12-24') => naturalVariation(rows,'2026-12-24',ref,'pedidos');
  const weekday = measure(history);
  assert.equal(weekday.count,40);
  assert.ok(weekday.limits!.lower < 0);
  assert.ok(weekday.limits!.belowDomain);
  assert.ok(Math.abs(weekday.limits!.lower + weekday.limits!.upper - 2 * weekday.limits!.mean) < 1e-9);
  assert.equal(naturalVariation(history,'2026-12-24','2026-12-24','recebido').limits?.belowDomain,false);
  assert.equal(weekday.limits?.provisional,false);
  assert.equal(measure(history,'2026-12-20').count,16);
  assert.equal(measure(history,'2026-12-20').limits?.provisional,true);
  assert.equal(measure(history.map(row=>({...row,aberto:false}))).count,20);
  assert.equal(measure(history.map(row=>({...row,quantidade_pedidos:0}))).limits,null);
  assert.deepEqual(measure([...history, history[1], {...history[0],data:'2026-10-28'}, {...history[0],data:'2026-12-24'}]),weekday);
  assert.ok(naturalVariation(history,'2026-12-24','2026-12-24','recebido').limits!.lower<0);
});


import { CashierHojeMes } from '../src/components/caixa/hoje/CashierHojeMes';

test('entrada única por Tab no dia atual, com pico distinto da seleção e ticket indefinido', () => {
  const html = renderToStaticMarkup(React.createElement(CashierHojeMes, {
    month: {
      recebido: 250, pedidos: 2, ticket_medio: 125, inicio: '2026-12-01',
      meta: null, variacao_recebido_pct: null,
      dias: [
        { data: '2026-12-01', total: 250, quantidade_pedidos: 2 },
        { data: '2026-12-02', total: 0, quantidade_pedidos: 0 },
      ],
    },
    cutoff: '2026-12-02T04:15:00-03:00', onReports: () => {},
  }));
  const bars = html.match(/<button[^>]*tabindex[^>]*>/gi) ?? [];
  assert.equal(bars.length, 2);
  assert.match(bars[0], /tabindex="-1".*Maior valor da série.*aria-pressed="false"/i);
  assert.match(bars[1], /tabindex="0".*Hoje parcial.*aria-pressed="true"/i);
  assert.match(html, /Ticket —/);
  assert.match(html, /motion-safe:duration-200/);
});

test('Comando confirma quatro estados independentes, pausa tem prioridade e contagem lida não é resposta', () => {
  const html = render({
    onlineMenu:true,
    store:{status:'pausada',label:'Pausada',detail:'Motivo',tone:'warning',tokens:{background:'',border:'',text:'',dot:''},acceptingOrders:false,pauseReason:'Equipe reduzida',pauseUntil:null,opening:null,pauseStartedAt:'2026-12-24T12:00:00Z',pauseActor:'QA'},
    nowTimestamp:Date.parse('2026-12-24T12:15:00Z'),
    shiftState:'closed',chatHealth:'healthy',unreadCount:0,waitingConversations:2,
  });
  assert.match(html,/Equipe reduzida/); assert.match(html,/15 min/); assert.match(html,/QA/);
  assert.match(html,/Reabrir loja/); assert.doesNotMatch(html,/Abrir caixa/);
  assert.match(html,/2 aguardando resposta/); assert.match(html,/0 mensagens não lidas/);
  for (const label of ['Loja','Caixa','Fila','Conversas']) assert.match(html,new RegExp(label));
});

test('Conversa lida sem resposta ainda é prioridade; ausência de snapshot não vira zero', () => {
  const html = render({pendingOrders:[],chatHealth:'healthy',unreadCount:0,waitingConversations:1});
  assert.match(html,/Atender agora/); assert.match(html,/1 aguardando resposta/);
  const unknown=render({pendingOrders:[],chatHealth:'degraded',unreadCount:0});
  assert.doesNotMatch(unknown,/0 mensagens não lidas/);
  assert.match(unknown,/A confirmar/);
});
