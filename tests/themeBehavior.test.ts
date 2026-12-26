import assert from 'node:assert/strict';
import test from 'node:test';

import {
  DEFAULT_KOMA_THEME,
  KOMA_SUPER_ADMIN_THEME_STORAGE_KEY,
  KOMA_THEME_CHANGED_EVENT,
  KOMA_THEME_STORAGE_KEY,
  applyKomaTheme,
  clearMemoryKomaThemeStore,
  isMatchingThemeChangedEvent,
  isMatchingThemeStorageEvent,
  nextKomaTheme,
  persistScopedKomaTheme,
  readScopedKomaTheme,
  resetKomaThemeToNeutral,
  resolveActiveOperationalThemeScope,
  resolveThemeStorageKey,
  type KomaThemeChangedDetail,
  type KomaThemeScope,
} from '../src/config/theme';

function makeMemoryStorage(initial: Record<string, string> = {}) {
  const map = new Map<string, string>(Object.entries(initial));
  return {
    getItem: (key: string) => map.get(key) ?? null,
    setItem: (key: string, value: string) => { map.set(key, value); },
    removeItem: (key: string) => { map.delete(key); },
    snapshot: () => Object.fromEntries(map.entries()),
  };
}

function makeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const body = Buffer.from(JSON.stringify(payload)).toString('base64url');
  return `${header}.${body}.sig`;
}

function withMockDom(fn: (ctx: {
  attributes: Map<string, string>;
  events: Array<{ type: string; detail?: KomaThemeChangedDetail }>;
}) => void): void {
  const attributes = new Map<string, string>();
  const events: Array<{ type: string; detail?: KomaThemeChangedDetail }> = [];
  const previousDocument = (globalThis as any).document;
  const previousWindow = (globalThis as any).window;

  (globalThis as any).document = {
    documentElement: {
      setAttribute: (name: string, value: string) => attributes.set(name, value),
    },
  };
  (globalThis as any).window = {
    dispatchEvent: (event: Event & { detail?: KomaThemeChangedDetail }) => {
      events.push({ type: event.type, detail: event.detail });
      return true;
    },
  };

  try {
    fn({ attributes, events });
  } finally {
    if (previousDocument === undefined) delete (globalThis as any).document;
    else (globalThis as any).document = previousDocument;
    if (previousWindow === undefined) delete (globalThis as any).window;
    else (globalThis as any).window = previousWindow;
    clearMemoryKomaThemeStore();
  }
}

test('resolveThemeStorageKey formats canonical v2 keys and rejects invalid tenant IDs', () => {
  assert.equal(resolveThemeStorageKey({ app: 'caixa', tenantId: 6 }), '@koma:theme:v2:caixa:6');
  assert.equal(resolveThemeStorageKey({ app: 'garcom', tenantId: 6 }), '@koma:theme:v2:garcom:6');
  assert.equal(resolveThemeStorageKey({ app: 'entregador', tenantId: 14 }), '@koma:theme:v2:entregador:14');
  assert.equal(resolveThemeStorageKey({ app: 'smartpos', tenantId: 9 }), '@koma:theme:v2:smartpos:9');
  assert.equal(resolveThemeStorageKey({ app: 'super-admin' }), KOMA_SUPER_ADMIN_THEME_STORAGE_KEY);

  assert.equal(resolveThemeStorageKey(null), null);
  assert.equal(resolveThemeStorageKey(undefined), null);
  assert.equal(resolveThemeStorageKey({ app: 'caixa', tenantId: 0 }), null);
  assert.equal(resolveThemeStorageKey({ app: 'caixa', tenantId: -3 }), null);
  assert.equal(resolveThemeStorageKey({ app: 'caixa', tenantId: 1.5 }), null);
  assert.equal(resolveThemeStorageKey({ app: 'caixa', tenantId: Number.NaN }), null);
});

test('scoped reader ignores legacy @koma:theme and validates canonical values', () => {
  const storage = makeMemoryStorage({
    [KOMA_THEME_STORAGE_KEY]: 'light',
    '@koma:theme:v2:caixa:6': 'light',
    '@koma:theme:v2:caixa:7': 'sepia',
  });

  assert.equal(readScopedKomaTheme({ app: 'caixa', tenantId: 6 }, storage), 'light');
  assert.equal(readScopedKomaTheme({ app: 'caixa', tenantId: 7 }, storage), DEFAULT_KOMA_THEME);
  assert.equal(readScopedKomaTheme({ app: 'caixa', tenantId: 8 }, storage), DEFAULT_KOMA_THEME);
  assert.equal(readScopedKomaTheme({ app: 'garcom', tenantId: 6 }, storage), DEFAULT_KOMA_THEME);
  assert.equal(readScopedKomaTheme(null, storage), DEFAULT_KOMA_THEME);
});

test('persisting a scoped theme isolates tenants and apps and includes storageKey in event detail', () => {
  withMockDom(({ attributes, events }) => {
    const storage = makeMemoryStorage({ [KOMA_THEME_STORAGE_KEY]: 'light' });
    const caixa6: KomaThemeScope = { app: 'caixa', tenantId: 6 };
    const caixa7: KomaThemeScope = { app: 'caixa', tenantId: 7 };
    const garcom6: KomaThemeScope = { app: 'garcom', tenantId: 6 };

    const result = persistScopedKomaTheme(caixa6, 'light', storage);

    assert.equal(result, 'light');
    assert.equal(attributes.get('data-koma-theme'), 'light');
    assert.equal(storage.getItem('@koma:theme:v2:caixa:6'), 'light');
    assert.equal(readScopedKomaTheme(caixa7, storage), 'dark');
    assert.equal(readScopedKomaTheme(garcom6, storage), 'dark');
    assert.equal(events.length, 1);
    assert.equal(events[0].type, KOMA_THEME_CHANGED_EVENT);
    assert.deepEqual(events[0].detail, {
      theme: 'light',
      storageKey: '@koma:theme:v2:caixa:6',
      scope: caixa6,
    });
  });
});

test('pre-login ephemeral theme toggle applies DOM theme without writing to localStorage', () => {
  withMockDom(({ attributes, events }) => {
    const storage = makeMemoryStorage();
    const result = persistScopedKomaTheme(null, 'light', storage);

    assert.equal(result, 'light');
    assert.equal(attributes.get('data-koma-theme'), 'light');
    assert.deepEqual(storage.snapshot(), {});
    assert.equal(events[0].detail?.storageKey, null);
  });
});

test('logout reset restores neutral dark theme without deleting persisted tenant preferences', () => {
  withMockDom(({ attributes, events }) => {
    const storage = makeMemoryStorage();
    persistScopedKomaTheme({ app: 'caixa', tenantId: 6 }, 'light', storage);
    assert.equal(attributes.get('data-koma-theme'), 'light');

    const reset = resetKomaThemeToNeutral();
    assert.equal(reset, 'dark');
    assert.equal(attributes.get('data-koma-theme'), 'dark');
    assert.equal(storage.getItem('@koma:theme:v2:caixa:6'), 'light');
    assert.equal(events[events.length - 1].detail?.storageKey, null);
  });
});

test('cross-tab storage and in-tab changed event filters strictly require matching storageKey', () => {
  const activeKey = '@koma:theme:v2:caixa:6';

  assert.equal(isMatchingThemeStorageEvent({ key: '@koma:theme:v2:caixa:6' }, activeKey), true);
  assert.equal(isMatchingThemeStorageEvent({ key: '@koma:theme:v2:caixa:7' }, activeKey), false);
  assert.equal(isMatchingThemeStorageEvent({ key: '@koma:theme:v2:garcom:6' }, activeKey), false);
  assert.equal(isMatchingThemeStorageEvent({ key: KOMA_THEME_STORAGE_KEY }, activeKey), false);
  assert.equal(isMatchingThemeStorageEvent({ key: null }, activeKey), false);
  assert.equal(isMatchingThemeStorageEvent({ key: '@koma:theme:v2:caixa:6' }, null), false);

  const matchingEvent = new CustomEvent<KomaThemeChangedDetail>(KOMA_THEME_CHANGED_EVENT, {
    detail: { theme: 'light', storageKey: activeKey, scope: { app: 'caixa', tenantId: 6 } },
  });
  const otherTenantEvent = new CustomEvent<KomaThemeChangedDetail>(KOMA_THEME_CHANGED_EVENT, {
    detail: { theme: 'light', storageKey: '@koma:theme:v2:caixa:7', scope: { app: 'caixa', tenantId: 7 } },
  });
  assert.equal(isMatchingThemeChangedEvent(matchingEvent, activeKey), true);
  assert.equal(isMatchingThemeChangedEvent(otherTenantEvent, activeKey), false);
  assert.equal(isMatchingThemeChangedEvent(matchingEvent, null), false);
});

test('resolveActiveOperationalThemeScope derives tenant strictly from authorized session and isolates support mode', () => {
  const futureExp = Math.floor(Date.now() / 1000) + 3600;
  const expiredExp = Math.floor(Date.now() / 1000) - 60;
  const futureMs = Date.now() + 3600_000;

  // Caixa autenticado
  const caixaSession = makeMemoryStorage({
    koma_active_operational_portal: 'caixa',
    koma_caixa_token: 'tok-caixa-6',
    koma_operator_session_caixa: JSON.stringify({
      token: 'tok-caixa-6',
      expiresAt: futureMs,
      user: { id: 'u-1', nome: 'Ana', role: 'admin', restaurante_id: 6 },
    }),
  });
  assert.deepEqual(
    resolveActiveOperationalThemeScope({ pathname: '/', sessionStorage: caixaSession }),
    { app: 'caixa', tenantId: 6 },
  );

  // Modo suporte via koma_support_session isola no escopo super-admin (nunca caixa:6)
  const supportSession = makeMemoryStorage({
    ...caixaSession.snapshot(),
    koma_support_session: JSON.stringify({ restaurante_id: 6 }),
  });
  assert.deepEqual(
    resolveActiveOperationalThemeScope({ pathname: '/', sessionStorage: supportSession }),
    { app: 'super-admin' },
  );

  // Modo suporte via prefixo user.id = support:*
  const supportUserSession = makeMemoryStorage({
    koma_active_operational_portal: 'caixa',
    koma_caixa_token: 'tok-sup',
    koma_operator_session_caixa: JSON.stringify({
      token: 'tok-sup',
      expiresAt: futureMs,
      user: { id: 'support:42', nome: 'Suporte', role: 'admin', restaurante_id: 6 },
    }),
  });
  assert.deepEqual(
    resolveActiveOperationalThemeScope({ pathname: '/', sessionStorage: supportUserSession }),
    { app: 'super-admin' },
  );

  // Logged out tab returns null
  const loggedOutSession = makeMemoryStorage({
    ...caixaSession.snapshot(),
    koma_operational_logged_out: '1',
  });
  assert.equal(resolveActiveOperationalThemeScope({ pathname: '/', sessionStorage: loggedOutSession }), null);

  // Entregador JWT válido e expirado
  const courierValid = makeMemoryStorage({
    koma_entregador_session_token: makeJwt({ restaurante_id: 12, exp: futureExp }),
  });
  const courierExpired = makeMemoryStorage({
    koma_entregador_session_token: makeJwt({ restaurante_id: 12, exp: expiredExp }),
  });
  assert.deepEqual(
    resolveActiveOperationalThemeScope({ pathname: '/entregador', sessionStorage: courierValid }),
    { app: 'entregador', tenantId: 12 },
  );
  assert.equal(resolveActiveOperationalThemeScope({ pathname: '/entregador', sessionStorage: courierExpired }), null);

  // SmartPOS válido
  const smartPosValid = makeMemoryStorage({
    koma_smartpos_session: JSON.stringify({
      token: 'sp-tok',
      expiresAt: futureMs,
      user: { id: 'sp-1', nome: 'POS', role: 'caixa', restaurante_id: 9 },
    }),
  });
  assert.deepEqual(
    resolveActiveOperationalThemeScope({ pathname: '/smartpos', sessionStorage: smartPosValid }),
    { app: 'smartpos', tenantId: 9 },
  );

  // Rota /super-admin
  assert.deepEqual(
    resolveActiveOperationalThemeScope({ pathname: '/super-admin', sessionStorage: makeMemoryStorage() }),
    { app: 'super-admin' },
  );
});

test('blocked localStorage and sessionStorage fall back safely to in-memory tab store without throwing', () => {
  withMockDom(({ attributes }) => {
    const throwingStorage = {
      getItem: () => { throw new Error('SecurityError: storage blocked'); },
      setItem: () => { throw new Error('SecurityError: storage blocked'); },
    };

    assert.equal(resolveActiveOperationalThemeScope({ pathname: '/', sessionStorage: throwingStorage }), null);

    const scope: KomaThemeScope = { app: 'caixa', tenantId: 21 };
    assert.equal(readScopedKomaTheme(scope, throwingStorage), 'dark');
    assert.equal(persistScopedKomaTheme(scope, 'light', throwingStorage), 'light');
    assert.equal(attributes.get('data-koma-theme'), 'light');
    assert.equal(readScopedKomaTheme(scope, throwingStorage), 'light');
  });
});

test('theme application writes the canonical data attribute and toggle remains two-state', () => {
  const attributes = new Map<string, string>();
  const root = {
    setAttribute: (name: string, value: string) => attributes.set(name, value),
  } as unknown as HTMLElement;

  assert.equal(applyKomaTheme('light', root), 'light');
  assert.equal(attributes.get('data-koma-theme'), 'light');
  assert.equal(nextKomaTheme('dark'), 'light');
  assert.equal(nextKomaTheme('light'), 'dark');
});
