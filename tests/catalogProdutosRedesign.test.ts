import assert from 'node:assert/strict';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';

import {
  formatLiveMenuNames,
  getProductInitials,
  groupProductsByCategory,
  partitionCategoriesByPopulation,
  sortCatalogProducts,
  splitBRLPrice,
} from '../src/components/cardapio/catalog/catalogProductHelpers';
import { CatalogProductThumbnail } from '../src/components/cardapio/catalog/CatalogProductThumbnail';
import { CatalogInlineUndoBar } from '../src/components/cardapio/catalog/CatalogInlineUndoBar';
import { CatalogScopeHeader } from '../src/components/caixa/catalog/CatalogScopeHeader';
import type { CardapioMenu, Product } from '../src/types';
import type { CatalogCategory } from '../src/catalog/catalog';

const makeProduct = (overrides: Partial<Product> & Pick<Product, 'id' | 'nome'>): Product => ({
  categoria: 'Bebidas',
  categoria_id: 'cat-bebidas',
  preco: 10,
  descricao: '',
  imagem: '',
  ativo: true,
  ...overrides,
});

test('getProductInitials derives clean 1-2 letter uppercase initials ignoring Portuguese connectors', () => {
  assert.equal(getProductInitials('Cajuína 1L'), 'CA');
  assert.equal(getProductInitials('Suco de Laranja Natural'), 'SL');
  assert.equal(getProductInitials('Coca-Cola Zero'), 'CC');
  assert.equal(getProductInitials('Água'), 'ÁG');
  assert.equal(getProductInitials(''), 'PR');
});

test('splitBRLPrice separates currency, integer, and decimals for hierarchical tabular pricing', () => {
  assert.deepEqual(splitBRLPrice(12.5), { currency: 'R$', integer: '12', decimals: ',50' });
  assert.deepEqual(splitBRLPrice(1250), { currency: 'R$', integer: '1.250', decimals: ',00' });
  assert.deepEqual(splitBRLPrice(0), { currency: 'R$', integer: '0', decimals: ',00' });
});

test('partitionCategoriesByPopulation places populated categories first and isolates empty ones', () => {
  const categorias: CatalogCategory[] = [
    { id: 'c1', nome: 'Entradas', destino_impressao: 'COZINHA' },
    { id: 'c2', nome: 'Bebidas', destino_impressao: 'BAR' },
    { id: 'c3', nome: 'Sobremesas', destino_impressao: 'COZINHA' },
  ];
  const stats = new Map([
    ['c1', { total: 0, available: 0, paused: 0 }],
    ['c2', { total: 4, available: 3, paused: 1 }],
    ['c3', { total: 0, available: 0, paused: 0 }],
  ]);

  const { populated, empty } = partitionCategoriesByPopulation(categorias, stats);
  assert.deepEqual(populated.map((c) => c.id), ['c2']);
  assert.deepEqual(empty.map((c) => c.id), ['c1', 'c3']);
});

test('groupProductsByCategory preserves category order and collects uncategorized items', () => {
  const categorias: CatalogCategory[] = [
    { id: 'c-pratos', nome: 'Pratos', destino_impressao: 'COZINHA' },
    { id: 'c-bebidas', nome: 'Bebidas', destino_impressao: 'BAR' },
  ];
  const products = [
    makeProduct({ id: 'p1', nome: 'Cajuína', categoria_id: 'c-bebidas' }),
    makeProduct({ id: 'p2', nome: 'Baião de Dois', categoria_id: 'c-pratos' }),
    makeProduct({ id: 'p3', nome: 'Item Avulso', categoria_id: '' }),
  ];

  const groups = groupProductsByCategory(products, categorias);
  assert.deepEqual(
    groups.map((g) => ({ nome: g.nome, ids: g.products.map((p) => p.id) })),
    [
      { nome: 'Pratos', ids: ['p2'] },
      { nome: 'Bebidas', ids: ['p1'] },
      { nome: 'Sem categoria', ids: ['p3'] },
    ],
  );
});

test('sortCatalogProducts supports default, name, and ascending/descending effective price', () => {
  const pA = makeProduct({ id: 'a', nome: 'Zebra', preco: 30, ordem_exibicao: 1 });
  const pB = makeProduct({ id: 'b', nome: 'Abacaxi', preco: 25, preco_promocional: 15, ordem_exibicao: 2 });
  const pC = makeProduct({ id: 'c', nome: 'Misto', preco: 20, ordem_exibicao: 3 });

  assert.deepEqual(sortCatalogProducts([pC, pB, pA], 'padrao').map((p) => p.id), ['a', 'b', 'c']);
  assert.deepEqual(sortCatalogProducts([pC, pB, pA], 'nome_asc').map((p) => p.id), ['b', 'c', 'a']);
  assert.deepEqual(sortCatalogProducts([pC, pB, pA], 'preco_asc').map((p) => p.id), ['b', 'c', 'a']);
  assert.deepEqual(sortCatalogProducts([pC, pB, pA], 'preco_desc').map((p) => p.id), ['a', 'c', 'b']);
});

test('formatLiveMenuNames returns active menu names in order', () => {
  const menus: CardapioMenu[] = [
    { id: 'm1', nome: 'Meio-Dia', identificador: 'meio-dia', ordem_exibicao: 1 },
    { id: 'm2', nome: 'Noite', identificador: 'noite', ordem_exibicao: 2 },
  ];
  assert.deepEqual(formatLiveMenuNames(menus, ['m2', 'm1']), ['Noite', 'Meio-Dia']);
});

test('CatalogScopeHeader renders products scope with store total referent and truthful shift state', () => {
  const html = renderToStaticMarkup(
    createElement(CatalogScopeHeader, {
      id: 'menu-products-heading',
      variant: 'products',
      menuName: 'Meio-Dia',
      totalInMenu: 18,
      totalInStore: 59,
      sellingCount: 15,
      pausedCount: 3,
      liveMenuNames: ['Meio-Dia'],
      hasMultipleMenus: true,
      shiftState: 'closed',
      onOpenShift: () => {},
    }),
  );

  assert.match(html, /id="menu-products-heading"/);
  assert.match(html, /Editando Meio-Dia/);
  assert.match(html, /18<\/strong> produtos/);
  assert.match(html, /\(59 na loja\)/);
  assert.match(html, /15<\/strong> ativos/);
  assert.match(html, /3<\/strong> pausados/);
  assert.match(html, /Caixa fechado/);
  assert.match(html, /Abrir caixa/);
});

test('CatalogScopeHeader global variant explicitly communicates all-menus scope', () => {
  const html = renderToStaticMarkup(
    createElement(CatalogScopeHeader, {
      variant: 'global',
      liveMenuNames: ['Meio-Dia'],
      shiftState: 'open',
      onNavigateToShift: () => {},
    }),
  );

  assert.match(html, /Vale para todos os cardápios/);
  assert.match(html, /No ar: <strong>Meio-Dia<\/strong>/);
  assert.match(html, /Caixa aberto/);
});

test('CatalogProductThumbnail renders typographic initials fallback without cloche SVG', () => {
  const html = renderToStaticMarkup(
    createElement(CatalogProductThumbnail, {
      src: '',
      name: 'Cajuína 1L',
      size: 'list',
      paused: true,
    }),
  );

  assert.match(html, /data-testid="catalog-product-thumbnail"/);
  assert.match(html, /data-photo-fallback=""/);
  assert.match(html, /koma-catalog-item-thumb--initial/);
  assert.match(html, /koma-catalog-item-thumb--paused/);
  assert.match(html, />CA</);
  assert.doesNotMatch(html, /<svg/);
});

test('CatalogInlineUndoBar renders accessible status message and Desfazer action', () => {
  const html = renderToStaticMarkup(
    createElement(CatalogInlineUndoBar, {
      entry: {
        product: makeProduct({ id: 'p1', nome: 'Cajuína 1L', ativo: false }),
        previousActive: true,
        newActive: false,
        key: 1,
      },
      onUndo: () => {},
      onDismiss: () => {},
    }),
  );

  assert.match(html, /role="status"/);
  assert.match(html, /Cajuína 1L pausado/);
  assert.match(html, /Desfazer/);
});

test('CatalogScopeHeader hides unknown counters before the initial catalog result', () => {
  const html = renderToStaticMarkup(createElement(CatalogScopeHeader, {
    variant: 'products', catalogReady: false, shiftState: 'loading',
  }));
  assert.match(html, /Carregando produtos/);
  assert.doesNotMatch(html, /0<\/strong>/);
});

test('CatalogInlineUndoBar does not promise live sale in an unpublished menu', () => {
  const html = renderToStaticMarkup(createElement(CatalogInlineUndoBar, {
    entry: { product: makeProduct({ id: 'p1', nome: 'Cajuína', ativo: true }), previousActive: false, newActive: true, key: 1 },
    onUndo: () => {}, onDismiss: () => {},
  }));
  assert.match(html, /Cajuína ativado/);
  assert.doesNotMatch(html, /vendendo agora/);
});
