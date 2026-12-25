import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark', 'light'] as const) {
  test(`estado único de disponibilidade e edição exclusiva em Horários e pedidos (${theme})`, async ({ page, isMobile }) => {
    await page.route('https://fonts.googleapis.com/**', (route) => route.fulfill({ contentType: 'text/css', body: '' }));
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.addInitScript((selectedTheme) => localStorage.setItem('@koma:theme', selectedTheme), theme);
    await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));

    let paused = false;
    let autoAccept = false;

    const controlPayload = () => ({
      paused,
      pause_reason: paused ? 'Cozinha lotada' : null,
      pause_until: null,
      max_active_orders: 20,
      auto_pause: false,
      auto_accept: autoAccept,
      counts: { analise: 0, pendente: 1, producao: 2, pronto: 0, active: 3 },
      capacity_ratio: 0.15,
      level: paused ? 'paused' : 'normal',
    });

    await page.route('**/api/online-orders/control', (route) => route.fulfill({ json: controlPayload() }));
    await page.route('**/api/online-orders/pause', (route) => {
      paused = true;
      return route.fulfill({ json: controlPayload() });
    });
    await page.route('**/api/online-orders/resume', (route) => {
      paused = false;
      return route.fulfill({ json: controlPayload() });
    });
    await page.route('**/api/online-orders/auto-accept', async (route) => {
      const body = route.request().postDataJSON() as { enabled: boolean };
      autoAccept = Boolean(body.enabled);
      await route.fulfill({ json: controlPayload() });
    });
    await page.route('**/api/cardapio-digital/config*', (route) => route.fulfill({
      json: {
        id: 99001,
        slug: 'loja-qa',
        nome: 'Loja QA Sintética',
        status_override: 'Automático',
        horarios_funcionamento: [{ days: 'Todos os dias', hours: '00:00 - 23:59' }],
        delivery_ativo: true,
      },
    }));
    await page.route('**/api/restaurant-features/scheduled-orders', (route) => route.fulfill({ json: { enabled: false } }));

    await page.goto('/?view=caixa');
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    await expect(page.locator('.orders-board')).toBeVisible();

    // 1) Em Vendas, o aceite automático usa o toggle nativo do KÔMA sincronizado com a API
    const vendasAutoAccept = page.locator('.orders-auto-accept');
    const vendasToggle = vendasAutoAccept.locator('input[type="checkbox"]');
    await expect(vendasAutoAccept).toBeVisible();
    await expect(vendasAutoAccept).toHaveAttribute('data-auto-accept', 'false');
    await expect(vendasToggle).not.toBeChecked();
    await expect(vendasAutoAccept).toContainText('Manual');

    // Alternar direto em Vendas grava na API e reflete em Horários e pedidos
    await vendasAutoAccept.click();
    await expect(vendasAutoAccept).toHaveAttribute('data-auto-accept', 'true');
    await expect(vendasToggle).toBeChecked();
    await expect(vendasAutoAccept).toContainText('Ativo');

    // 2) Na lateral, o status é somente leitura ("Aberta") e navega para Horários e pedidos (sem abrir modal de pausa)
    if (isMobile) {
      await page.getByRole('button', { name: 'Abrir menu principal', exact: true }).click();
    }
    const sidebarIndicator = page.locator('#online-orders-emergency-trigger:visible');
    await expect(sidebarIndicator).toBeVisible();
    await expect(sidebarIndicator).toHaveAttribute('data-readonly', 'true');
    await expect(sidebarIndicator).toHaveAttribute('data-availability-status', 'aberta');
    await expect(sidebarIndicator).toContainText('Aberta');
    await expect(sidebarIndicator.getByText('Cardápio online', { exact: true })).toBeVisible();
    await expect(sidebarIndicator).toHaveAccessibleName('Cardápio online: Aberta. Ir para Horários e pedidos');

    await sidebarIndicator.click();
    await expect(page.getByRole('dialog', { name: 'Pausar cardápio online' })).toHaveCount(0);
    await expect(page.locator('#online-menu-availability-control')).toBeVisible();
    await expect(page.getByTestId('online-availability-badge')).toHaveText('Aberta');

    // 3) Pausar em Horários e pedidos atualiza o badge local e a barra lateral
    await page.locator('#online-menu-pause-toggle').click();
    const dialog = page.getByRole('dialog', { name: 'Pausar cardápio online', exact: true });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Pausar cardápio online', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('online-availability-badge')).toHaveText('Pausada');
    await expect(page.locator('#online-menu-availability-control')).toHaveAttribute('data-availability-status', 'pausada');

    // 4) Horários e pedidos reflete imediatamente o aceite automático ativado em Vendas, e permite alternar de volta
    const autoAcceptSwitch = page.getByRole('switch', { name: 'Aceitar pedidos online automaticamente' });
    await expect(autoAcceptSwitch).toHaveAttribute('aria-checked', 'true');
    await expect(page.getByTestId('online-auto-accept-state')).toHaveText('Ativo');
    await autoAcceptSwitch.click();
    await expect(autoAcceptSwitch).toHaveAttribute('aria-checked', 'false');
    await expect(page.getByTestId('online-auto-accept-state')).toHaveText('Manual');

    // 5) Lateral reflete "Pausada"
    if (isMobile) {
      await page.getByRole('button', { name: 'Abrir menu principal', exact: true }).click();
    }
    await expect(page.locator('#online-orders-emergency-trigger:visible')).toHaveAttribute('data-availability-status', 'pausada');
    await expect(page.locator('#online-orders-emergency-trigger:visible')).toContainText('Pausada');

    // 6) Voltar para Vendas reflete aceite automático "Manual" sincronizado no toggle nativo
    await page.getByRole('button', { name: /Pedidos/ }).first().click();
    await expect(page.locator('.orders-board')).toBeVisible();
    await expect(vendasAutoAccept).toHaveAttribute('data-auto-accept', 'false');
    await expect(vendasToggle).not.toBeChecked();
    await expect(vendasAutoAccept).toContainText('Manual');
  });
}
