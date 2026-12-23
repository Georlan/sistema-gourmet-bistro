import { expect, test } from '@playwright/test';

test('landing explica preparação no celular antes dos 7 dias e evita jargão interno no FAQ', async ({ page }) => {
  await page.goto('/');
  await expect(page.getByText(/7 dias grátis começam somente após a configuração inicial pelo celular/i)).toBeVisible();
  if ((page.viewportSize()?.width ?? 1366) >= 768) {
    await expect(page.getByText('PREPARE NO CELULAR ANTES DOS 7 DIAS')).toBeVisible();
  }

  const faqItem = page.locator('#duvidas details', { hasText: 'Quanto tempo leva para começar?' });
  await faqItem.locator('summary').click();
  await expect(faqItem).toContainText('equipe KÔMA');
  await expect(faqItem).not.toContainText('SuperAdmin');
  await expect(faqItem).not.toContainText('componente fixo');

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test('onboarding publica o 1º item sem sair da tela e libera atalho imediato de link do cardápio', async ({ page }) => {
  let catalogReady = false;
  let importedBody: Record<string, unknown> | null = null;
  const categories: Array<{ id: string; nome: string; destino_impressao: string }> = [];

  await page.route('**/auth/ativar', route => route.fulfill({
    json: {
      access_token: `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, role: 'admin', restaurante_id: 5 })).toString('base64url')}.test`,
      usuario: { id: 'admin', cargo: 'admin', role: 'admin', nome: 'Ana', restaurante_id: 5 },
    },
  }));
  await page.route('**/api/subscription', route => route.fulfill({ json: { subscription: null } }));
  await page.route('**/api/onboarding/status', route => route.fulfill({
    json: {
      restaurant: { id: '5', name: 'Bistro Teste', slug: 'bistro-teste', plan: 'pocket', operationProfile: 'generic' },
      trial: { status: 'setup', startsAt: null, endsAt: null, daysRemaining: 7 },
      trialCanStart: false,
      readyForRelease: catalogReady,
      onboarding: { mode: 'commercial', releaseState: catalogReady ? 'awaiting_koma' : 'configuring', operationReleased: false, requiresKomaRelease: true },
      payments: { mercadoPagoConnected: false, pixOnlineAvailable: false },
      counts: { products: catalogReady ? 1 : 0, activeProducts: catalogReady ? 1 : 0, orders: 0, tables: 0 },
      operations: { configured: true, ready: true, legacyPolicy: false, orderTypes: ['retirada'], tableMapEnabled: false, serviceChargeEnabled: false, serviceChargePercent: 0, blockers: [] },
      catalogAssistance: null,
      steps: { profile: true, hours: true, catalog: catalogReady, operations: true, mercadoPago: false, firstOrder: false },
      progress: { completed: catalogReady ? 4 : 3, total: 4, percent: catalogReady ? 100 : 75 },
      readiness: {
        configurationComplete: catalogReady,
        trialStarted: false,
        operationReleased: false,
        readyToOperate: false,
        blockers: catalogReady ? ['trial'] : ['catalog'],
      },
    },
  }));
  await page.route('**/produtos/categorias', route => route.fulfill({ json: categories }));
  await page.route('**/produtos/importar', async route => {
    importedBody = route.request().postDataJSON();
    catalogReady = true;
    return route.fulfill({ status: 200, json: importedBody?.products || [] });
  });

  await page.goto('/?view=ativar#token=test-invitation');
  await page.getByLabel('E-mail de Login', { exact: true }).fill('ana@example.com');
  await page.getByLabel('Nova Senha', { exact: true }).fill('test-only-password');
  await page.getByLabel('Confirme a Senha', { exact: true }).fill('test-only-password');
  await page.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/\?view=caixa$/);
  await page.goto('/ativar?resume=1');

  await expect(page.getByText('Publicar 1º item agora (sem sair desta tela)')).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Nome do produto', { exact: true }).fill('Prato Executivo');
  await page.getByLabel('Preço (R$)', { exact: true }).fill('29,90');
  await page.getByRole('button', { name: 'Publicar 1º item', exact: true }).click();

  await expect.poll(() => importedBody?.mode).toBe('merge');
  await expect(page.getByText('4 de 4 itens essenciais concluídos')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Copiar link do cardápio' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test('onboarding preserva categoria existente e valida preço brasileiro no 1º item', async ({ page }) => {
  let importRequests = 0;
  let importedBody: Record<string, unknown> | null = null;
  const existingCategories = [
    { id: 'cat-drinks-bar', nome: 'Bebidas', destino_impressao: 'BAR' },
  ];

  await page.route('**/auth/ativar', route => route.fulfill({
    json: {
      access_token: `test.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600, role: 'admin', restaurante_id: 5 })).toString('base64url')}.test`,
      usuario: { id: 'admin', cargo: 'admin', role: 'admin', nome: 'Ana', restaurante_id: 5 },
    },
  }));
  await page.route('**/api/subscription', route => route.fulfill({ json: { subscription: null } }));
  await page.route('**/api/onboarding/status', route => route.fulfill({
    json: {
      restaurant: { id: '5', name: 'Bistro Teste', slug: 'bistro-teste', plan: 'pocket', operationProfile: 'generic' },
      trial: { status: 'setup', startsAt: null, endsAt: null, daysRemaining: 7 },
      trialCanStart: false,
      readyForRelease: false,
      onboarding: { mode: 'commercial', releaseState: 'configuring', operationReleased: false, requiresKomaRelease: true },
      payments: { mercadoPagoConnected: false, pixOnlineAvailable: false },
      counts: { products: 0, activeProducts: 0, orders: 0, tables: 0 },
      operations: { configured: true, ready: true, legacyPolicy: false, orderTypes: ['retirada'], tableMapEnabled: false, serviceChargeEnabled: false, serviceChargePercent: 0, blockers: [] },
      catalogAssistance: null,
      steps: { profile: true, hours: true, catalog: false, operations: true, mercadoPago: false, firstOrder: false },
      progress: { completed: 3, total: 4, percent: 75 },
      readiness: { configurationComplete: false, trialStarted: false, operationReleased: false, readyToOperate: false, blockers: ['catalog'] },
    },
  }));
  await page.route('**/produtos/categorias', route => route.fulfill({ json: existingCategories }));
  await page.route('**/produtos/importar', async route => {
    importRequests += 1;
    importedBody = route.request().postDataJSON();
    return route.fulfill({ status: 200, json: importedBody?.products || [] });
  });

  await page.goto('/?view=ativar#token=test-invitation');
  await page.getByLabel('E-mail de Login', { exact: true }).fill('ana@example.com');
  await page.getByLabel('Nova Senha', { exact: true }).fill('test-only-password');
  await page.getByLabel('Confirme a Senha', { exact: true }).fill('test-only-password');
  await page.locator('button[type=submit]').click();
  await expect(page).toHaveURL(/\?view=caixa$/);
  await page.goto('/ativar?resume=1');

  await expect(page.getByText('Publicar 1º item agora (sem sair desta tela)')).toBeVisible({ timeout: 15_000 });
  await page.getByLabel('Nome do produto', { exact: true }).fill('Combo Evento');
  await page.getByLabel('Categoria', { exact: true }).fill('Bebidas');

  // Rejeita negativo e formato inválido sem chamar a API
  await page.getByLabel('Preço (R$)', { exact: true }).fill('-10');
  await page.getByRole('button', { name: 'Publicar 1º item', exact: true }).click();
  await expect(page.getByRole('alert')).toContainText('preço válido');
  expect(importRequests).toBe(0);

  // Aceita separador de milhar brasileiro e preserva categoria existente sem sobrescrever destino BAR
  await page.getByLabel('Preço (R$)', { exact: true }).fill('1.299,90');
  await page.getByRole('button', { name: 'Publicar 1º item', exact: true }).click();

  await expect.poll(() => importRequests).toBe(1);
  expect(importedBody?.categories).toBeUndefined();
  expect(importedBody?.products).toEqual([
    expect.objectContaining({
      nome: 'Combo Evento',
      preco: 1299.9,
      categoria_id: 'cat-drinks-bar',
      ativo: true,
    }),
  ]);
});

test('divulgação exibe link, WhatsApp, checklist mobile e exportação PNG/SVG do QR', async ({ page, baseURL }) => {
  const token = `test.${Buffer.from(JSON.stringify({
    exp: Math.floor(Date.now() / 1000) + 3600,
    role: 'admin',
    restaurante_id: 99001,
    sub: 'admin-1',
  })).toString('base64url')}.sig`;

  await page.addInitScript(({ tok }) => {
    sessionStorage.setItem('koma_caixa_token', tok);
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', 'admin-1');
    sessionStorage.setItem('koma_caixa_name', 'Administrador QA');
    sessionStorage.setItem('koma_caixa_role', 'admin');
  }, { tok: token });

  const appOrigin = new URL(baseURL || 'http://127.0.0.1:4173').origin;
  await page.routeWebSocket(/\/ws\//, socket => { socket.onMessage(() => {}); });
  await page.route('**/*', route => {
    const req = route.request();
    const url = new URL(req.url());
    if (url.origin === appOrigin
      && !url.pathname.startsWith('/api/')
      && !url.pathname.startsWith('/caixa/')
      && !url.pathname.startsWith('/produtos')
      && !url.pathname.startsWith('/auth/')
      && !url.pathname.startsWith('/cardapio-digital/')) {
      return route.continue();
    }
    const key = `${req.method()} ${url.pathname}`;
    let body: unknown = {};
    if (key === 'GET /api/onboarding/status') {
      body = {
        restaurant: { id: '99001', name: 'Bistro Teste', slug: 'bistro-teste', plan: 'pocket', operationProfile: 'generic' },
        trial: { status: 'active', startsAt: null, endsAt: null, daysRemaining: 7 },
        onboarding: { mode: 'commercial', releaseState: 'released', operationReleased: true, requiresKomaRelease: false },
        steps: { profile: true, hours: true, catalog: true, operations: true },
        progress: { completed: 4, total: 4, percent: 100 },
        readiness: { configurationComplete: true, trialStarted: true, operationReleased: true, readyToOperate: true, blockers: [] },
      };
    } else if (key === 'GET /caixa/configuracoes') {
      body = { plano: 'pocket', plano_efetivo: 'pocket', entitlements: { waiter_app: true }, delivery_ativo: true };
    } else if (key === 'GET /api/cardapio-digital/config' || key === 'GET /cardapio-digital/config') {
      body = { id: 99001, nome: 'Bistro Teste', slug: 'bistro-teste', horarios_funcionamento: [], socials: {} };
    } else if (key === 'GET /produtos/catalogo') {
      body = { categorias: [], produtos: [] };
    } else if (key === 'GET /caixa/turno-atual') {
      body = null;
    } else if (key === 'GET /caixa/turno-atual/resumo') {
      body = { total_vendas: 0, comandas_abertas_count: 0 };
    } else if (key === 'GET /api/print-agents/monitor' || key === 'GET /printing/monitors/overview') {
      body = { summary: { online_agents: 0, active_agents: 0, pending: 0, claimed: 0, printing: 0, failed: 0, delayed: 0, ready_printers: 0, printer_ready: false }, agents: [], jobs: [], history_jobs: [], queue_jobs: [] };
    } else if (req.method() === 'GET') {
      body = [];
    }
    return route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(body) });
  });

  await page.goto('/?view=caixa&go=online_divulgacao');
  await expect(page.getByRole('heading', { name: 'Link e QR Code' })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Link oficial do cardápio' })).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('button', { name: 'Baixar QR em PNG' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar QR em SVG' })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Enviar no WhatsApp' })).toHaveAttribute('href', /wa\.me\/\?text=/);
  await expect(page.getByText('Onde usar')).toBeVisible();
  await expect(page.getByText('Antes de divulgar')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
