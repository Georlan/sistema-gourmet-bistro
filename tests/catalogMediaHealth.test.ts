import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const productsSource = readFileSync(
  new URL('../src/components/cardapio/CardapioProdutosTab.tsx', import.meta.url),
  'utf8',
);
const catalogSource = readFileSync(
  new URL('../src/components/caixa/catalog/CashierCatalog.tsx', import.meta.url),
  'utf8',
);

test('media health stays inside Produtos instead of creating a duplicate image owner', () => {
  assert.match(productsSource, /aria-label="Filtrar por fotos do produto"/);
  assert.match(productsSource, /'Sem foto'/);
  assert.match(productsSource, /mediaCoverage/);
  assert.match(productsSource, /onEditProduct\(product\)/);

  assert.doesNotMatch(catalogSource, /activeSubTab === 'midias'/);
  assert.doesNotMatch(catalogSource, /MediaManager|ImageManager|Gerenciador de imagens/);
});

test('product media editing now uses one stored photo through the existing product flow', () => {
  assert.match(productsSource, /product\.imagem/);
  assert.match(productsSource, /onClick=\{\(\) => onEditProduct\(product\)\}/);

  assert.match(catalogSource, /type="file"/);
  assert.match(catalogSource, /\['fotos', 'Fotos'\]/);
  assert.equal((catalogSource.match(/type="file"/g) ?? []).length, 1);
  assert.match(catalogSource, /imagens_galeria: \[\]/);
  assert.match(catalogSource, /\/api\/cardapio-digital\/assets\/product\//);
  assert.doesNotMatch(catalogSource, /Foto principal: https:\/\//);
  assert.doesNotMatch(catalogSource, /Segunda foto: https:\/\//);
  assert.doesNotMatch(catalogSource, /Terceira foto: https:\/\//);
});

test('existing catalog controls remain available alongside the condensed media filter', () => {
  for (const expected of [
    'Categorias do cardápio',
    'Filtrar por disponibilidade',
    'Novo produto',
    'Pausar venda',
    'Voltar a vender',
    'koma-catalog-grid',
    'koma-catalog-toolbar-tools',
  ]) {
    assert.ok(productsSource.includes(expected), `missing existing product control: ${expected}`);
  }
});
