import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { EMPTY_DELIVERY_ADDRESS } from '../src/domain/deliveryAddress';

const makeStorage = () => {
  const values = new Map<string, string>();
  return {
    getItem(key: string) {
      return values.has(key) ? values.get(key)! : null;
    },
    setItem(key: string, value: string) {
      values.set(key, String(value));
    },
    removeItem(key: string) {
      values.delete(key);
    },
    clear() {
      values.clear();
    },
  };
};

const installStorage = () => {
  const localStorage = makeStorage();
  const sessionStorage = makeStorage();
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: sessionStorage });
  return { localStorage, sessionStorage };
};

test('guest checkout contact and address persist per restaurant in localStorage and sessionStorage without GPS', async () => {
  const { localStorage, sessionStorage } = installStorage();
  const { saveGuestCheckoutContact } = await import('../src/cardapio/guestCheckoutSession');

  saveGuestCheckoutContact(7, {
    name: 'Cliente QA',
    phone: '(85) 99999-1111',
    email: 'QA@EXAMPLE.COM ',
    address: 'Rua QA, 123',
    deliveryAddress: {
      ...EMPTY_DELIVERY_ADDRESS,
      logradouro: 'Rua QA',
      numero: '123',
      bairro: 'Centro',
      cidade: 'Fortaleza',
      uf: 'CE',
      latitude: -3.73,
      longitude: -38.52,
    },
  });

  const key = 'koma_guest_checkout:7';
  const storedLocal = JSON.parse(localStorage.getItem(key) || '{}');
  const storedSession = JSON.parse(sessionStorage.getItem(key) || '{}');
  assert.deepEqual(storedLocal, storedSession);
  assert.equal(storedLocal.name, 'Cliente QA');
  assert.equal(storedLocal.phone, '85999991111');
  assert.equal(storedLocal.email, 'qa@example.com');
  assert.equal(storedLocal.deliveryAddress.logradouro, 'Rua QA');
  assert.equal(storedLocal.deliveryAddress.numero, '123');
  assert.equal(storedLocal.deliveryAddress.bairro, 'Centro');
  assert.equal(storedLocal.deliveryAddress.latitude, null);
  assert.equal(storedLocal.deliveryAddress.longitude, null);
});

test('guest contact restores across tabs from localStorage and stays isolated by restaurant', async () => {
  const { localStorage, sessionStorage } = installStorage();
  const { saveGuestCheckoutContact, loadGuestCheckoutContact } = await import('../src/cardapio/guestCheckoutSession');

  saveGuestCheckoutContact(11, {
    name: 'Maria Recorrente',
    phone: '85988887777',
    email: '',
    address: 'Rua das Flores, 42',
    deliveryAddress: {
      ...EMPTY_DELIVERY_ADDRESS,
      logradouro: 'Rua das Flores',
      numero: '42',
      bairro: 'Aldeota',
    },
  });

  // Simula nova aba com sessionStorage vazio
  sessionStorage.clear();
  const loaded = loadGuestCheckoutContact(11);
  assert.equal(loaded?.name, 'Maria Recorrente');
  assert.equal(loaded?.phone, '85988887777');
  assert.equal(loaded?.deliveryAddress?.logradouro, 'Rua das Flores');
  assert.equal(loaded?.deliveryAddress?.numero, '42');
  assert.equal(loadGuestCheckoutContact(99), null);
  assert.equal(localStorage.getItem('koma_guest_checkout:11') !== null, true);
});

test('clearing guest checkout contact erases both localStorage and sessionStorage', async () => {
  const { localStorage, sessionStorage } = installStorage();
  const { saveGuestCheckoutContact, clearGuestCheckoutContact, loadGuestCheckoutContact } = await import('../src/cardapio/guestCheckoutSession');
  const key = 'koma_guest_checkout:5';

  saveGuestCheckoutContact(5, {
    name: 'Ana',
    phone: '85999991111',
    email: '',
    address: 'Rua A, 10',
  });
  clearGuestCheckoutContact(5);

  assert.equal(localStorage.getItem(key), null);
  assert.equal(sessionStorage.getItem(key), null);
  assert.equal(loadGuestCheckoutContact(5), null);

  // Simula outra aba com cópia antiga em sessionStorage após limpeza no localStorage
  sessionStorage.setItem(key, JSON.stringify({ name: 'Antigo', phone: '85999991111', email: '', address: '' }));
  assert.equal(loadGuestCheckoutContact(5), null);
  assert.equal(sessionStorage.getItem(key), null);
});

test('cart drawer reads and writes guest data only through guestCheckoutSession helpers', () => {
  const source = readFileSync('src/cardapio/components/CardapioCartDrawer.tsx', 'utf8');
  assert.match(source, /loadGuestCheckoutContact/);
  assert.match(source, /saveGuestCheckoutContact/);
  assert.match(source, /clearGuestCheckoutContact/);
  assert.doesNotMatch(source, /localStorage\./);
  assert.doesNotMatch(source, /koma_guest_checkout/);
});

test('retired 90-day key is purged rather than restored', async () => {
  const { localStorage, sessionStorage } = installStorage();
  const { loadGuestCheckoutContact } = await import('../src/cardapio/guestCheckoutSession');
  localStorage.setItem('koma_remembered_contact:7', JSON.stringify({
    version: 1, expiresAt: Date.now() + 86400000,
    contact: { name: 'Ana', phone: '85999991111' },
  }));
  assert.equal(loadGuestCheckoutContact(7), null);
  assert.equal(localStorage.getItem('koma_remembered_contact:7'), null);
  assert.equal(sessionStorage.getItem('koma_guest_checkout:7'), null);
});

test('blocked browser storage never crashes auth prefill', async () => {
  const blocked = { getItem() { throw new Error('blocked'); }, removeItem() { throw new Error('blocked'); }, setItem() { throw new Error('blocked'); } };
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: blocked });
  Object.defineProperty(globalThis, 'sessionStorage', { configurable: true, value: blocked });
  const { loadGuestCheckoutContact } = await import('../src/cardapio/guestCheckoutSession');
  assert.equal(loadGuestCheckoutContact(7), null);
});
