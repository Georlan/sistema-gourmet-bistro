import { expect, test, type Page, type Route } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const APP_ORIGIN = `http://127.0.0.1:${process.env.KOMA_E2E_PORT || 4173}`;
const OPERATIONAL_ORIGIN = 'https://app.komafood.com.br';
const API_ORIGIN = 'http://127.0.0.1:8000';

async function installLoginAndCashierRoutes(
  page: Page,
  options: {
    rejectSavedSession?: boolean;
    role?: 'admin' | 'gerente' | 'caixa' | 'garcom';
    entitlements?: Record<string, boolean>;
    onboardingReleaseState?: 'configuring' | 'awaiting_koma' | 'released';
  } = {},
) {
  const role = options.role ?? 'admin';
  const releaseState = options.onboardingReleaseState ?? 'released';
  const entitlements = options.entitlements ?? {
    printing: true,
    kds: true,
    waiter_app: true,
    loyalty: false,
    coupons: false,
    courier_app: false,
    inventory: true,
    advanced_reports: true,
  };

  await page.routeWebSocket(/\/ws\//, socket => { socket.onMessage(() => {}); });
  await page.route('**/*', async (route: Route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === APP_ORIGIN) return route.continue();
    // The production hostname exercises the actual entry-point router, but
    // every navigation and asset is served from the isolated Playwright server.
    if (url.origin === OPERATIONAL_ORIGIN) {
      try {
        const response = await route.fetch({ url: APP_ORIGIN + url.pathname + url.search, maxRedirects: 0 });
        await route.fulfill({ response });
      } catch (error) {
        if (!page.isClosed() && !/Target page, context or browser has been closed|Fetch response has been disposed/.test(String(error))) throw error;
      }
      return;
    }
    if (url.origin !== API_ORIGIN && url.origin !== 'https://sistema-gourmet-bistro-production.up.railway.app') return route.abort();

    const key = `${request.method()} ${url.pathname}`;
    if (key === 'POST /auth/login') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: 'e2e-deep-link-token',
          usuario: { id: `${role}-1`, nome: 'Operador E2E', role, cargo: role, restaurante_id: 99001 },
        }),
      });
      return;
    }

    let body: unknown = {};
    if (['GET /caixa/configuracoes', 'GET /caixa/pagamentos/pendentes'].includes(key) &&
        options.rejectSavedSession &&
        request.headers().authorization !== 'Bearer e2e-deep-link-token') {
      return route.fulfill({ status: 401, json: { detail: 'Sessão expirada' } });
    }
    if (key === 'GET /api/onboarding/status') {
      body = {
        restaurant: { id: '99001', name: 'Restaurante Deep Link', slug: 'rest-dl', plan: 'pro', operationProfile: 'generic' },
        trial: { status: 'active', startsAt: null, endsAt: null, daysRemaining: 7 },
        trialCanStart: false,
        readyForRelease: false,
        onboarding: { mode: 'commercial', releaseState, operationReleased: releaseState === 'released', requiresKomaRelease: releaseState !== 'released' },
        payments: { mercadoPagoConnected: false, pixOnlineAvailable: false },
        counts: { products: 1, activeProducts: 1, orders: 0, tables: 0 },
        operations: { configured: true, ready: true, legacyPolicy: false, orderTypes: ['delivery'], tableMapEnabled: false, serviceChargeEnabled: false, serviceChargePercent: 0, blockers: [] },
        catalogAssistance: null,
        steps: { profile: true, hours: true, catalog: true, operations: true, mercadoPago: false, firstOrder: false },
        progress: { completed: 4, total: 4, percent: 100 },
        readiness: { configurationComplete: true, trialStarted: releaseState === 'released', operationReleased: releaseState === 'released', readyToOperate: true, blockers: [] },
      };
    } else if (key === 'GET /caixa/configuracoes') {
      body = { plano: 'pro', plano_efetivo: 'pro', entitlements, delivery_ativo: true, tipo_taxa_entrega: 'fixa', taxa_entrega_fixa: 5 };
    } else if (key === 'GET /cardapio-digital/config') {
      body = { id: 99001, nome: 'Restaurante Deep Link', slug: 'rest-dl', delivery_ativo: true, tipo_taxa_entrega: 'fixa', taxa_entrega_fixa: 5, horarios_funcionamento: [] };
    } else if (key === 'GET /produtos/catalogo') {
      body = { categorias: [], produtos: [] };
    } else if (key === 'GET /caixa/turno-atual') {
      body = null;
    } else if (key === 'GET /caixa/turno-atual/resumo') {
      body = { total_vendas: 0, comandas_abertas_count: 0 };
    } else if (key === 'GET /api/print-agents/monitor' || key === 'GET /printing/monitors/overview') {
      body = { summary: { online_agents: 0, active_agents: 0, pending: 0, claimed: 0, printing: 0, failed: 0, delayed: 0, ready_printers: 0, printer_ready: false }, agents: [], jobs: [], history_jobs: [], queue_jobs: [] };
    } else if (request.method() === 'GET') {
      body = [];
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });
}

test('authenticated deep link opens Entrega directly and cleans ?go from URL', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);

  await page.goto('/?view=caixa&go=online_entrega');

  const nav = page.getByRole('navigation', { name: 'Telas desta área' });
  await expect(nav.getByRole('button', { name: 'Entrega', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page).not.toHaveURL(/[?&]go=/);
  expect(await page.evaluate(() => sessionStorage.getItem('koma_pending_go'))).toBeNull();
});

test('deep link preserves target across login and lands directly on Entrega', async ({ page }) => {
  await installLoginAndCashierRoutes(page, { role: 'admin', onboardingReleaseState: 'released' });

  await page.goto('/?view=operacional&go=online_entrega');
  await page.getByLabel('E-MAIL').fill('dono@koma.test');
  await page.getByLabel('Senha', { exact: true }).fill('senha-segura');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();

  const nav = page.getByRole('navigation', { name: 'Telas desta área' });
  await expect(nav.getByRole('button', { name: 'Entrega', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page).not.toHaveURL(/[?&]go=/);
});

test('invalid or unentitled deep link fails closed without leaving pending state', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);

  await page.goto('/?view=caixa&go=vendas_novo_pedido');
  const nav = page.getByRole('navigation', { name: 'Telas desta área' });
  await expect(nav.getByRole('button', { name: 'Pedidos', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page).not.toHaveURL(/[?&]go=/);
  await expect(page.getByPlaceholder('Buscar item, descrição ou código')).toHaveCount(0);
});

test('pending onboarding allows the normal online_entrega deep link', async ({ page }) => {
  await installLoginAndCashierRoutes(page, { role: 'admin', onboardingReleaseState: 'configuring' });

  await page.goto('/?view=operacional&go=online_entrega');
  await page.getByLabel('E-MAIL').fill('dono@koma.test');
  await page.getByLabel('Senha', { exact: true }).fill('senha-segura');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();

  const nav = page.getByRole('navigation', { name: 'Telas desta área' });
  await expect(nav.getByRole('button', { name: 'Entrega', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page).not.toHaveURL(/[?&]go=/);
});

test('canonical support link survives server-rejected session and opens Recebimento after login', async ({ page }) => {
  await installLoginAndCashierRoutes(page, { rejectSavedSession: true });
  await page.addInitScript(() => {
    if (sessionStorage.getItem('fixture-dl-initialized')) return;
    sessionStorage.setItem('fixture-dl-initialized', '1');
    sessionStorage.setItem('koma_caixa_token', 'rejected-qa-token');
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', 'admin-1');
    sessionStorage.setItem('koma_caixa_name', 'Administrador QA');
    sessionStorage.setItem('koma_caixa_role', 'admin');
  });

  await page.goto(OPERATIONAL_ORIGIN + '/?go=online_pagamentos');
  await page.getByLabel('E-MAIL').fill('dono@koma.test');
  await page.getByLabel('Senha', { exact: true }).fill('senha-segura');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();

  const nav = page.getByRole('navigation', { name: 'Telas desta área' });
  await expect(nav.getByRole('button', { name: 'Recebimento', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page).not.toHaveURL(/[?&]go=/);
  expect(await page.evaluate(() => sessionStorage.getItem('koma_pending_go'))).toBeNull();
});

const officialTargets = [
  ['online_pagamentos', 'cardapio_digital', 'cardapio_pagamentos'],
  ['config_integracoes', 'impressao_salao', 'integracoes'],
  ['online_entrega', 'cardapio_digital', 'cardapio_entrega'],
  ['online_pedidos', 'cardapio_digital', 'cardapio_pedidos'],
  ['cardapio_produtos', 'cardapio', 'produtos'],
  ['cardapio_complementos', 'cardapio', 'complementos'],
  ['cardapio_promocoes', 'cardapio', 'promocoes'],
  ['config_impressao', 'impressao_salao', 'impressao'],
  ['caixa_turno_atual', 'financeiro', 'turno_atual'],
  ['online_divulgacao', 'cardapio_digital', 'cardapio_qr_links'],
  ['online_perfil', 'cardapio_digital', 'cardapio_perfil'],
  ['config_mesas', 'impressao_salao', 'mesas'],
  ['vendas_pedidos', 'operacao', 'pedidos'],
] as const;

async function loginQa(page: Page) {
  await page.getByLabel('E-MAIL').fill('dono@koma.test');
  await page.getByLabel('Senha', { exact: true }).fill('senha-segura');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
}

for (const [go, tab, subTab] of officialTargets) {
  test(`official link ${go} opens its canonical destination`, async ({ page }) => {
    await installLoginAndCashierRoutes(page);
    await page.goto(`${OPERATIONAL_ORIGIN}/ir/${go}`);
    await expect(page).toHaveURL(`${OPERATIONAL_ORIGIN}/ir/${go}`);
    await loginQa(page);
    await expect.poll(() => page.evaluate(() => [
      sessionStorage.getItem('koma_active_tab'),
      sessionStorage.getItem('koma_active_subtab'),
      sessionStorage.getItem('koma_pending_go'),
    ])).toEqual([tab, subTab, null]);
    await expect(page).toHaveURL(OPERATIONAL_ORIGIN + '/');
    await page.goto(`${OPERATIONAL_ORIGIN}/?go=${go}`);
    await expect.poll(() => page.evaluate(() => [
      sessionStorage.getItem('koma_active_tab'),
      sessionStorage.getItem('koma_active_subtab'),
      sessionStorage.getItem('koma_pending_go'),
    ])).toEqual([tab, subTab, null]);
    await expect(page).toHaveURL(OPERATIONAL_ORIGIN + '/');
    await expect(page.getByLabel('E-MAIL')).toHaveCount(0);
  });
}

test('cold external tab preserves its own destination after reload without sharing browser identity', async ({ page, context }) => {
  await installLoginAndCashierRoutes(page);
  await page.goto(OPERATIONAL_ORIGIN + '/?go=online_entrega');
  await loginQa(page);
  await expect(page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Entrega', exact: true })).toHaveAttribute('aria-current', 'page');
  const external = await context.newPage();
  await installLoginAndCashierRoutes(external);
  await external.goto(OPERATIONAL_ORIGIN + '/?go=online_pagamentos');
  await expect(external.getByLabel('E-MAIL')).toBeVisible();
  await external.reload();
  await loginQa(external);
  await expect(external.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Recebimento', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Entrega', exact: true })).toHaveAttribute('aria-current', 'page');
});

test('a different invalid destination invalidates the old pending intent without external navigation', async ({ page }) => {
  await installLoginAndCashierRoutes(page);
  await page.goto(OPERATIONAL_ORIGIN + '/?go=online_pagamentos');
  await page.goto(OPERATIONAL_ORIGIN + '/?go=nao_existe');
  await loginQa(page);
  await expect(page.getByText('Link de destino inválido ou indisponível.')).toBeVisible();
  // A fresh session now lands on Hoje, not Vendas; an invalid link must not revive the old intent.
  await expect(page.getByRole('region', { name: 'Estado da operação', exact: true })).toBeVisible();
  await expect.poll(() => page.evaluate(() => [
    sessionStorage.getItem('koma_active_tab'),
    sessionStorage.getItem('koma_active_subtab'),
    sessionStorage.getItem('koma_pending_go'),
  ])).toEqual(['inicio', 'resumo', null]);
  await expect(page).toHaveURL(OPERATIONAL_ORIGIN + '/');
});

test('unavailable plan keeps the default area and explains the failed link', async ({ page }) => {
  await installLoginAndCashierRoutes(page, { entitlements: { printing: false } });
  await page.goto(OPERATIONAL_ORIGIN + '/?go=config_impressao');
  await loginQa(page);
  await expect(page.getByText('Esta área não está disponível no plano atual do restaurante.')).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]go=/);
});

test('operational link opens the current shift during preparation', async ({ page }) => {
  await installLoginAndCashierRoutes(page, { onboardingReleaseState: 'configuring' });
  await page.goto(OPERATIONAL_ORIGIN + '/?go=caixa_turno_atual');
  await loginQa(page);
  await expect.poll(() => page.evaluate(() => [
    sessionStorage.getItem('koma_active_tab'),
    sessionStorage.getItem('koma_active_subtab'),
  ])).toEqual(['financeiro', 'turno_atual']);
  await expect(page).not.toHaveURL(/[?&]go=/);
});

test('expired local session opens login and never selects a restaurant from the link', async ({ page }) => {
  await installLoginAndCashierRoutes(page);
  await page.addInitScript(() => {
    if (sessionStorage.getItem('local-expiry-fixture')) return;
    sessionStorage.setItem('local-expiry-fixture', '1');
    const token = 'qa-expired-session';
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_token', token);
    sessionStorage.setItem('koma_operator_session_caixa', JSON.stringify({
      token,
      user: { id: 'qa-expired', nome: 'QA', role: 'admin', restaurante_id: 99002 },
      expiresAt: Date.now() - 60_000,
    }));
  });
  await page.goto(OPERATIONAL_ORIGIN + '/?go=online_pagamentos&restaurante_id=99003');
  const loginRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/auth/login' && request.method() === 'POST');
  await loginQa(page);
  expect((await loginRequest).postDataJSON()).not.toHaveProperty('restaurante_id');
  await expect(page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Recebimento', exact: true })).toHaveAttribute('aria-current', 'page');
  expect(await page.evaluate(() => JSON.parse(sessionStorage.getItem('koma_operator_session_caixa') || '{}').user?.restaurante_id)).toBe(99001);
});

test('worker profile gets a clear denial without mounting the requested Cashier area', async ({ page }) => {
  await installLoginAndCashierRoutes(page, { role: 'garcom' });
  await page.goto(OPERATIONAL_ORIGIN + '/?go=config_integracoes');
  await loginQa(page);
  await expect(page.getByText('Este link abre uma área do Caixa que não está disponível para o seu perfil.')).toBeVisible();
  await expect(page).not.toHaveURL(/[?&]go=/);
  await expect(page.getByRole('button', { name: 'Integrações', exact: true })).toHaveCount(0);
});

test('stable path works without a query, survives login and cannot choose a restaurant', async ({ page }) => {
  await installLoginAndCashierRoutes(page);
  await page.goto(OPERATIONAL_ORIGIN + '/');
  await expect(page.getByText('Seu e-mail da equipe e sua senha.', { exact: true })).toBeVisible();
  await page.goto(OPERATIONAL_ORIGIN + '/ir/online_pagamentos?restaurante_id=99999&go=vendas_pedidos');
  await expect(page).toHaveURL(OPERATIONAL_ORIGIN + '/ir/online_pagamentos');
  await expect(page.getByLabel('E-MAIL')).toBeVisible();
  await expect(page.getByText('Entre com sua conta de trabalho para continuar pelo link.', { exact: true })).toBeVisible();
  await page.reload();
  await expect(page).toHaveURL(OPERATIONAL_ORIGIN + '/ir/online_pagamentos');
  const loginRequest = page.waitForRequest(request => new URL(request.url()).pathname === '/auth/login' && request.method() === 'POST');
  await loginQa(page);
  expect((await loginRequest).postDataJSON()).not.toHaveProperty('restaurante_id');
  const payments = page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Recebimento', exact: true });
  await expect(payments).toHaveAttribute('aria-current', 'page');
  await expect(page).toHaveURL(OPERATIONAL_ORIGIN + '/');
  await page.goto(OPERATIONAL_ORIGIN + '/ir/online_pagamentos');
  await expect(payments).toHaveAttribute('aria-current', 'page');
  await expect(page.getByLabel('E-MAIL')).toHaveCount(0);
});

test('the cashier opens and copies the private preparation menu without exposing it in the panel', async ({ page, context }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: { plano: 'pocket', plano_efetivo: 'pocket', cardapio_teste_disponivel: true },
  }));
  const path = '/c/forno-e2e#qa_token=99001.' + 'a'.repeat(64);
  await page.route('**/api/onboarding/qa-menu', route => {
    expect(route.request().method()).toBe('POST');
    expect(route.request().headers().authorization).toBe('Bearer playwright-e2e-token');
    return route.fulfill({ json: { path, expiresAt: '2099-01-01T00:00:00Z' } });
  });
  await context.route(OPERATIONAL_ORIGIN + '/c/forno-e2e', route => route.fulfill({ body: 'Cardápio privado' }));
  await page.addInitScript(() => {
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async (value: string) => sessionStorage.setItem('test-copied-link', value) },
    });
  });
  await page.goto('/?view=caixa');
  const [menu] = await Promise.all([
    page.waitForEvent('popup'),
    page.getByRole('button', { name: 'Cardápio de teste', exact: true }).click(),
  ]);
  await expect(menu).toHaveURL(OPERATIONAL_ORIGIN + path);
  await menu.close();
  await page.getByRole('button', { name: 'Copiar link privado de teste' }).click();
  await expect.poll(() => page.evaluate(() => sessionStorage.getItem('test-copied-link'))).toBe(OPERATIONAL_ORIGIN + path);
  await expect(page.locator('body')).not.toContainText('qa_token');
});
