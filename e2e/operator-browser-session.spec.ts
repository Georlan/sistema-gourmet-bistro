import { chromium, expect, test, type Page, type Route } from '@playwright/test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { forwardOperatorBrowser } from '../functions/operator-browser-gateway.mjs';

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
    if (url.origin === OPERATIONAL_ORIGIN && url.pathname.startsWith('/api/operator-browser/')) {
      const response = await forwardOperatorBrowser(new Request(request.url(), {
        method: request.method(), headers: { ...await request.allHeaders(), 'cf-connecting-ip': '192.0.2.20' }, body: request.postDataBuffer(),
      }), {
        enabled: true, appOrigin: OPERATIONAL_ORIGIN, apiOrigin: 'http://127.0.0.1:8394',
        edgeKey: process.env.KOMA_BROWSER_SESSION_EDGE_KEY,
      });
      const headers = Object.fromEntries(response.headers);
      return route.fulfill({ status: response.status, headers, body: Buffer.from(await response.arrayBuffer()) });
    }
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
    if (key === 'GET /api/onboarding/status') {
      if (options.rejectSavedSession && request.headers().authorization !== 'Bearer e2e-deep-link-token') {
        return route.fulfill({ status: 401, json: { detail: 'Sessão expirada' } });
      }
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


test.skip(process.env.KOMA_OPERATOR_BROWSER_TEST !== '1', 'requires explicitly isolated PG17 and edge QA');
const support = OPERATIONAL_ORIGIN + '/ir/online_pagamentos';

test('falha na retomada opcional mantém o login normal e o link de suporte', async ({ page }) => {
  await installLoginAndCashierRoutes(page);
  let resumeAttempts = 0;
  await page.route(`${OPERATIONAL_ORIGIN}/api/operator-browser/resume`, async route => {
    resumeAttempts += 1;
    await route.abort('timedout');
  });
  await page.goto(support);

  await expect(page.getByRole('heading', { name: 'Acesso da equipe' })).toBeVisible();
  expect(resumeAttempts).toBe(1);
  await expect(page.getByRole('alert')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Entrar', exact: true })).toBeEnabled();
  await expect(page.getByText('Entre com sua conta de trabalho para continuar pelo link.')).toBeVisible();
  await expect(page).toHaveURL(support);
  await page.getByLabel('E-mail', { exact: true }).fill('operador@example.test');
  await page.getByLabel('Senha', { exact: true }).fill('browser-only-qa');
  const normalLogin = page.waitForResponse(response => new URL(response.url()).pathname === '/auth/login');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  expect((await normalLogin).status()).toBe(200);
  await expectPayments(page, 99001);
});

async function enter(page: Page, id: number, remember: boolean) {
  await page.getByLabel('E-mail', { exact: true }).fill(`qa-${id}@example.test`);
  await page.getByLabel('Senha', { exact: true }).fill('browser-only-qa');
  const rememberChoice = page.getByRole('checkbox', { name: /Lembrar esta conta neste navegador/ });
  await expect(rememberChoice).not.toBeChecked();
  if (remember) await rememberChoice.check();
  const loggedIn = page.waitForResponse(res => new URL(res.url()).pathname === '/api/operator-browser/login');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  expect((await loggedIn).status()).toBe(200);
  await expect(page.getByLabel('E-mail', { exact: true })).toHaveCount(0);
}

async function expectPayments(page: Page, tenantId: number) {
  await expect(page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Recebimento', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('koma_operator_session_caixa') || '{}').user?.restaurante_id)).toBe(tenantId);
}
test('nuvem: nova aba retoma conta única, contexto separado pede login, e Sair revoga a lembrança', async ({ page, context, browser }) => {
  await installLoginAndCashierRoutes(page);
  await page.goto(support);
  await enter(page, 99001, true);
  await expectPayments(page, 99001);
  const cookie = (await context.cookies(OPERATIONAL_ORIGIN)).find(cookie => cookie.name === '__Host-koma-operator-browser');
  expect(cookie).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax', path: '/' });
  expect(await page.evaluate(() => document.cookie.includes('__Host-koma-operator-browser'))).toBe(false);
  const newPage = await context.newPage();
  await installLoginAndCashierRoutes(newPage);
  await newPage.goto(support + '?restaurante_id=99002');
  await expectPayments(newPage, 99001);
  const integrations = await context.newPage();
  await installLoginAndCashierRoutes(integrations);
  await integrations.goto(OPERATIONAL_ORIGIN + '/ir/config_integracoes');
  await expect(integrations.getByRole('navigation', { name: 'Telas desta área' })
    .getByRole('button', { name: 'Integrações', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(integrations.getByLabel('E-mail', { exact: true })).toHaveCount(0);
  await expectPayments(newPage, 99001);
  await integrations.close();
  const isolated = await browser.newContext();
  const isolatedPage = await isolated.newPage();
  await installLoginAndCashierRoutes(isolatedPage);
  await isolatedPage.goto(support);
  await expect(isolatedPage.getByLabel('E-mail', { exact: true })).toBeVisible();
  await expect(isolatedPage).toHaveURL(support);
  await isolated.close();
  if ((newPage.viewportSize()?.width || 1366) < 1024) {
    await newPage.getByRole('button', { name: 'Abrir menu principal' }).click();
  }
  await newPage.getByRole('button', { name: 'Abrir conta e preferências', exact: true }).click();
  const forgetResponse = newPage.waitForResponse(res => new URL(res.url()).pathname === '/api/operator-browser/forget', {timeout:5000});
  await newPage.getByRole('button', { name: 'Sair / trocar operador' }).click();
  expect((await forgetResponse).status()).toBe(204);
  await expect(newPage.getByLabel('E-mail', { exact: true })).toBeVisible();
  const after = await context.newPage();
  await installLoginAndCashierRoutes(after);
  await after.goto(support);
  await expect(after.getByLabel('E-mail', { exact: true })).toBeVisible();
  await expectPayments(page, 99001);
});

test('nuvem: lembrar outra conta substitui só a preferência, sem trocar a aba original', async ({ page, context }) => {
  await installLoginAndCashierRoutes(page);
  await page.goto(support);
  await enter(page, 99001, true);
  await expectPayments(page, 99001);
  // Prepare the second explicit login over the real auth handler without replacing
  // the current document's operational state or relying on a mocked browser cookie.
  await page.evaluate(async () => {
    const result = await fetch('/api/operator-browser/login', {
      method: 'POST', headers: {'Content-Type':'application/json'},
      body: JSON.stringify({ username: 'qa-99002@example.test', password: 'browser-only-qa', remember_browser: true }),
    });
    if (!result.ok) throw Error('QA login failed');
  });
  const third = await context.newPage(); await installLoginAndCashierRoutes(third);
  await third.goto(support);
  await expectPayments(third, 99002);
  await expect(third.getByLabel('E-mail', { exact: true })).toHaveCount(0);
  await expectPayments(page, 99001);
});

test('nuvem: fecha o navegador e retoma pelo link após reabrir o mesmo perfil', async () => {
  test.setTimeout(60_000);
  const profile = await mkdtemp(join(tmpdir(), 'koma-browser-session-profile-'));
  const options = { executablePath: process.env.KOMA_OPERATOR_TEST_CHROMIUM || chromium.executablePath(), headless: true, args: ['--no-sandbox'] };
  try {
    const first = await chromium.launchPersistentContext(profile, options);
    try {
      const page = first.pages()[0] || await first.newPage();
      await installLoginAndCashierRoutes(page);
      await page.goto(support);
      await enter(page, 99001, true);
      await expectPayments(page, 99001);
    } finally { await first.close(); }
    const second = await chromium.launchPersistentContext(profile, options);
    try {
      const page = second.pages()[0] || await second.newPage();
      await installLoginAndCashierRoutes(page);
      await page.goto(support);
      await expectPayments(page, 99001);
    } finally { await second.close(); }
  } finally { await rm(profile, { recursive: true, force: true }); }
});
