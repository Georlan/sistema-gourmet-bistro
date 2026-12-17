import { mapPublicMenuBrand } from "../src/cardapio/mapPublicMenuBrand";
import { register } from 'node:module';
register('./helpers/staticAssetsLoader.mjs', import.meta.url);
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BrandConfig } from '../src/cardapio/CardapioTypes';
const { default: MenuV2Experience } = await import('../src/cardapio/v2/MenuV2Experience');
const { default: CardapioStoreInfoDrawer } = await import('../src/cardapio/components/CardapioStoreInfoDrawer');
const { default: CardapioPaymentSummary, PAYMENT_LABELS } = await import('../src/cardapio/components/CardapioPaymentSummary');

const brand = (extra: Partial<BrandConfig> = {}): BrandConfig => ({
  id: '901', name: 'Loja de teste', slogan: '', logo: '', bannerImage: '', phone: '', address: '',
  colors: { primary: '#00b894', background: '#090a0f' }, categories: [], products: [], ...extra,
});
const render = (view: React.ReactElement) => renderToStaticMarkup(view).replace(/\u00a0/g, ' ');
const renderHome = (testBrand: BrandConfig, onStoreInfoClick = () => {}) =>
  render(createElement(MenuV2Experience, {
    activeBrand: testBrand,
    searchQuery: '',
    setSearchQuery() {},
    selectedCategory: '',
    onSelectCategory() {},
    onSelectProduct() {},
    onFastAdd() {},
    onFastRemove() {},
    getProductCartQuantity: () => 0,
    onCartToggle() {},
    cartCount: 0,
    onStoreInfoClick,
  }));
const renderStoreInfo = (testBrand: BrandConfig) =>
  render(createElement(CardapioStoreInfoDrawer, { brand: testBrand, isOpen: true, onClose() {} }));

test('resumo mostra mínimo configurado e acesso às taxas sem sacola', () => {
  const html = renderHome(brand({ pedidoMinimo: 30 }));
  assert.match(html, /class="km-store-rule[^"]*"[\s\S]*Pedido mínimo[\s\S]*R\$ 30,00/);
  assert.match(html, /Taxas de entrega e horários/);
});

test('delivery pausado anuncia somente retirada e não publica taxas ou mínimo', () => {
  const paused = brand({
    deliveryEnabled: false,
    pedidoMinimo: 30,
    taxaEntregaPadrao: 12,
    tabelaTaxasBairros: [{ bairro: 'Centro', taxa: 5 }],
  });
  const summary = renderHome(paused);
  const details = renderStoreInfo(paused);
  assert.match(summary, /Somente retirada/);
  assert.match(details, /entrega está pausada/);
  assert.doesNotMatch(details, /R\$|Pedido mínimo|Taxa padrão|Taxas por bairro/);
});

test('sem mínimo não anuncia valor inventado ou mínimo zero', () => {
  for (const pedidoMinimo of [undefined, 0]) {
    const html = renderHome(brand({ pedidoMinimo }));
    assert.doesNotMatch(html, /Pedido mínimo|Mín\.|R\$/);
    assert.match(html, /Taxas de entrega/);
  }
});

test('botão de taxas aciona o callback de consulta nas opções da loja', () => {
  const v2Source = readFileSync(new URL('../src/cardapio/v2/MenuV2Experience.tsx', import.meta.url), 'utf8');
  assert.match(v2Source, /onClick=\{onStoreInfoClick\}[^>]*>[\s\S]*Taxas de entrega e horários/);
});

test('consulta mantém bairros gratuitos, valores, nomes longos e limiar da loja', () => {
  const html = renderStoreInfo(brand({
    pedidoMinimo: 30,
    freteGratisValor: 75,
    tabelaTaxasBairros: [{ bairro: 'Centro', taxa: 5 }, { bairro: 'Bairro com nome muito longo', taxa: 0 }],
  }));
  for (const value of ['R$ 30,00', 'R$ 75,00', 'R$ 5,00', 'Bairro com nome muito longo', 'Grátis']) assert.ok(html.includes(value));
  assert.match(html, /break-words/);
});

test('mesmo bairro de outra loja exibe a própria taxa', () => {
  const html = renderStoreInfo(brand({ id: '902', tabelaTaxasBairros: [{ bairro: 'Centro', taxa: 9 }] }));
  assert.match(html, /R\$ 9,00/);
  assert.doesNotMatch(html, /R\$ 5,00/);
});

test('sem tabela informa estimativa existente; sem valor não inventa taxa ou prazo', () => {
  const configured = renderStoreInfo(brand({ taxaEntregaPadrao: 12 }));
  assert.match(configured, /Taxa padrão estimada/);
  assert.match(configured, /R\$ 12,00/);
  const absent = renderStoreInfo(brand());
  assert.match(absent, /Consulte a taxa de entrega na sacola/);
  assert.doesNotMatch(absent, /R\$|minutos|Grátis/);
});

test('modo distância comunica somente a taxa mínima ativa', () => {
  const html = renderStoreInfo(brand({
    tipoTaxaEntrega: 'distancia',
    taxaEntregaPadrao: 7,
    tabelaTaxasBairros: [{ bairro: 'Centro', taxa: 9 }],
    tabelaTaxasKm: [{
      taxa_minima: 5,
      valor_por_km: 1,
      fallback_sem_localizacao: 'minima',
    }],
  }));
  assert.match(html, /Taxa de entrega a partir de/);
  assert.match(html, /R\$ 5,00/);
  const visibleText = html.replace(/<[^>]+>/g, ' ');
  assert.doesNotMatch(visibleText, /km|máximo|Taxa padrão estimada|R\$ 7,00|Taxas por bairro|Centro|R\$ 9,00/);
});

test('revisão apresenta a forma realmente escolhida e momento do pagamento', () => {
  for (const [method, label] of Object.entries(PAYMENT_LABELS)) {
    const html = render(createElement(CardapioPaymentSummary, { method: method as keyof typeof PAYMENT_LABELS, fulfillment: 'delivery' }));
    assert.ok(html.includes(label));
    if (method === 'pix') {
      assert.match(html, /online agora/);
      assert.match(html, /só aparece para o restaurante após a confirmação automática/);
      assert.doesNotMatch(html, /na entrega|Não há cobrança online/);
    } else {
      assert.match(html, /na entrega/);
      assert.match(html, /Não há cobrança online/);
    }
  }
});

test('troco é mostrado como valor entregue, somente para dinheiro', () => {
  const cash = render(createElement(CardapioPaymentSummary, { method: 'dinheiro', fulfillment: 'pickup', changeFor: 100 }));
  assert.match(cash, /Troco para R\$ 100,00/);
  assert.match(cash, /na retirada/);
  const pix = render(createElement(CardapioPaymentSummary, { method: 'pix', fulfillment: 'pickup', changeFor: 100 }));
  assert.doesNotMatch(pix, /Troco|100/);
  const exact = render(createElement(CardapioPaymentSummary, { method: 'dinheiro', fulfillment: 'pickup' }));
  assert.match(exact, /Sem troco solicitado/);
});

test('consulta fica antes dos produtos e usa a loja ativa', () => {
  const page = readFileSync(new URL('../src/cardapio/CardapioPage.tsx', import.meta.url), 'utf8');
  const v2 = readFileSync(new URL('../src/cardapio/v2/MenuV2Experience.tsx', import.meta.url), 'utf8');
  assert.match(page, /onStoreInfoClick=\{handleOpenStoreInfo\}/);
  assert.match(v2, /onClick=\{onStoreInfoClick\}/);
  assert.ok(v2.indexOf('onClick={onStoreInfoClick}') < v2.indexOf('id="catalog-feed"'));
});

test('checkout solicita e valida documento somente para Pix PagBank', () => {
  const cart = readFileSync(new URL('../src/cardapio/components/CardapioCartDrawer.tsx', import.meta.url), 'utf8');
  const payload = { restaurante: { id: 42, documento_pix_obrigatorio: true }, categorias: [], produtos: [] };
  assert.equal(mapPublicMenuBrand(payload).pixPayerDocumentRequired, true);
  assert.equal(mapPublicMenuBrand({...payload, restaurante: {...payload.restaurante, documento_pix_obrigatorio: false}}).pixPayerDocumentRequired, false);
  assert.match(cart, /paymentDetail === "pix" && brandConfig\?\.pixPayerDocumentRequired/);
  assert.match(cart, /isValidCpf\(guestDocument\) \|\| isValidCnpj\(guestDocument\)/);
  assert.match(cart, /id="input-customer-document"/);
  assert.match(cart, /customerDocument: paymentDetail === "pix" && brandConfig\?\.pixPayerDocumentRequired \? guestDocument : undefined/);
});

test('controles de pagamento configurados mantêm seleção e troco acessíveis', () => {
  const cart = readFileSync(new URL('../src/cardapio/components/CardapioCartDrawer.tsx', import.meta.url), 'utf8');
  assert.match(cart, /<CardapioPaymentOptions\s+available=\{availablePayments\}\s+selected=\{paymentDetail\}\s+onSelect=\{selectPayment\}\s+fulfillment=\{deliveryMethod\}/);
  assert.match(cart, /htmlFor="payment-change-for"/);
  assert.match(cart, /id="payment-change-for"/);
  assert.match(cart, /if \(method !== 'dinheiro'\) \{\s*setPrecisaTroco\(false\);\s*setTrocoPara\(""\)/);
  const checkout = readFileSync(new URL('../src/cardapio/components/CardapioDigital.tsx', import.meta.url), 'utf8');
  assert.match(checkout, /method=\{paymentMethodDetail\} fulfillment=\{deliveryMethod\} changeFor=\{trocoPara\}/);
  assert.match(checkout, /forma_pagamento_detalhe: paymentMethodDetail/);
});

test('cabeçalho separa status operacional, modalidades configuradas e regra comercial sem truncar', () => {
  const closedFull = renderHome(brand({
    name: 'Quentinha Caseira da Serra',
    acceptingOrders: false,
    activeOrderTypes: ['delivery', 'retirada'],
    pedidoMinimo: 10,
  }));
  assert.match(closedFull, /km-status-inline km-status-inline--closed[\s\S]*>Fechado</);
  assert.match(closedFull, /class="km-store-modalities"[\s\S]*Entrega[\s\S]*Retirada/);
  assert.match(closedFull, /class="km-store-rule km-tabular"[\s\S]*Pedido mínimo[\s\S]*R\$ 10,00/);

  const openWithDineIn = renderHome(brand({
    acceptingOrders: true,
    activeOrderTypes: ['delivery', 'retirada', 'consumo_local'],
    pedidoMinimo: 25,
  }));
  assert.match(openWithDineIn, /km-status-inline km-status-inline--open[\s\S]*>Aberto</);
  assert.match(openWithDineIn, /Entrega[\s\S]*Retirada[\s\S]*Consumo local/);
  assert.match(openWithDineIn, /Pedido mínimo[\s\S]*R\$ 25,00/);

  const dineInOnly = renderHome(brand({
    deliveryEnabled: false,
    activeOrderTypes: ['consumo_local'],
    pedidoMinimo: 40,
  }));
  assert.match(dineInOnly, /Consumo local/);
  assert.doesNotMatch(dineInOnly, /Entrega|Retirada|km-store-rule|Pedido mínimo|R\$/);

  const pickupOnly = renderHome(brand({
    deliveryEnabled: false,
    activeOrderTypes: ['retirada'],
  }));
  assert.match(pickupOnly, /Somente retirada/);
  assert.doesNotMatch(pickupOnly, /km-store-rule|Pedido mínimo|Entrega/);
});

test('overlays de benefícios e Pix no Cardápio V2 não usam backdrop-blur', () => {
  const benefitsDrawer = readFileSync(new URL('../src/cardapio/components/CardapioBenefitsDrawer.tsx', import.meta.url), 'utf8');
  const page = readFileSync(new URL('../src/cardapio/CardapioPage.tsx', import.meta.url), 'utf8');
  assert.doesNotMatch(benefitsDrawer, /backdrop-blur/);
  assert.doesNotMatch(page, /backdrop-blur/);
});
