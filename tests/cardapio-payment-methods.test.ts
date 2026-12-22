import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { register } from 'node:module';
import test from 'node:test';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BrandConfig } from '../src/cardapio/CardapioTypes';
import {
  getAvailablePaymentMethods,
  getCheckoutPaymentMethods,
  getPaymentResetReason,
  getPaymentSelectionError,
  getPaymentUnavailableReason,
  resolvePaymentSelection,
  PAYMENT_ONLINE_ONLY_DISABLED_MESSAGE,
  PAYMENT_RESELECT_MESSAGE,
  PAYMENT_RESTAURANT_CHANGED_MESSAGE,
  PAYMENT_UNAVAILABLE_MESSAGE,
  type PaymentMethod,
} from '../src/cardapio/paymentMethods';
import CardapioPaymentOptions from '../src/cardapio/components/CardapioPaymentOptions';
import CardapioPaymentSummary from '../src/cardapio/components/CardapioPaymentSummary';
register('./helpers/staticAssetsLoader.mjs', import.meta.url);
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: { location: { hostname: 'localhost', protocol: 'http:' } },
});
const { default: CardapioCartDrawer, isValidPixPayerEmail } = await import('../src/cardapio/components/CardapioCartDrawer');
const { default: CardapioDigital } = await import('../src/cardapio/components/CardapioDigital');

const groups = (...names: string[]) => names.map(type => ({ type, accepted: [] }));
const brand = (names: string[]): BrandConfig => ({
  id: '901', name: 'Loja de teste', slogan: '', logo: '', bannerImage: '', phone: '', address: '',
  colors: { primary: '#00b894', background: '#090a0f' }, categories: [], products: [], paymentMethods: groups(...names),
});
const cart = [{ id: 'local-1', product: { id: 'p1', name: 'Lanche', price: 25, description: '', category: 'Lanches', image: '' }, quantity: 1, selectedOptions: {}, notes: '' }];
const renderCart = (names: string[]) => renderToStaticMarkup(createElement(CardapioCartDrawer, {
  restaurantId: '901', brandConfig: brand(names), cart, user: null,
  onClose() {}, onUpdateQty() {}, onRemoveItem() {}, onPlaceOrder() {},
}));
const renderReview = (names: string[], method?: PaymentMethod, trocoPara?: number) => renderToStaticMarkup(createElement(CardapioDigital, {
  activeBrand: brand(names), cart, deliveryFee: 0, deliveryMethod: 'pickup', address: '', customerName: 'Teste local', customerPhone: '00000000000',
  paymentMethodDetail: method, trocoPara, onClose() {}, onOrderSuccess() {},
}));

test('Pix valida o contrato de e-mail da API Order antes de enviar a sacola', () => {
  for (const email of ['comprador@email.com', ' Ana+Teste@exemplo.com.br ', 'a@b.co', 'a@usp.br']) {
    assert.equal(isValidPixPayerEmail(email), true, email);
  }
  for (const email of ['a@b.c', 'user@example.c', 'sem-arroba', 'x @exemplo.com', 'a'.repeat(250) + '@x.co']) {
    assert.equal(isValidPixPayerEmail(email), false, email.slice(0, 30));
  }
});

test('sacola abre sem pagamento escolhido mesmo com Pix único; regra de e-mail do Pix permanece preservada', () => {
  for (const direct of [true, false, undefined] as const) {
    const html = renderToStaticMarkup(createElement(CardapioCartDrawer, {
      restaurantId: '901', brandConfig: { ...brand(['Pix']), pixDirect: direct }, cart, user: null,
      onClose() {}, onUpdateQty() {}, onRemoveItem() {}, onPlaceOrder() {},
    }));
    assert.match(html, /id="payment-option-pix"[^>]*aria-pressed="false"/);
    assert.doesNotMatch(html, /E-mail para o Pix/);
  }
  const drawerSource = readFileSync(new URL('../src/cardapio/components/CardapioCartDrawer.tsx', import.meta.url), 'utf8');
  assert.match(drawerSource, /paymentDetail === "pix" && brandConfig\?\.pixDirect !== true/);
});

test('normaliza quatro formas cadastradas, acentos, caixa, espaços e códigos legados', () => {
  assert.deepEqual(getAvailablePaymentMethods(groups(' Pix ', 'DINHEIRO', 'Cartão de Crédito', 'Cartão de Débito')), ['pix', 'dinheiro', 'cartao_credito', 'cartao_debito']);
  assert.deepEqual(getAvailablePaymentMethods(groups('CREDITO', 'Débito', 'cartao_credito', 'Cartao de debito', ' cartao   debito ')), ['cartao_credito', 'cartao_debito']);
});

test('não inventa pagamento para cadastro vazio, genérico ou desconhecido', () => {
  assert.deepEqual(getAvailablePaymentMethods(), []);
  assert.deepEqual(getAvailablePaymentMethods([]), []);
  assert.deepEqual(getAvailablePaymentMethods(groups('Cartão', 'Voucher', 'Pix online', 'Não aceita dinheiro', 'constructor', '__proto__')), []);
  assert.deepEqual(getAvailablePaymentMethods(groups('Voucher', 'Pix')), ['pix']);
});

test('Pix depende da cobrança online, mas cartões físicos continuam disponíveis', () => {
  const configured = groups('Pix', 'Dinheiro', 'Cartão de Crédito', 'Cartão de Débito');
  assert.deepEqual(
    getCheckoutPaymentMethods(configured, false),
    ['dinheiro', 'cartao_credito', 'cartao_debito'],
  );
  assert.deepEqual(
    getCheckoutPaymentMethods(configured, true),
    ['pix', 'dinheiro', 'cartao_credito', 'cartao_debito'],
  );
});

test('somente as formas de cada loja são oferecidas, sem fallback de outra loja', () => {
  const a = getAvailablePaymentMethods(groups('Pix', 'Dinheiro'));
  const b = getAvailablePaymentMethods(groups('Cartão de débito'));
  assert.deepEqual(a, ['pix', 'dinheiro']);
  assert.deepEqual(b, ['cartao_debito']);
  assert.equal(resolvePaymentSelection({ restaurantId: '901', method: 'pix' }, 902, a), null);
  assert.equal(resolvePaymentSelection({ restaurantId: '901', method: 'pix' }, 901, b), null);
  assert.equal(resolvePaymentSelection({ restaurantId: '902', method: 'cartao_debito' }, 902, b), 'cartao_debito');
});

test('remoção da escolha, troca de loja e ausência de configuração explicam o motivo claramente', () => {
  assert.equal(getPaymentSelectionError('pix', []), PAYMENT_UNAVAILABLE_MESSAGE);
  assert.equal(getPaymentSelectionError(undefined, ['cartao_debito']), PAYMENT_RESELECT_MESSAGE);
  assert.equal(getPaymentSelectionError('dinheiro', ['pix']), PAYMENT_RESELECT_MESSAGE);
  assert.equal(getPaymentSelectionError('cartao_debito', ['cartao_debito']), null);

  assert.equal(getPaymentUnavailableReason([], true), PAYMENT_UNAVAILABLE_MESSAGE);
  assert.equal(getPaymentUnavailableReason(groups('Pix'), false), PAYMENT_ONLINE_ONLY_DISABLED_MESSAGE);
  assert.equal(getPaymentResetReason({ restaurantId: '901', method: null }, 902, ['pix']), null);
  assert.equal(getPaymentResetReason({ restaurantId: '901', method: 'pix' }, 902, ['pix']), PAYMENT_RESTAURANT_CHANGED_MESSAGE);
  assert.match(
    getPaymentResetReason({ restaurantId: '901', method: 'pix' }, 901, ['dinheiro']) || '',
    /Pix não está mais disponível/,
  );
  assert.equal(getPaymentResetReason({ restaurantId: '901', method: 'dinheiro' }, 901, ['dinheiro']), null);
});

test('opções distinguem crédito, débito e momento de pagar, com seleção acessível', () => {
  const available: PaymentMethod[] = ['pix', 'dinheiro', 'cartao_credito', 'cartao_debito'];
  const html = renderToStaticMarkup(createElement(CardapioPaymentOptions, {
    available, selected: 'cartao_debito', fulfillment: 'delivery', onSelect() {},
  }));
  assert.deepEqual(
    Array.from(html.matchAll(/aria-pressed="(true|false)" aria-label="([^"]+)"/g), match => match.slice(1)),
    [['false', 'Pix'], ['false', 'Dinheiro'], ['false', 'Cartão de crédito'], ['true', 'Cartão de débito']],
  );
  assert.match(html, /Pague agora/);
  assert.equal((html.match(/Na entrega/g) || []).length, 3);
  assert.match(html, /grid-cols-2/);
});

test('sacola de loja com método único não pré-seleciona nem oferece opções ausentes', () => {
  const html = renderCart(['Cartão de débito']);
  assert.match(html, /id="payment-option-cartao_debito"[^>]*aria-pressed="false"/);
  assert.doesNotMatch(html, />Pix<|>Dinheiro<|>Cartão de crédito<|Precisa de troco/);
});

test('sacola mantém cartão físico desmarcado quando a conta de pagamento online está desligada', () => {
  const physicalCardBrand = { ...brand(['Pix', 'Cartão de débito']), onlinePaymentEnabled: false };
  const html = renderToStaticMarkup(createElement(CardapioCartDrawer, {
    restaurantId: '901', brandConfig: physicalCardBrand, cart, user: null,
    onClose() {}, onUpdateQty() {}, onRemoveItem() {}, onPlaceOrder() {},
  }));
  assert.match(html, /id="payment-option-cartao_debito"[^>]*aria-pressed="false"/);
  assert.doesNotMatch(html, />Pix</);
});

test('sacola com dinheiro como primeira opção não pré-seleciona e loja vazia bloqueia revisão com motivo', () => {
  const cashFirstHtml = renderCart(['Dinheiro', 'Pix']);
  assert.match(cashFirstHtml, /id="payment-option-dinheiro"[^>]*aria-pressed="false"/);
  assert.match(cashFirstHtml, /id="payment-option-pix"[^>]*aria-pressed="false"/);
  assert.doesNotMatch(cashFirstHtml, /Precisa de troco/);
  for (const names of [[], ['Voucher']]) {
    const html = renderCart(names);
    assert.ok(html.includes(PAYMENT_UNAVAILABLE_MESSAGE));
    assert.match(html, /<button[^>]*disabled=""[^>]*id="btn-confirm-order"/);
    assert.doesNotMatch(html, />Pix<|>Dinheiro<|>Cartão de crédito<|>Cartão de débito</);
  }
});

test('stepper destaca apenas o passo atual e nunca marca etapas futuras como concluídas mesmo para cliente identificado', () => {
  const html = renderToStaticMarkup(createElement(CardapioCartDrawer, {
    restaurantId: '901',
    brandConfig: brand(['Dinheiro', 'Pix']),
    cart,
    user: { id: 'u1', name: 'Cliente Identificado', phone: '85999998888', email: 'cliente@exemplo.com' },
    onClose() {}, onUpdateQty() {}, onRemoveItem() {}, onPlaceOrder() {},
  }));
  assert.match(html, /aria-current="step"[^>]*data-step-id="items"[^>]*data-step-state="current"/);
  assert.match(html, /data-step-id="delivery"[^>]*data-step-state="upcoming"/);
  assert.match(html, /data-step-id="payment"[^>]*data-step-state="upcoming"/);
  assert.match(html, /data-step-id="contact"[^>]*data-step-state="upcoming"/);
  assert.doesNotMatch(html, /data-step-state="done"/);
  assert.doesNotMatch(html, /data-step-state="pending"/);
});

test('consumo local descreve pagamento presencial sem chamar de retirada', () => {
  const html = renderToStaticMarkup(createElement(CardapioPaymentSummary, {
    method: 'dinheiro',
    fulfillment: 'dine_in',
  }));
  assert.match(html, /no atendimento/);
  assert.doesNotMatch(html, /na retirada|na entrega/);
});

test('revisão aceita débito configurado e não mostra troco indevido', () => {
  const html = renderReview(['Cartão de débito'], 'cartao_debito', 100);
  assert.match(html, /Cartão de débito/);
  assert.doesNotMatch(html, /Troco para|Confira o pagamento|<button[^>]*disabled=""[^>]*id="btn-place-order-final"/);
});

test('revisão não anuncia Pix quando a cobrança online está desativada', () => {
  const offlineBrand = { ...brand(['Pix', 'Cartão de crédito']), onlinePaymentEnabled: false };
  const html = renderToStaticMarkup(createElement(CardapioDigital, {
    activeBrand: offlineBrand, cart, deliveryFee: 0, deliveryMethod: 'pickup', address: '', customerName: 'Teste local', customerPhone: '00000000000',
    paymentMethodDetail: 'cartao_credito', onClose() {}, onOrderSuccess() {},
  }));
  assert.match(html, /Pagamento escolhido/);
  assert.match(html, /Cartão de crédito/);
  assert.doesNotMatch(html, />Pix</);
});

test('revisão bloqueia forma removida, ausente ou não cadastrada em vez de assumir Pix', () => {
  for (const [names, method] of [[['Dinheiro'], 'pix'], [[], 'pix'], [['Pix'], undefined]] as [string[], PaymentMethod | undefined][]) {
    const html = renderReview(names, method);
    assert.match(html, /role="alert"/);
    assert.match(html, /<button[^>]*disabled=""[^>]*id="btn-place-order-final"/);
    assert.doesNotMatch(html, /Pagamento escolhido/);
  }
});

test('proteções ficam antes dos callbacks/envio e troco é exclusivo de dinheiro', () => {
  const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
  const drawer = source('../src/cardapio/components/CardapioCartDrawer.tsx');
  const review = source('../src/cardapio/components/CardapioDigital.tsx');
  assert.ok(drawer.indexOf('if (paymentError || !paymentDetail)') < drawer.indexOf('onPlaceOrder({'));
  assert.ok(review.indexOf('if (paymentError)') < review.indexOf('const response = await fetch'));
  assert.match(drawer, /trocoPara: paymentDetail === "dinheiro" && precisaTroco/);
  assert.match(review, /troco_para: paymentMethodDetail === "dinheiro" \? trocoPara : undefined/);
});

test('somente dinheiro no checkout sem pagamento online não oferece Pix, cartão ou Mercado Pago', () => {
  const html = renderCart(['Dinheiro']);
  assert.match(html, />Dinheiro</);
  assert.doesNotMatch(html, />Pix<|>Cartão de crédito<|>Cartão de débito<|Mercado Pago/);
  assert.deepEqual(getCheckoutPaymentMethods(groups('Dinheiro'), false), ['dinheiro']);
});
