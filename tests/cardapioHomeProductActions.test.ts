import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

const v2 = source('../src/cardapio/v2/MenuV2Experience.tsx');
const card = source('../src/cardapio/v2/MenuProductCard.tsx');

test('Hero mais pedido e destaques acionam o mesmo seletor canônico de produto sem roubo de foco', () => {
  assert.match(v2, /variant=\{index \? "highlight" : "hero"\}/);
  assert.match(card, /hero \? `Ver \$\{product\.name\}`/);
  assert.match(card, /onClick=\{\(\) => onSelectProduct\(product\)\}/);
  assert.match(card, /\$\{product\.name\}, \$\{displayPrice\}, ver detalhes/);
  assert.doesNotMatch(v2, /\.focus\(\)/);
  assert.doesNotMatch(card, /\.focus\(\)/);
});

test('cards de destaques e feed da home delegam diretamente ao MenuProductCard canônico', () => {
  assert.match(v2, /<MenuProductCard/);
  assert.match(v2, /onSelectProduct=\{onSelectProduct/);
  assert.match(card, /`product-card-\$\{product\.id\}`/);
  assert.match(card, /`highlight-product-card-\$\{product\.id\}`/);
  assert.match(card, /id=\{cardId\}/);
});
