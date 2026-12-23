import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const catalogSource = readFileSync(
  new URL('../src/components/caixa/catalog/CashierCatalog.tsx', import.meta.url),
  'utf8',
);
const menuSwitcherSource = readFileSync(
  new URL('../src/components/caixa/catalog/CatalogMenuSwitcher.tsx', import.meta.url),
  'utf8',
);
const productsTabSource = readFileSync(
  new URL('../src/components/cardapio/CardapioProdutosTab.tsx', import.meta.url),
  'utf8',
);

test('turn selector separates published status from current selection without repeating labels', () => {
  assert.match(menuSwitcherSource, /aria-label="Turnos e publicação do cardápio"/);
  assert.match(menuSwitcherSource, /aria-pressed=\{selected\}/);
  assert.match(menuSwitcherSource, /Não publicado/);
  assert.match(menuSwitcherSource, />No ar</);
  assert.doesNotMatch(catalogSource, /Publicado agora:|Visualizando:/);
  assert.doesNotMatch(menuSwitcherSource, /transition-all/);
});

test('pending zero-price items are actionable inside filters, without a separate toolbar row', () => {
  assert.doesNotMatch(productsTabSource, /Filtros rápidos de preço|aria-label="Pendências de preço"/);
  const filters = productsTabSource.slice(productsTabSource.indexOf('aria-label="Filtros do catálogo"'));
  assert.match(filters, /aria-label="Revisar preços"/);
  assert.match(filters, /sem preço\{currentMenuName/);
  assert.match(filters, /aria-pressed=\{statusFilter === 'SEM_PRECO'\}/);
});

test('product editor preserves single-SKU reuse, desktop comparison aside and pinned footer', () => {
  assert.match(catalogSource, /aria-label="Comparativo do produto"/);
  assert.match(catalogSource, /Visibilidade por turno/);
  assert.match(catalogSource, /Item compartilhado em \{selectedIds\.length\} cardápios sem duplicar SKU\./);
  assert.match(catalogSource, /Mantém o cadastro, estoque e histórico do produto existente sem duplicar SKU\./);
  assert.doesNotMatch(catalogSource, /fixed inset-x-0 bottom-0/);
});
