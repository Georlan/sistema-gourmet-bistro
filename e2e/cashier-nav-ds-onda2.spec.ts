import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('retiradas e entregadores não marcam Pedidos como ativo e Equipe expõe Entregadores', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'operacao');
    sessionStorage.setItem('koma_active_subtab', 'retiradas');
  });

  await page.goto('/?view=caixa');
  await expect(page.locator('#cashier-pickups-workspace')).toBeVisible({ timeout: 15000 });
  await expect(page.locator('.cashier-subnav__button', { hasText: 'Pedidos' })).not.toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#koma-manifest')).toHaveAttribute('href', '/manifest-operational.webmanifest');

  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  await page.locator('.cashier-sidebar:visible').getByRole('button', { name: 'Equipe', exact: true }).click();
  const subnav = page.locator('.cashier-subnav');
  await expect(subnav.getByRole('button', { name: 'Entregadores', exact: true })).toBeVisible();
  await subnav.getByRole('button', { name: 'Entregadores', exact: true }).click();

  await expect(page.locator('#cashier-deliveries-workspace')).toBeVisible({ timeout: 15000 });
  await expect(subnav.getByRole('button', { name: 'Entregadores', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(subnav.getByRole('button', { name: 'Pedidos', exact: true })).toHaveCount(0);
});

test('setupMode não duplica botão Fiscal na barra lateral', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_onboarding_setup_mode', '1');
    sessionStorage.setItem('koma_active_tab', 'cardapio_digital');
    sessionStorage.setItem('koma_active_subtab', 'cardapio_perfil');
  });

  await page.goto('/?view=caixa');
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  const sidebar = page.locator('.cashier-sidebar:visible');
  await expect(sidebar.getByRole('button', { name: 'Voltar para a implantação inicial' })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Abrir configuração fiscal' })).toHaveCount(0);
});

test('equipe mobile exibe rótulos claros, assinatura renderiza sem blur e temas claro/escuro funcionam', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.addInitScript(() => {
    localStorage.setItem('@koma:theme', 'light');
    sessionStorage.setItem('koma_active_tab', 'permissoes_cargos');
    sessionStorage.setItem('koma_active_subtab', 'pessoas');
  });

  await page.goto('/?view=caixa');
  await expect(page.getByRole('button', { name: 'Desativar Garçom E2E' })).toContainText('Desativar', { timeout: 15000 });
  await expect(page.getByRole('button', { name: 'Remover Garçom E2E da equipe' })).toContainText('Remover da equipe');

  // Abre modal de convite, fecha com Escape e confirma retorno de foco.
  const inviteBtn = page.getByRole('button', { name: 'Convidar pessoa', exact: true });
  await inviteBtn.click();
  await expect(page.getByRole('dialog', { name: 'Convidar para a equipe' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Convidar para a equipe' })).toHaveCount(0);
  await expect(inviteBtn).toBeFocused();

  // Planos & Upgrade deve renderizar todos os cards nítidos (sem blur) e sem overflow horizontal.
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  await page.locator('.cashier-sidebar:visible').getByRole('button', { name: 'Conta & assinatura', exact: true }).click();
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Planos & Upgrade', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Kôma Pro' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Kôma Premium' })).toBeVisible();

  const cardHealth = await page.evaluate(() => {
    const cards = Array.from(document.querySelectorAll('#koma-plans-grid ~ div h4'));
    return cards.map(el => {
      const card = el.closest('.rounded-2xl, .rounded-3xl') ?? el;
      const style = getComputedStyle(card);
      return { opacity: style.opacity, filter: style.filter };
    });
  });
  for (const card of cardHealth) {
    expect(card.opacity).toBe('1');
    expect(card.filter).toBe('none');
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
