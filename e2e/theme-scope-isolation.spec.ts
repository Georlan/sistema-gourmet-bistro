import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend } from './fixtures/cashier';

async function setupOperationalMocks(page: Page, tenantId: number, tenantName: string) {
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await mockCashierBackend(page);
  await page.route('**/api/cardapio-digital/config*', route => route.fulfill({
    json: {
      id: tenantId,
      slug: `loja-${tenantId}`,
      nome: tenantName,
      status_override: 'Automático',
      horarios_funcionamento: [{ days: 'Todos os dias', hours: '00:00 - 23:59' }],
      delivery_ativo: true,
    },
  }));
}

async function seedPortalSession(
  page: Page,
  opts: { portal: 'caixa' | 'garcom'; tenantId: number; userName: string },
) {
  await page.addInitScript(({ portal, tenantId, userName }) => {
    const seedFlag = `__seeded_${portal}_${tenantId}`;
    if (window.name === seedFlag) return;
    window.name = seedFlag;
    sessionStorage.clear();
    sessionStorage.setItem('koma_active_operational_portal', portal);
    sessionStorage.setItem('koma_restaurante_id', String(tenantId));
    if (portal === 'caixa') {
      const user = { id: `caixa-${tenantId}`, nome: userName, role: 'caixa', restaurante_id: tenantId };
      sessionStorage.setItem('koma_caixa_token', `tok-caixa-${tenantId}`);
      sessionStorage.setItem('koma_caixa_id', user.id);
      sessionStorage.setItem('koma_caixa_name', user.nome);
      sessionStorage.setItem('koma_caixa_role', 'caixa');
      sessionStorage.setItem('token', `tok-caixa-${tenantId}`);
      sessionStorage.setItem('koma_active_tab', 'inicio');
      sessionStorage.setItem('koma_operator_session_caixa', JSON.stringify({
        token: `tok-caixa-${tenantId}`,
        expiresAt: Date.now() + 86_400_000,
        user,
      }));
    } else {
      const user = { id: `garcom-${tenantId}`, nome: userName, role: 'garcom', restaurante_id: tenantId };
      sessionStorage.setItem('koma_waiter_token', `tok-garcom-${tenantId}`);
      sessionStorage.setItem('koma_waiter_id', user.id);
      sessionStorage.setItem('koma_waiter_name', user.nome);
      sessionStorage.setItem('koma_user_role', 'garcom');
      sessionStorage.setItem('koma_operator_session_garcom', JSON.stringify({
        token: `tok-garcom-${tenantId}`,
        expiresAt: Date.now() + 86_400_000,
        user,
      }));
    }
  }, opts);
}

test.describe('Isolamento de tema por tenant e portal (Onda 3)', () => {
  test('a) tenant A/CAIXA=claro não vaza para tenant A/GARÇOM=escuro nem tenant B/CAIXA=escuro (+ reload, logout/login e troca de portal)', async ({ browser }) => {
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 } });

    // 1. Tenant A (99001) / CAIXA: alternar para modo CLARO via botão real de tema
    const pageTenantACaixa = await context.newPage();
    await setupOperationalMocks(pageTenantACaixa, 99001, 'Restaurante A');
    await seedPortalSession(pageTenantACaixa, { portal: 'caixa', tenantId: 99001, userName: 'Caixa A' });
    await pageTenantACaixa.goto('/?view=caixa');
    await expect(pageTenantACaixa.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    await expect(pageTenantACaixa.locator('html')).toHaveAttribute('data-koma-theme', 'dark');

    await pageTenantACaixa.locator('#btn-caixa-theme').click();
    await expect(pageTenantACaixa.locator('html')).toHaveAttribute('data-koma-theme', 'light');

    // 2. Tenant A (99001) / GARÇOM no mesmo navegador/origem: permanece DARK
    const pageTenantAGarcom = await context.newPage();
    await setupOperationalMocks(pageTenantAGarcom, 99001, 'Restaurante A');
    await seedPortalSession(pageTenantAGarcom, { portal: 'garcom', tenantId: 99001, userName: 'Garçom A' });
    await pageTenantAGarcom.goto('/?view=garcom');
    await expect(pageTenantAGarcom.locator('#mesa-card-1')).toBeVisible({ timeout: 20000 });
    await expect(pageTenantAGarcom.locator('html')).toHaveAttribute('data-koma-theme', 'dark');

    // 3. Tenant B (99002) / CAIXA no mesmo navegador/origem: permanece DARK
    const pageTenantBCaixa = await context.newPage();
    await setupOperationalMocks(pageTenantBCaixa, 99002, 'Restaurante B');
    await seedPortalSession(pageTenantBCaixa, { portal: 'caixa', tenantId: 99002, userName: 'Caixa B' });
    await pageTenantBCaixa.goto('/?view=caixa');
    await expect(pageTenantBCaixa.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    await expect(pageTenantBCaixa.locator('html')).toHaveAttribute('data-koma-theme', 'dark');

    // 4. Reload preserva cada escopo independentemente
    await pageTenantACaixa.reload();
    await expect(pageTenantACaixa.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    await expect(pageTenantACaixa.locator('html')).toHaveAttribute('data-koma-theme', 'light');

    await pageTenantAGarcom.reload();
    await expect(pageTenantAGarcom.locator('#mesa-card-1')).toBeVisible({ timeout: 20000 });
    await expect(pageTenantAGarcom.locator('html')).toHaveAttribute('data-koma-theme', 'dark');

    await pageTenantBCaixa.reload();
    await expect(pageTenantBCaixa.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    await expect(pageTenantBCaixa.locator('html')).toHaveAttribute('data-koma-theme', 'dark');

    // 5. Alterar Tenant B / CAIXA para light não afeta Tenant A / GARÇOM nem remove Tenant A / CAIXA
    await pageTenantBCaixa.locator('#btn-caixa-theme').click();
    await expect(pageTenantBCaixa.locator('html')).toHaveAttribute('data-koma-theme', 'light');
    await expect(pageTenantAGarcom.locator('html')).toHaveAttribute('data-koma-theme', 'dark');
    // Voltar Tenant B / CAIXA para dark
    await pageTenantBCaixa.locator('#btn-caixa-theme').click();
    await expect(pageTenantBCaixa.locator('html')).toHaveAttribute('data-koma-theme', 'dark');
    // Tenant A / CAIXA segue light!
    await expect(pageTenantACaixa.locator('html')).toHaveAttribute('data-koma-theme', 'light');

    // 6. Logout em Tenant A / CAIXA reseta DOM para neutro (dark) preservando a preferência salva em localStorage
    await pageTenantACaixa.getByRole('button', { name: 'Abrir conta e preferências', exact: true }).click();
    const accountDialog = pageTenantACaixa.getByRole('dialog', { name: 'Conta e preferências' });
    await expect(accountDialog).toBeVisible();
    await accountDialog.getByRole('button', { name: /Sair/i }).click();
    await expect(pageTenantACaixa.locator('html')).toHaveAttribute('data-koma-theme', 'dark');

    // Re-login no Tenant A / CAIXA (nova aba limpa no mesmo context) recupera 'light' automaticamente
    const pageReloginA = await context.newPage();
    await setupOperationalMocks(pageReloginA, 99001, 'Restaurante A');
    await seedPortalSession(pageReloginA, { portal: 'caixa', tenantId: 99001, userName: 'Caixa A' });
    await pageReloginA.goto('/?view=caixa');
    await expect(pageReloginA.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    await expect(pageReloginA.locator('html')).toHaveAttribute('data-koma-theme', 'light');

    await context.close();
  });

  test('b) 6 alternâncias rápidas de tema com prefers-reduced-motion: reduce sem flash nem perda de foco', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 1366, height: 768 },
      reducedMotion: 'reduce',
    });
    const page = await context.newPage();
    await setupOperationalMocks(page, 99001, 'Restaurante A');
    await seedPortalSession(page, { portal: 'caixa', tenantId: 99001, userName: 'Caixa A' });
    await page.goto('/?view=caixa');
    await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });

    const btn = page.locator('#btn-caixa-theme');
    await btn.focus();
    await expect(btn).toBeFocused();

    const expectedSequence: Array<'light' | 'dark'> = ['light', 'dark', 'light', 'dark', 'light', 'dark'];
    for (const expectedTheme of expectedSequence) {
      await btn.click();
      await expect(page.locator('html')).toHaveAttribute('data-koma-theme', expectedTheme);
      await expect(btn).toBeFocused();
    }

    await context.close();
  });

  test('c) Cardápio público de 2 restaurantes não herda tema do operador nem vaza tema entre si', async ({ browser }) => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
    });

    // Primeiro, operador do Caixa define modo claro
    const opPage = await context.newPage();
    await setupOperationalMocks(opPage, 99001, 'Restaurante A');
    await seedPortalSession(opPage, { portal: 'caixa', tenantId: 99001, userName: 'Caixa A' });
    await opPage.goto('/?view=caixa');
    await expect(opPage.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    await opPage.locator('#btn-caixa-theme').click();
    await expect(opPage.locator('html')).toHaveAttribute('data-koma-theme', 'light');

    const mockPublicMenu = async (page: Page, id: number, slug: string, nome: string) => {
      await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
      await page.routeWebSocket('**/ws/**', () => {});
      await page.route('http://127.0.0.1:8000/**', async route => {
        const pth = new URL(route.request().url()).pathname;
        if (pth.endsWith('/populares')) return route.fulfill({ json: { produtos: [{ produto_id: 1 }] } });
        if (pth.endsWith('/public')) {
          return route.fulfill({
            json: {
              restaurante: {
                id,
                nome,
                slug,
                aceitando_pedidos: true,
                status_override: 'Forçado Aberto',
                formas_pagamento_aceitas: ['Dinheiro', 'Pix'],
              },
              categorias: [{ id: 1, nome: 'Pratos' }],
              produtos: [{ id: 1, nome: 'Prato 1', descricao: 'Descrição', categoria_id: 1, preco: 30, grupos_modificadores: [] }],
            },
          });
        }
        return route.fulfill({ json: {} });
      });
    };

    // Cardápio da Loja 901 abre sem herdar o tema do operador
    const menuA = await context.newPage();
    await mockPublicMenu(menuA, 901, 'loja-alfa', 'Loja Alfa');
    await menuA.goto('/c/loja-alfa');
    await expect(menuA.locator('#product-card-1')).toBeVisible({ timeout: 20000 });
    const initialMenuATheme = await menuA.locator('html').getAttribute('data-koma-theme');

    // Alterna tema na Loja 901 via botão do cardápio
    const menuAToggle = menuA.locator('button[aria-label*="tema" i], button[aria-label*="modo" i]').first();
    await expect(menuAToggle).toBeVisible();
    await menuAToggle.click();
    const toggledMenuATheme = initialMenuATheme === 'dark' ? 'light' : 'dark';
    await expect(menuA.locator('html')).toHaveAttribute('data-koma-theme', toggledMenuATheme);

    // Cardápio da Loja 902 no mesmo navegador NÃO herda a alteração da Loja 901
    const menuB = await context.newPage();
    await mockPublicMenu(menuB, 902, 'loja-beta', 'Loja Beta');
    await menuB.goto('/c/loja-beta');
    await expect(menuB.locator('#product-card-1')).toBeVisible({ timeout: 20000 });
    await expect(menuB.locator('html')).toHaveAttribute('data-koma-theme', initialMenuATheme!);

    // E o operador do Caixa continua em light
    await expect(opPage.locator('html')).toHaveAttribute('data-koma-theme', 'light');

    await context.close();
  });
});

// Use the actual configured viewport (including all nine sizes in the global-theme matrix).
test('lateral e indicador de canal acompanham o tema do Caixa autenticado', async ({ page }) => {
  await setupOperationalMocks(page, 99001, 'Restaurante QA');
  await seedPortalSession(page, { portal: 'caixa', tenantId: 99001, userName: 'Caixa QA' });
  await page.route('**/api/online-orders/control', route => route.fulfill({ json: {
    paused: false, counts: { active: 0 }, level: 'normal',
    tipos_pedido_ativos: ['delivery', 'retirada', 'consumo_local'],
  } }));
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible();
  const menu = page.getByRole('button', { name: 'Abrir menu principal' });
  const isMobile = await menu.isVisible();
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (isMobile) await menu.click();
  await expect(sidebar).toBeVisible();
  const dark = await sidebar.evaluate(el => getComputedStyle(el).backgroundColor);
  if (isMobile) await sidebar.getByRole('button', { name: 'Fechar menu' }).click();
  await page.locator('#btn-caixa-theme').click();
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'light');
  if (isMobile) await menu.click();
  await expect(sidebar).toBeVisible();
  const light = await sidebar.evaluate(el => getComputedStyle(el).backgroundColor);
  const rgb = (color: string) => (color.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  const luminance = (values: number[]) => values.map(x => x / 255)
    .map(x => x <= 0.04045 ? x / 12.92 : ((x + .055) / 1.055) ** 2.4)
    .reduce((s, x, i) => s + x * [.2126, .7152, .0722][i], 0);
  expect(luminance(rgb(dark))).toBeLessThan(.25);
  expect(luminance(rgb(light))).toBeGreaterThan(.65);
  expect(light).not.toBe(dark);
  await expect(sidebar).not.toHaveAttribute('data-koma-theme', 'dark');
  const online = sidebar.getByRole('button', { name: 'Cardápio online', exact: true });
  await expect(online).toHaveAttribute('aria-describedby', /online-status/);
  const dot = online.locator('.cashier-nav-status-dot');
  await expect(dot).toBeAttached();
  const color = await dot.evaluate(el => getComputedStyle(el).backgroundColor);
  const l1 = luminance(rgb(color)), l2 = luminance(rgb(light));
  expect((Math.max(l1, l2) + .05) / (Math.min(l1, l2) + .05)).toBeGreaterThanOrEqual(3);
});
