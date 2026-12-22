import assert from 'node:assert/strict';
import test from 'node:test';
import { register } from 'node:module';
import React, { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { BrandConfig } from '../src/cardapio/CardapioTypes';
register('./helpers/staticAssetsLoader.mjs', import.meta.url);
Object.defineProperty(globalThis, 'window', { configurable: true, value: { location: { hostname: 'localhost', protocol: 'http:' } } });
const { default: CardapioCartDrawer } = await import('../src/cardapio/components/CardapioCartDrawer');
const { default: CardapioBenefitsDrawer } = await import('../src/cardapio/components/CardapioBenefitsDrawer');

const noop = () => {};
const product = { id: 'test-pudding', name: 'Pudim', price: 8, description: '', image: '', category: 'Sobremesas' };
const brand = (benefits?: BrandConfig['benefits']): BrandConfig => ({
  id: '96571', name: 'Restaurante', slogan: '', logo: '', bannerImage: '', phone: '', address: '',
  categories: [], products: [product], colors: { primary: '#00b894', background: '#090a0f' },
  paymentMethods: [{ type: 'Dinheiro', accepted: [] }], benefits,
});
function cart(benefits?: BrandConfig['benefits'], cashbackBalance = 20) {
  return renderToStaticMarkup(createElement(CardapioCartDrawer, {
    cart: [{ id: 'cart-pudding', product, quantity: 1, selectedOptions: {}, notes: '' }],
    restaurantId: '96571', brandConfig: brand(benefits),
    user: { name: 'Cliente', cashback: cashbackBalance, saldo_cashback: cashbackBalance },
    initialCouponCode: 'PRIVADO', onClose: noop, onUpdateQty: noop, onRemoveItem: noop, onPlaceOrder: noop,
  }));
}

test('checkout omite descontos e saldo legado sem capacidades, inclusive enquanto o contrato está ausente', () => {
  for (const capabilities of [undefined, { coupons: false, loyalty: false, cashback: false }]) {
    const html = cart(capabilities);
    assert.doesNotMatch(html, /cart-discounts|Código do cupom|Saldo de Cashback|Pix é pago agora/);
    assert.match(html, /4\. Como quer pagar/);
    assert.match(html, /3\. Seu contato/);
  }
});

test('checkout distingue cupom de cashback com e sem saldo, mantendo numeração contínua', () => {
  const couponOnly = cart({ coupons: true, loyalty: false, cashback: false }, 0);
  assert.match(couponOnly, /cart-discounts/);
  assert.match(couponOnly, /Código do cupom/);
  assert.doesNotMatch(couponOnly, /Saldo de Cashback/);
  assert.match(couponOnly, /5\. Como quer pagar/);

  const couponAndCashbackZero = cart({ coupons: true, loyalty: true, cashback: true }, 0);
  assert.match(couponAndCashbackZero, /cart-discounts/);
  assert.match(couponAndCashbackZero, /Código do cupom/);
  assert.doesNotMatch(couponAndCashbackZero, /Saldo de Cashback/);
  assert.match(couponAndCashbackZero, /5\. Como quer pagar/);

  const couponAndCashbackPositive = cart({ coupons: true, loyalty: true, cashback: true }, 20);
  assert.match(couponAndCashbackPositive, /cart-discounts/);
  assert.match(couponAndCashbackPositive, /Código do cupom/);
  assert.match(couponAndCashbackPositive, /Saldo de Cashback/);
  assert.match(couponAndCashbackPositive, /5\. Como quer pagar/);

  const cashbackOnlyWithBalance = cart({ coupons: false, loyalty: true, cashback: true }, 20);
  assert.match(cashbackOnlyWithBalance, /cart-discounts/);
  assert.doesNotMatch(cashbackOnlyWithBalance, /Código do cupom/);
  assert.match(cashbackOnlyWithBalance, /Saldo de Cashback/);
  assert.match(cashbackOnlyWithBalance, /5\. Como quer pagar/);

  const cashbackOnlyZeroBalance = cart({ coupons: false, loyalty: true, cashback: true }, 0);
  assert.doesNotMatch(cashbackOnlyZeroBalance, /cart-discounts|Código do cupom|Saldo de Cashback/);
  assert.match(cashbackOnlyZeroBalance, /4\. Como quer pagar/);
});

test('painel de benefícios mostra apenas a modalidade habilitada sem esconder fidelidade quando não há cupom', () => {
  const drawer = (capabilities: BrandConfig['benefits']) => renderToStaticMarkup(createElement(CardapioBenefitsDrawer, {
    restaurantId: '96571', isOpen: true, capabilities, onClose: noop, onAuthClick: noop, onUseCoupon: noop,
  }));
  assert.equal(drawer({ coupons: false, loyalty: false, cashback: false }), '');
  const couponsOnly = drawer({ coupons: true, loyalty: false, cashback: false });
  assert.match(couponsOnly, /Ofertas/);
  assert.doesNotMatch(couponsOnly, />Créditos<|>Pontos</);

  const loyaltyWithoutCoupons = drawer({ coupons: false, loyalty: true, cashback: true });
  assert.doesNotMatch(loyaltyWithoutCoupons, />Ofertas</);
  assert.match(loyaltyWithoutCoupons, /Créditos/);
  assert.match(loyaltyWithoutCoupons, /Pontos/);
});
