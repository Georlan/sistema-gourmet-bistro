import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { CashierInicioInsights, readInicioProducts } from '../src/components/caixa/hoje/CashierInicioInsights';
import { resolvePresetPeriod } from '../src/components/caixa/hoje/inicioAnalyticsModel';

test('Todo o período usa o início autoritativo e exige sua disponibilidade', () => {
  assert.throws(() => resolvePresetPeriod('todo_periodo', '2026-12-26'), /histórico/);
  assert.throws(() => resolvePresetPeriod('todo_periodo', '2026-12-26', '2027-01-01'), /histórico/);
  assert.deepEqual(resolvePresetPeriod('todo_periodo', '2026-12-26', '2024-02-29'), {
    preset: 'todo_periodo', inicio: '2024-02-29', fim: '2026-12-26', horaInicio: '00:00', horaFim: '23:59',
  });
});

test('Ranking conserva unidades de consumo e não fabrica custo nem dados inválidos', () => {
  const rows = readInicioProducts([
    { produto_id: 1, produto_nome: 'Prato', quantidade_consumida: 3 },
    { produto_id: 2, produto_nome: 'Suco', quantidade_consumida: 8, ficha_tecnica_configurada: false },
    { produto_id: 3, produto_nome: 'Sem consumo', quantidade_consumida: 0 },
  ]);
  assert.deepEqual(rows.map((r) => [r.name, r.quantity, r.costConfigured]), [['Suco', 8, false], ['Prato', 3, null]]);
  assert.throws(() => readInicioProducts({}), /Invalid/);
  assert.throws(() => readInicioProducts([{ produto_id: 1, produto_nome: 'Prato', quantidade_consumida: -2 }]), /Invalid/);
  assert.throws(() => readInicioProducts([{ produto_id: 1, produto_nome: 'Prato' }]), /Invalid/);
});

test('Ajustes de configuração continuam disponíveis sem relatório avançado, respeitando navegação', () => {
  const props = {
    apiBaseUrl: 'http://localhost:8000', authorization: 'Bearer synthetic-test', hasAdvancedReports: false,
    query: resolvePresetPeriod('este_mes', '2026-12-26'), activation: { catalogo: false, horarios: false, pagamento: false },
    onlineMenu: true, canNavigate: (id: string) => id === 'cardapio_produtos', onNavigate: () => {},
  };
  const html = renderToStaticMarkup(React.createElement(CashierInicioInsights, props));
  assert.match(html, /Cadastre seus produtos/);
  assert.doesNotMatch(html, /Mais vendidos|Defina os horários|Configure o recebimento|Promoção sugerida/);
  const denied = renderToStaticMarkup(React.createElement(CashierInicioInsights, { ...props, canNavigate: () => false }));
  assert.doesNotMatch(denied, /Ajustes pendentes|Cadastre seus produtos/);
});
