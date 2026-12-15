import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  captureAnalyticsException,
  getAnalyticsHealth,
  identifyOperator,
  initAnalytics,
  isAnalyticsActive,
  resetAnalytics,
  resetAnalyticsRuntimeForTests,
  sanitizePostHogProperties,
  setRestaurantGroup,
  trackAnalyticsEvent,
} from '../src/analytics';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('analytics removes nested secrets and URL query/hash before recording', () => {
  const target: any = globalThis;
  target.__KOMA_ANALYTICS_EVENTS__ = [];
  trackAnalyticsEvent('public_menu_viewed', {
    restaurant_id: 6,
    nested: { token: 'secret', useful: 1, items: [{ email: 'private@example.test', code: 'ok' }] },
    url: 'https://app.example.test/cardapio?token=secret#private',
  } as any);
  const properties = target.__KOMA_ANALYTICS_EVENTS__.at(-1).properties;
  assert.deepEqual(properties.nested, { useful: 1, items: [{ code: 'ok' }] });
  assert.equal(properties.url, 'https://app.example.test/cardapio');
});

test('analytics abstraction initializes safely as no-op when VITE_POSTHOG_PROJECT_TOKEN is absent', async () => {
  const active = await initAnalytics();
  assert.equal(active, false);
  assert.equal(isAnalyticsActive(), false);

  // Calling tracking and identification without token must not throw
  assert.doesNotThrow(() => {
    trackAnalyticsEvent('public_menu_viewed', {
      restaurant_id: 1,
      restaurant_name: 'Bistro Demo',
      categories_count: 3,
      products_count: 10,
      store_status: 'open',
    });
    identifyOperator({ id: 42, role: 'caixa', restaurante_id: 1 });
    setRestaurantGroup(1, { restaurant_id: 1, name: 'Bistro Demo' });
    resetAnalytics();
    captureAnalyticsException(new Error('Simulated test error'));
  });
});

test('analytics abstraction sanitizes and strips all PII fields strictly', () => {
  const globalTarget: any = typeof globalThis !== 'undefined' ? globalThis : window;
  globalTarget.__KOMA_ANALYTICS_EVENTS__ = [];

  // Attempt to pass PII fields (defense-in-depth)
  const payloadWithPii: any = {
    restaurant_id: 1,
    product_id: 'prod-123',
    product_name: 'Suco de Laranja',
    category: 'Bebidas',
    price: 12.5,
    quantity: 2,
    total_price: 25.0,
    options_count: 0,
    // Sensitive PII that must be stripped:
    nome: 'João da Silva',
    customer_name: 'João da Silva',
    telefone: '11999998888',
    phone: '11999998888',
    email: 'joao@example.com',
    cpf: '12345678900',
    endereco: 'Rua das Flores 123',
    token: 'jwt-secret-token',
    password: 'secretpassword',
  };

  trackAnalyticsEvent('public_cart_item_added', payloadWithPii);

  const debugEvents: any[] = globalTarget.__KOMA_ANALYTICS_EVENTS__ || [];
  const recorded = debugEvents.find((e) => e.event === 'public_cart_item_added');

  assert.ok(recorded, 'Evento registrado no buffer de debug');
  assert.equal(recorded.properties.restaurant_id, 1);
  assert.equal(recorded.properties.product_name, 'Suco de Laranja');
  assert.equal(recorded.properties.price, 12.5);

  // Verify all PII fields were stripped
  assert.equal(recorded.properties.nome, undefined);
  assert.equal(recorded.properties.customer_name, undefined);
  assert.equal(recorded.properties.telefone, undefined);
  assert.equal(recorded.properties.phone, undefined);
  assert.equal(recorded.properties.email, undefined);
  assert.equal(recorded.properties.cpf, undefined);
  assert.equal(recorded.properties.endereco, undefined);
  assert.equal(recorded.properties.token, undefined);
  assert.equal(recorded.properties.password, undefined);
});

test('multi-tenant operator identification groups by restaurant without mixing tenants', () => {
  const globalTarget: any = typeof globalThis !== 'undefined' ? globalThis : window;
  globalTarget.__KOMA_ANALYTICS_EVENTS__ = [];

  identifyOperator({
    id: 101,
    role: 'gerente',
    cargo: 'Gerente Geral',
    restaurante_id: 5,
  }, { restaurantName: 'Restaurante Central' });

  const debugEvents: any[] = globalTarget.__KOMA_ANALYTICS_EVENTS__ || [];
  const identifyEvent = debugEvents.find((e) => e.event === '$identify');
  const groupEvent = debugEvents.find((e) => e.event === '$group');

  assert.ok(identifyEvent, 'Operador identificado');
  assert.equal(identifyEvent.properties.distinctId, 'operator_101');
  assert.equal(identifyEvent.properties.role, 'gerente');
  assert.equal(identifyEvent.properties.restaurante_id, 5);

  assert.ok(groupEvent, 'Agrupado pelo tenant do restaurante');
  assert.equal(groupEvent.properties.group_type, 'restaurant');
  assert.equal(groupEvent.properties.group_key, '5');
  assert.equal(groupEvent.properties.restaurant_id, 5);
  assert.equal(groupEvent.properties.restaurant_name, 'Restaurante Central');

  // Ao trocar de operador/tenant ou deslogar, resetAnalytics deve limpar a identidade
  resetAnalytics();
  const resetEvent = debugEvents.find((e) => e.event === '$reset');
  assert.ok(resetEvent, 'Contexto reiniciado após logout');
});

test('public funnel touchpoints are instrumented across cardapio components', () => {
  const cardapioPage = source('../src/cardapio/CardapioPage.tsx');
  const productModal = source('../src/cardapio/components/CardapioProductModal.tsx');
  const cartDrawer = source('../src/cardapio/components/CardapioCartDrawer.tsx');
  const digitalOrder = source('../src/cardapio/components/CardapioDigital.tsx');

  // 1. Visualização do cardápio (public_menu_viewed)
  assert.match(cardapioPage, /trackAnalyticsEvent\(['"]public_menu_viewed['"]/);
  assert.match(cardapioPage, /if \(!background\) \{[\s\S]*trackAnalyticsEvent\(['"]public_menu_viewed['"]/);

  // 2. Visualização do produto (public_product_viewed)
  assert.match(productModal, /trackAnalyticsEvent\(['"]public_product_viewed['"]/);
  assert.match(cardapioPage, /<CardapioProductModal[\s\S]*restaurantId=\{activeBrand\.id\}/);

  // 3. Adição ao carrinho (public_cart_item_added)
  assert.match(cardapioPage, /trackAnalyticsEvent\(['"]public_cart_item_added['"]/);
  assert.match(cardapioPage, /options_count: optionsCount/);

  // 4. Início de checkout (public_checkout_initiated)
  assert.match(cardapioPage, /trackAnalyticsEvent\(['"]public_checkout_initiated['"]/);
  const checkoutCallMatch = cardapioPage.match(/trackAnalyticsEvent\(['"]public_checkout_initiated['"],\s*\{([\s\S]*?)\}\);/);
  assert.ok(checkoutCallMatch, 'Chamada de public_checkout_initiated encontrada');
  const checkoutPayload = checkoutCallMatch[1];
  assert.match(checkoutPayload, /delivery_method:/);
  assert.match(checkoutPayload, /cart_total:/);
  assert.doesNotMatch(checkoutPayload, /customerName/);
  assert.doesNotMatch(checkoutPayload, /customerPhone/);
  assert.doesNotMatch(checkoutPayload, /customerEmail/);
  assert.doesNotMatch(checkoutPayload, /address/);

  // 5. Envio do pedido (public_order_submitted)
  assert.match(digitalOrder, /trackAnalyticsEvent\(['"]public_order_submitted['"]/);
  const orderCallMatch = digitalOrder.match(/trackAnalyticsEvent\(['"]public_order_submitted['"],\s*\{([\s\S]*?)\}\);/);
  assert.ok(orderCallMatch, 'Chamada de public_order_submitted encontrada');
  const orderPayload = orderCallMatch[1];
  assert.match(orderPayload, /comanda_id:/);
  assert.match(orderPayload, /numero_pedido:/);
  assert.doesNotMatch(orderPayload, /cliente_nome/);
  assert.doesNotMatch(orderPayload, /cliente_telefone/);
  assert.doesNotMatch(orderPayload, /endereco_entrega/);
  assert.doesNotMatch(orderPayload, /normalizedName/);
  assert.doesNotMatch(orderPayload, /normalizedPhone/);
  assert.doesNotMatch(orderPayload, /normalizedAddress/);
});

test('react initialization and error tracking are configured cleanly in main and recovery boundary', () => {
  const main = source('../src/main.tsx');
  const recovery = source('../src/components/auth/AppRecoveryBoundary.tsx');
  const posthogConfig = source('../src/analytics/posthog.ts');

  // Session replay disabled
  assert.match(posthogConfig, /disable_session_recording:\s*true/);
  // Honor the legacy Cloudflare spelling until the production variable is renamed.
  assert.match(posthogConfig, /VITE_POSTHOG_HOST\s*\|\|\s*import\.meta\.env\?\.VITE_POSTHOG_HOS/);
  assert.match(posthogConfig, /autocapture:\s*false/);
  assert.match(posthogConfig, /opt_out_useragent_filter:\s*true/);

  // React initialization in main.tsx
  assert.match(main, /initAnalytics\(\)/);
  assert.match(main, /<AnalyticsProvider disabled=\{isPrivateUtilityRoute\}>/);
  assert.match(main, /const isPrivateUtilityRoute = \[.*ANDROID_PRINT_HANDOFF_PATH/);
  assert.match(main, /if \(!isPrivateUtilityRoute\) \{\s*initAnalytics\(\)/);

  // Error tracking in AppRecoveryBoundary
  assert.match(recovery, /captureAnalyticsException\(error,\s*\{\s*source:\s*['"]AppRecoveryBoundary['"]\s*\}\)/);
});


test('operational diagnostics caps the debug buffer and resets navigation on logout', async () => {
  const { trackOperationalAction, trackOperationalScreen } = await import('../src/analytics');
  const target: any = globalThis;
  target.__KOMA_ANALYTICS_EVENTS__ = [];
  trackOperationalScreen('operacao', 'pedidos');
  trackOperationalScreen('operacao', 'pedidos');
  assert.equal(target.__KOMA_ANALYTICS_EVENTS__.length, 1);
  resetAnalytics();
  trackOperationalScreen('operacao', 'pedidos');
  assert.equal(target.__KOMA_ANALYTICS_EVENTS__.filter((e: any) => e.event === 'operational_screen_viewed').length, 2);
  trackOperationalAction('signup_checkout', 'private@example.test');
  assert.equal(target.__KOMA_ANALYTICS_EVENTS__.filter((e: any) => e.event === 'operational_action').length, 0);
  for (let i = 0; i < 120; i++) trackOperationalAction('signup_checkout', 'pix');
  assert.equal(target.__KOMA_ANALYTICS_EVENTS__.length, 100);
});


test('SDK URL metadata never retains public tracking capability tokens', () => {
  const target: any = globalThis;
  target.__KOMA_ANALYTICS_EVENTS__ = [];
  trackAnalyticsEvent('operational_action', {
    action: 'signup_checkout', target: 'pix', outcome: 'requested',
    $current_url: 'https://app.example.test/acompanhar/private-capability?key=secret#fragment',
    $pathname: '/acompanhar/private-capability',
    $referrer: 'https://app.example.test/ativar/private-invitation?token=secret',
  } as any);
  const p=target.__KOMA_ANALYTICS_EVENTS__.at(-1).properties;
  assert.equal(p.$current_url, 'https://app.example.test/acompanhar/:id');
  assert.equal(p.$pathname, '/acompanhar/:id');
  assert.equal(p.$referrer, 'https://app.example.test/ativar/:id');
});


test('SDK envelope preserves only its configured public project key while removing application credentials', () => {
  const properties = sanitizePostHogProperties({
    token: 'application-jwt', access_token: 'secret-jwt', password: 'secret-password',
    customer_phone: 'private-phone', nested: { token: 'private-capability', useful: true },
    request_id: 'req-safe_ID-12', support_code: 'req-safe_ID-',
  }, 'phc_fixture_public_project');
  assert.equal(properties.token, 'phc_fixture_public_project');
  assert.equal(properties.request_id, 'req-safe_ID-12');
  assert.deepEqual(properties.nested, { useful: true });
  assert.equal(properties.access_token, undefined);
  assert.equal(properties.password, undefined);
  assert.equal(properties.customer_phone, undefined);
  assert.equal(JSON.stringify(properties).includes('secret-'), false);
  assert.equal(JSON.stringify(properties).includes('private-'), false);
});

test('web_vitals_metric preserves metric_name across PII sanitization', () => {
  const target: any = globalThis;
  target.__KOMA_ANALYTICS_EVENTS__ = [];
  trackAnalyticsEvent('web_vitals_metric', {
    metric_name: 'LCP',
    value: 1840,
    rating: 'good',
    surface: 'public',
  });
  const recorded = target.__KOMA_ANALYTICS_EVENTS__.at(-1);
  assert.equal(recorded.event, 'web_vitals_metric');
  assert.equal(recorded.properties.metric_name, 'LCP');
  assert.equal(recorded.properties.value, 1840);
  assert.equal(recorded.properties.rating, 'good');
  assert.equal(recorded.properties.surface, 'public');
});

test('analytics scrubs inline PII, tokens, and relative capability paths and bounds pre-init queue', async () => {
  resetAnalyticsRuntimeForTests();
  const target: any = globalThis;
  target.__KOMA_ANALYTICS_EVENTS__ = [];

  for (let i = 0; i < 105; i++) {
    trackAnalyticsEvent('operational_action', {
      action: 'cashier_navigation',
      target: 'pedidos',
      outcome: 'requested',
      whatsapp: '85999990000',
      chave_pix: 'pix-secret-key',
      refresh_token: 'refresh-secret',
      note: 'Cliente João CPF 123.456.789-00 tel (85) 99999-8888 email joao@example.com Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig',
      rel_url: '/aceitar-contrato/secret-contract-token?telefone=85999990000',
    } as any);
  }

  const last = target.__KOMA_ANALYTICS_EVENTS__.at(-1).properties;
  assert.equal(last.whatsapp, undefined);
  assert.equal(last.chave_pix, undefined);
  assert.equal(last.refresh_token, undefined);
  assert.equal(last.rel_url, '/aceitar-contrato/:id');
  assert.equal(last.note.includes('123.456.789-00'), false);
  assert.equal(last.note.includes('99999-8888'), false);
  assert.equal(last.note.includes('joao@example.com'), false);
  assert.equal(last.note.includes('eyJhbGciOiJIUzI1NiJ9'), false);
  assert.match(last.note, /\[CPF_REDACTED\]/);
  assert.match(last.note, /\[TELEFONE_REDACTED\]/);
  assert.match(last.note, /\[EMAIL_REDACTED\]/);
  assert.match(last.note, /Bearer \[TOKEN_REDACTED\]/);

  const preInitHealth = getAnalyticsHealth();
  assert.equal(preInitHealth.status, 'uninitialized');
  assert.equal(preInitHealth.queued_events, 100);
  assert.equal(preInitHealth.dropped_events, 5);

  const active = await initAnalytics();
  assert.equal(active, false);
  const postInitHealth = getAnalyticsHealth();
  assert.equal(postInitHealth.status, 'disabled_unconfigured');
  assert.equal(postInitHealth.reason, 'non_browser_environment');
  assert.equal(postInitHealth.queued_events, 0);

  resetAnalyticsRuntimeForTests();
  const prevWindow = (globalThis as any).window;
  (globalThis as any).window = {};
  try {
    const activeBrowser = await initAnalytics();
    assert.equal(activeBrowser, false);
    const browserHealth = getAnalyticsHealth();
    assert.equal(browserHealth.status, 'disabled_unconfigured');
    assert.equal(browserHealth.reason, 'missing_project_token');
  } finally {
    if (prevWindow === undefined) {
      delete (globalThis as any).window;
    } else {
      (globalThis as any).window = prevWindow;
    }
    resetAnalyticsRuntimeForTests();
  }
});
