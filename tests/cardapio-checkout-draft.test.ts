import assert from 'node:assert/strict';
import test from 'node:test';
import { clearCheckoutDraft, loadCheckoutDraft, saveCheckoutDraft } from '../src/cardapio/checkoutDraft';
import { checkoutTotal, cents } from '../src/cardapio/checkoutReview';
import { EMPTY_DELIVERY_ADDRESS } from '../src/domain/deliveryAddress';
import { getDeliveryMinimumRemaining } from '../src/cardapio/deliveryPresentation';

test('rascunho da aba preserva endereço parcial sem GPS e não atravessa conta, prazo ou loja', () => {
  const data = new Map<string, string>();
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: {
    getItem: (key: string) => data.get(key),
    setItem: (key: string, value: string) => data.set(key, value),
    removeItem: (key: string) => data.delete(key),
  }});
  const draft = {
    address: { ...EMPTY_DELIVERY_ADDRESS, logradouro: 'Rua A', referencia: 'Portão azul', latitude: -3.78912, longitude: -38.99127 },
    needsChange: true, changeFor: '50', method: 'dinheiro' as const, coupon: 'TESTE',
  };
  saveCheckoutDraft(901, undefined, draft);
  assert.equal(loadCheckoutDraft(902, undefined), null);
  assert.equal(loadCheckoutDraft(901, 'nova-conta'), null);
  assert.deepEqual(loadCheckoutDraft(901, undefined), { ...draft, address: { ...draft.address, latitude: null, longitude: null } });
  const [key, raw] = [...data.entries()][0];
  assert.doesNotMatch(raw, /78912|99127/);
  data.set(key, JSON.stringify({ ...JSON.parse(raw), saved: 1 }));
  assert.equal(loadCheckoutDraft(901, undefined), null);
  saveCheckoutDraft(901, undefined, draft);
  clearCheckoutDraft(901);
  assert.equal(data.size, 0);
});

test('mínimo considera itens antes do cupom e frete, total e troco coincidem no centavo', () => {
  const config = { pedidoMinimo: 19.9, pedidoMinimoRetirada: false };
  for (const amount of [1989, 1990, 1991]) {
    assert.equal(cents(getDeliveryMinimumRemaining(config, amount / 100, 'delivery')), Math.max(0, 1990 - amount));
    assert.equal(getDeliveryMinimumRemaining(config, amount / 100, 'pickup'), 0);
    assert.equal(cents(checkoutTotal(amount / 100, 4.99, 3, 0.5)), amount + 499 - 300 - 50);
  }
  assert.equal(checkoutTotal(10.1, 0.2, 0, 0), 10.3);
  assert.equal(checkoutTotal(0.1, 0.2, 0, 0), 0.3);
});

test('aba ausente ao trocar dados descarta o rascunho de convidado apenas da loja afetada', async () => {
  const { clearGuestCheckoutContact } = await import('../src/cardapio/guestCheckoutSession');
  const storage = () => {
    const data = new Map<string, string>();
    return {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
      removeItem: (key: string) => data.delete(key),
    };
  };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: storage() });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: storage() });
  const draft = {
    address: { ...EMPTY_DELIVERY_ADDRESS, logradouro: 'Rua A' },
    method: null, needsChange: false, changeFor: '', coupon: '',
  };
  saveCheckoutDraft(901, undefined, draft);
  saveCheckoutDraft(902, undefined, draft);
  clearGuestCheckoutContact(901);
  assert.equal(loadCheckoutDraft(901, undefined), null);
  assert.equal(loadCheckoutDraft(902, undefined)?.address.logradouro, 'Rua A');
  saveCheckoutDraft(901, undefined, draft);
  assert.equal(loadCheckoutDraft(901, undefined)?.address.logradouro, 'Rua A');
});
