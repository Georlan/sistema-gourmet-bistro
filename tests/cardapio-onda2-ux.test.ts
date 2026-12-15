import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BrandConfig } from '../src/cardapio/CardapioTypes';

register('./helpers/staticAssetsLoader.mjs', import.meta.url);

Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    location: { hostname: 'localhost', protocol: 'http:', search: '' },
    addEventListener() {},
    removeEventListener() {},
    matchMedia: () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
    }),
  },
});

const { default: CardapioCartDrawer } = await import('../src/cardapio/components/CardapioCartDrawer');
const { default: MenuV2Experience } = await import('../src/cardapio/v2/MenuV2Experience');

const sampleBrand: BrandConfig = {
  id: '42',
  name: 'Sabor da Serra',
  slogan: 'Marmitas artesanais',
  logo: '',
  bannerImage: '',
  phone: '85999999999',
  address: 'Rua das Flores, 240',
  colors: { primary: '#05c49d', background: '#0a100d' },
  categories: ['Marmitas', 'Bebidas'],
  deliveryEnabled: true,
  activeOrderTypes: ['delivery', 'retirada'],
  pedidoMinimo: 40,
  pedidoMinimoRetirada: false,
  taxaEntregaPadrao: 7,
  storeStatus: 'open',
  acceptingOrders: true,
  paymentMethods: [
    { type: 'Pix', accepted: [] },
    { type: 'Dinheiro', accepted: [] },
  ],
  products: [
    {
      id: 'm1',
      name: 'Marmita M',
      description: 'Arroz, feijão e proteínas.',
      price: 28,
      category: 'Marmitas',
      image: '',
      marmitaria: true,
      destaque: true,
      isAvailable: true,
      modifierGroups: [
        {
          id: 'prot',
          name: 'Proteínas',
          type: 'obrigatorio',
          minSelection: 1,
          maxSelection: 2,
          selectionMode: 'tipos',
          options: [{ id: 'frango', name: 'Frango', extraPrice: 0, active: true }],
        },
      ],
    },
    {
      id: 'b1',
      name: 'Água 500ml',
      description: 'Sem gás',
      price: 5,
      category: 'Bebidas',
      image: '',
      isAvailable: true,
    },
  ],
};

test('CardapioCartDrawer: exibe Adicionar mais itens, Retirar no balcão no mínimo e edição clara', () => {
  const html = renderToStaticMarkup(
    createElement(CardapioCartDrawer, {
      cart: [
        {
          id: 'm1-frango-',
          product: sampleBrand.products[0],
          quantity: 1,
          selectedOptions: { prot: [{ id: 'frango', name: 'Frango', extraPrice: 0 }] },
          notes: '',
        },
        {
          id: 'b1--',
          product: sampleBrand.products[1],
          quantity: 1,
          selectedOptions: {},
          notes: '',
        },
      ],
      restaurantId: '42',
      brandConfig: sampleBrand,
      allProducts: sampleBrand.products,
      initialFulfillment: 'delivery',
      user: null,
      onClose() {},
      onUpdateQty() {},
      onRemoveItem() {},
      onEditItem() {},
      onComposeAnother() {},
      onPlaceOrder() {},
    }),
  );

  assert.match(html, /Adicionar mais itens/);
  assert.match(html, /Editar montagem/);
  assert.match(html, /Adicionar observação/);
  assert.match(html, /Retirar no balcão/);
  assert.match(html, /Pedido mínimo:/);
  assert.match(html, /Faltam.*7,00.*para entrega · Adicionar itens/);
});

test('CardapioCartDrawer: quando fechado, preserva itens e informa próxima janela de abertura', () => {
  const html = renderToStaticMarkup(
    createElement(CardapioCartDrawer, {
      cart: [
        {
          id: 'm1-frango-',
          product: sampleBrand.products[0],
          quantity: 1,
          selectedOptions: { prot: [{ id: 'frango', name: 'Frango', extraPrice: 0 }] },
          notes: '',
        },
      ],
      restaurantId: '42',
      brandConfig: { ...sampleBrand, storeStatus: 'closed', acceptingOrders: false, nextOpeningLabel: 'amanhã às 11:00' },
      allProducts: sampleBrand.products,
      user: null,
      orderingEnabled: false,
      orderingMessage: 'Voltamos no próximo turno.',
      nextOpeningLabel: 'amanhã às 11:00',
      availabilitySource: 'schedule',
      onClose() {},
      onUpdateQty() {},
      onRemoveItem() {},
      onPlaceOrder() {},
    }),
  );

  assert.match(html, /Fechado no momento/);
  assert.match(html, /Abre amanhã às 11:00/);
  assert.match(html, /Seus itens montados continuam salvos na sacola/);
  assert.match(html, /Marmita M/);
});

test('MenuV2Experience: corrige plural de Destaques (1 item) e informa sacola salva quando fechado', () => {
  const html = renderToStaticMarkup(
    createElement(MenuV2Experience, {
      activeBrand: {
        ...sampleBrand,
        products: [sampleBrand.products[0]],
        storeStatus: 'closed',
        acceptingOrders: false,
        availabilitySource: 'schedule',
        nextOpeningLabel: 'às 18:00',
      },
      searchQuery: '',
      setSearchQuery() {},
      selectedCategory: '',
      onSelectCategory() {},
      onSelectProduct() {},
      onFastAdd() {},
      onFastRemove() {},
      getProductCartQuantity: () => 0,
      onCartToggle() {},
      cartCount: 1,
      cartTotal: 28,
      onStoreInfoClick() {},
    }),
  );

  assert.match(html, /1 item<\/span>/);
  assert.doesNotMatch(html, /1 itens/);
  assert.match(html, /Sua sacola continua salva/);
  assert.match(html, /Abre às 18:00/);
});

test('CardapioPage e CardapioProductModal mantem protecao de ordem e transparencia de indisponibilidade', () => {
  const pageSrc = readFileSync(new URL('../src/cardapio/CardapioPage.tsx', import.meta.url), 'utf8');
  const modalSrc = readFileSync(new URL('../src/cardapio/components/CardapioProductModal.tsx', import.meta.url), 'utf8');

  assert.match(pageSrc, /loadRequestSeqRef/);
  assert.match(pageSrc, /if \(requestSeq !== loadRequestSeqRef\.current\) return;/);
  assert.match(pageSrc, /nextOpeningLabel=\{activeBrand\.nextOpeningLabel\}/);
  assert.match(modalSrc, /!orderingEnabled && !compositionStep/);
  assert.match(modalSrc, /Esgotado/);
});
