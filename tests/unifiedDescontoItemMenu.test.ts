import assert from 'node:assert/strict';
import { register } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { PublicMenuPayload } from '../src/cardapio/publicMenuClient.ts';

register('./helpers/staticAssetsLoader.mjs', import.meta.url);

const { mapPublicMenuBrand } = await import('../src/cardapio/mapPublicMenuBrand.ts');
const { MenuPromotionsShowcase } = await import('../src/cardapio/v2/MenuPromotionsShowcase.tsx');

function buildPayload(overrides: Record<string, unknown> = {}): PublicMenuPayload {
  return {
    restaurante: {
      id: 99,
      slug: 'demo-burger',
      nome: 'Demo Burger',
      aceitando_pedidos: true,
      cor_primaria: '#00b894',
      cor_fundo: '#090a0f',
      ...overrides,
    },
    categorias: [{ id: 'cat-1', nome: 'Lanches' }],
    produtos: [
      {
        id: 'p-1',
        nome: 'X-Burger',
        descricao: 'Pão brioche e carne artesanal',
        preco: 18,
        preco_promocional: 10,
        em_oferta: true,
        oferta_selo: 'Oferta',
        oferta_fim_em: '2099-12-31T23:59:59Z',
        oferta_id: 'promo-1',
        oferta_nome: 'X-Burger em Oferta',
        categoria_id: 'cat-1',
        imagem_url: '',
        grupos_modificadores: [],
      },
      {
        id: 'p-2',
        nome: 'Refrigerante',
        descricao: 'Lata 350ml',
        preco: 8,
        preco_promocional: 5,
        em_oferta: true,
        oferta_selo: 'Oferta',
        oferta_fim_em: '2020-01-01T00:00:00Z',
        oferta_id: 'promo-expired',
        oferta_nome: 'Oferta Expirada',
        categoria_id: 'cat-1',
        imagem_url: '',
        grupos_modificadores: [],
      },
    ],
    promocoes: [],
  } as unknown as PublicMenuPayload;
}

test('mapPublicMenuBrand maps active desconto_item offer fields and drops expired ones', () => {
  const brand = mapPublicMenuBrand(buildPayload());
  const active = brand.products.find((p) => p.id === 'p-1');
  const expired = brand.products.find((p) => p.id === 'p-2');

  assert.ok(active);
  assert.equal(active.price, 18);
  assert.equal(active.promotionalPrice, 10);
  assert.equal(active.em_oferta, true);
  assert.equal(active.oferta_selo, 'Oferta');
  assert.equal(active.oferta_id, 'promo-1');
  assert.equal(active.oferta_fim_em, '2099-12-31T23:59:59Z');

  assert.ok(expired);
  assert.equal(expired.price, 8);
  assert.equal(expired.promotionalPrice, null);
  assert.equal(expired.em_oferta, false);
  assert.equal(expired.oferta_id, null);
});

test('MenuPromotionsShowcase keeps desconto_item clickable for closed-store consultation while combo stays disabled', () => {
  const html = renderToStaticMarkup(
    React.createElement(MenuPromotionsShowcase, {
      orderingEnabled: false,
      closedReason: 'Loja fechada agora.',
      formatPrice: (price: number) => `R$ ${price.toFixed(2).replace('.', ',')}`,
      promotionCatalogProducts: [
        {
          id: 'p-1',
          name: 'X-Burger',
          description: 'Artesanal',
          price: 18,
          promotionalPrice: 10,
          em_oferta: true,
          image: '',
          category: 'Lanches',
        },
        {
          id: 'p-2',
          name: 'Refrigerante',
          description: 'Lata',
          price: 8,
          image: '',
          category: 'Bebidas',
        },
      ],
      promotions: [
        {
          id: 'promo-item',
          nome: 'X-Burger em Oferta',
          descricao: '',
          tipo: 'desconto_item',
          preco: 10,
          componentes: [['p-1']],
          quantidades: [1],
          fim_em: '2099-12-31T23:59:59Z',
        },
        {
          id: 'promo-combo',
          nome: 'Combo Duplo',
          descricao: '',
          tipo: 'combo',
          preco: 22,
          componentes: [['p-1'], ['p-2']],
          quantidades: [1, 1],
        },
      ],
    }),
  );

  // desconto_item card must be enabled (no disabled attribute) and show original strikethrough price
  assert.match(html, /Consultar oferta X-Burger em Oferta por R\$ 10,00/);
  assert.match(html, /Ver detalhes/);
  assert.match(html, /R\$ 18,00/);
  // combo card stays disabled when closed
  assert.match(html, /disabled=""[^>]*aria-label="Combo Duplo por R\$ 22,00/);
  assert.match(html, />Fechado</);
});
