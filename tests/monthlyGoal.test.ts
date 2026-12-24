import assert from 'node:assert/strict';
import { test } from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { MonthlyGoal } from '../src/components/relatorios/MonthlyGoal';
import { calendarGoalPace, economicVariance } from '../src/components/relatorios/monthlyGoalPace';
import { priorReportPeriod, ReportSparklines } from '../src/components/relatorios/ReportComparisons';

const cutoff = '2026-12-24T12:00:00-03:00';
const day = (i: number) => ({
  data: new Date(Date.UTC(2026, 11, 24 - i)).toISOString().slice(0, 10),
  total: 100, quantidade_pedidos: 5,
});
const days = Array.from({ length: 56 }, (_, i) => day(56 - i));

test('a projeção só usa sete datas completas distintas deste mês, incluindo abertura sem vendas', () => {
  const six = days.slice(-6);
  const unknown = { ...day(7), total: 0, quantidade_pedidos: 0 };
  const sparse = [...six, day(0), day(1), day(24), unknown];
  const pace = (rows: Parameters<typeof calendarGoalPace>[3]) => calendarGoalPace(cutoff, 2350, 3100, rows)!;
  assert.equal(pace(sparse).activeDays, 6);
  assert.equal(pace(sparse).projection, null);
  assert.equal(pace([...sparse, { ...unknown, aberto: true }]).projection, 3100);
  assert.equal(pace(days).neededDaily, 100);
  assert.equal(calendarGoalPace('2028-02-29T12:00:00Z', 2900, 2900)?.days, 29);
  assert.equal(calendarGoalPace('2026-02-29T12:00:00Z', 10, 100), null);
});

test('cenários exigem oito amostras de cada dia restante e preservam o peso do fim de semana', () => {
  assert.equal(calendarGoalPace(cutoff, 2350, 3100, days.slice(1))!.scenarios, null);
  const seasonal = days.map(row => ({
    ...row, total: [0, 6].includes(new Date(row.data).getUTCDay()) ? 300 : 100,
  }));
  // 24 (quinta) meio dia, mais 5 dias úteis e um fim de semana até dia 31.
  assert.deepEqual(calendarGoalPace(cutoff, 2350, 3100, seasonal)!.scenarios,
    { low: 1150, typical: 1150, high: 1150 });
});

test('variâncias usam base explícita, sem percentual para base não positiva e invertendo o impacto de estornos', () => {
  assert.deepEqual(economicVariance(110, 100), { difference: 10, percent: 10, impact: 1 });
  assert.equal(economicVariance(110, 100, 'cost').impact, -1);
  assert.equal(economicVariance(80, 100, 'cost').impact, 1);
  assert.equal(economicVariance(10, 0).percent, null);
  assert.equal(economicVariance(10, -50).percent, null);
  assert.equal(priorReportPeriod('2026-01-01', '2026-01-02'), '30/12/2025 — 31/12/2025');
});

test('Hoje e Relatórios usam o mesmo componente, sem completar um corte ausente com zeros', () => {
  const month = { recebido: 2350, pedidos: 100, meta: { valor: 3100 }, historico: days };
  const render = (props: React.ComponentProps<typeof MonthlyGoal>) =>
    renderToStaticMarkup(React.createElement(MonthlyGoal, props));
  assert.equal(render({ month: { ...month, meta: null }, cutoff }), '');
  assert.doesNotMatch(render({ month }), /Projeção linear|Necessário por dia/);
  assert.doesNotMatch(render({ month: { ...month, pedidos: 0 }, cutoff }), /contas por dia/);
  const html = render({ month, cutoff, previous: { recebido: -100, fim: '2026-11-24' } });
  assert.match(html, /5 contas por dia/);
  assert.match(html, /24\/11 às 12:00/);
  assert.match(html, /repeating-linear-gradient/);
  assert.match(html, /N\/A/);
  assert.doesNotMatch(html, /NaN|Infinity/);
});

test('minigráficos compartilham o eixo zero e não atravessam buracos ou o dia parcial', () => {
  const rows = days.slice(-14).map(row => ({ ...row, bruto: 100, estornos: 150, total: -50 }));
  const render = (data: typeof rows) =>
    renderToStaticMarkup(React.createElement(ReportSparklines, { days: data, cutoff }));
  assert.equal(render(rows.slice(1)), '');
  assert.equal(render([...rows.slice(1), { ...rows[0], data: '2026-12-24' }]), '');
  assert.equal(render([rows[0], ...rows.slice(0, 13)]), '');
  assert.equal(render(rows).match(/M0 23H156/g)?.length, 3);
});

test('a meta usa camadas neutras na mesma escala e só colore o desvio', () => {
  const render = (recebido: number, historico = days) => renderToStaticMarkup(
    React.createElement(MonthlyGoal, { cutoff, month: { recebido, historico, pedidos: 100, meta: { valor: 3100 } } }),
  );
  const html = render(1550);
  const bullet = html.match(/<div role="img".*?<\/div>/)?.[0] ?? '';
  assert.doesNotMatch(bullet, /danger|success|warning/);
  assert.match(bullet, /data-layer="actual"[^>]+bg-koma-foreground[^>]+width:50%/);
  assert.match(bullet, /data-layer="projection"[^>]+left:50%[^>]+repeating-linear-gradient/);
  assert.match(bullet, /data-layer="pace"[^>]+border-dashed[^>]+left:75\.80/);
  assert.match(bullet, /data-layer="goal"[^>]+border-2[^>]+left:100%/);
  assert.match(bullet, /data-layer="near-pace"[^>]+left:72\.58[^>]+width:3\.22/);
  assert.match(html, /text-koma-danger-text/);
  assert.match(html, /-R\$\s*800 · -34%/);
  assert.match(html, /um dia de ritmo/i);
  assert.match(html, /arredondamos para cima/i);
  assert.match(render(3200), /text-koma-success-text/);
  assert.doesNotMatch(render(3200), /contas por dia/);
  assert.doesNotMatch(render(1550, days.slice(-6)), /projection|hachura/);
  assert.doesNotMatch(render(-20), /width:-|NaN|Infinity|contas por dia/);
});

test('contas por dia arredondam para cima sem inventar uma conta por erro de ponto flutuante', () => {
  const render = (valor: number) => renderToStaticMarkup(React.createElement(MonthlyGoal, {
    cutoff, month: { recebido: 1301.30, pedidos: 130, meta: { valor } },
  }));
  // 7,5 dias restantes × 10 contas × R$ 10,01 = R$ 750,75.
  assert.match(render(2052.05), /10 contas por dia/);
  assert.match(render(2052.06), /11 contas por dia/);
});
