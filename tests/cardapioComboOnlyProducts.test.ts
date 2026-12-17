import { mapPublicMenuBrand } from "../src/cardapio/mapPublicMenuBrand";
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const get = (relativePath: string) => readFileSync(new URL(relativePath, import.meta.url), 'utf8');

test('snapshot mantém itens de promoções fora das categorias avulsas', () => {
  const routes = get('../backend/app/routes/cardapio_digital.py');
  assert.match(routes, /Produto\.somente_promocao\.is_\(False\)/);
  assert.match(routes, /products_regular = \[product for product in produtos if not product\.somente_promocao\]/);
  assert.match(routes, /produtos_promocionais/);
  assert.match(routes, /referenced_special_ids/);
});

test('cardápio só utiliza produtos exclusivos dentro do assistente de promoção', () => {
  const page = get('../src/cardapio/CardapioPage.tsx');
  const brand = mapPublicMenuBrand({
    restaurante: { id: 42 },
    categorias: [],
    produtos: [{ id: 1, nome: 'Produto avulso', preco: 10 }],
    produtos_promocionais: [{ id: 2, nome: 'Item exclusivo', preco: 0 }],
  });
  assert.deepEqual(brand.products.map(product => product.id), ['1']);
  assert.deepEqual(brand.promotionProducts?.map(product => product.id), ['2']);
  assert.match(page, /\.\.\.\(activeBrand\.promotionProducts \|\| \[\]\)/);
});

test('o cadastro permite escolher exclusividade sem criar outro tamanho de quentinha', () => {
  const editor = get('../src/components/caixa/catalog/CashierCatalog.tsx');
  const listing = get('../src/components/cardapio/CardapioProdutosTab.tsx');
  assert.match(editor, /Vender somente em promoções/);
  assert.match(editor, /somente_promocao: prodFormSomentePromocao/);
  assert.match(listing, /Só em promoções/);
});
