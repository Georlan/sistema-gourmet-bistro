import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const catalogSource = readFileSync(
  new URL('../src/components/caixa/catalog/CashierCatalog.tsx', import.meta.url),
  'utf8',
);
const productsTabSource = readFileSync(
  new URL('../src/components/cardapio/CardapioProdutosTab.tsx', import.meta.url),
  'utf8',
);

test('turn selector explicitly separates published menu from currently viewed menu', () => {
  assert.match(catalogSource, /aria-label="Turnos e publicação do cardápio"/);
  assert.match(catalogSource, /Publicado agora:/);
  assert.match(catalogSource, /Visualizando:/);
  assert.match(catalogSource, /· Não publicado/);
  assert.match(catalogSource, /· No ar/);
  assert.doesNotMatch(catalogSource, /transition-all/);
});

test('pending zero-price items live as an actionable filter chip without a duplicate banner region', () => {
  assert.doesNotMatch(productsTabSource, /aria-label="Pendências de preço"/);
  assert.match(productsTabSource, /sem preço\$\{currentMenuName|sem preço\{currentMenuName/);
  assert.match(productsTabSource, /aria-pressed=\{statusFilter === 'SEM_PRECO'\}/);
});

test('product editor preserves single-SKU reuse, desktop comparison aside and pinned footer', () => {
  assert.match(catalogSource, /aria-label="Comparativo do produto"/);
  assert.match(catalogSource, /Visibilidade por turno/);
  assert.match(catalogSource, /Item compartilhado em \{selectedIds\.length\} cardápios sem duplicar SKU\./);
  assert.match(catalogSource, /Mantém o cadastro, estoque e histórico do produto existente sem duplicar SKU\./);
  assert.doesNotMatch(catalogSource, /fixed inset-x-0 bottom-0/);
});
