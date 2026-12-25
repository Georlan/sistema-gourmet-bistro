import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark', 'light'] as const) for (const paused of [false, true]) {
  test(`Central de canais no cabeçalho sem botão isolado no rodapé — ${theme}, ${paused ? 'pausada' : 'aberta'}`, async ({ page }, info) => {
    test.skip(!['desktop-1366', 'mobile-360', 'mobile-390'].includes(info.project.name));
    const desktop = info.project.name === 'desktop-1366';
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
    let writes = 0;
    await page.route('**/api/online-orders/control', route => {
      if (route.request().method() !== 'GET') writes++;
      return route.fulfill({ json: { paused, auto_accept: false, counts: { active: 0 }, level: paused ? 'paused' : 'normal' } });
    });
    if (paused) {
      await page.route('**/caixa/turno/atual', route => route.fulfill({ json: null }));
      await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({ json: null }));
    }
    await page.addInitScript(selectedTheme => {
      localStorage.setItem('@koma:theme', selectedTheme);
      sessionStorage.setItem('koma_active_tab', 'inicio');
      sessionStorage.setItem('koma_active_subtab', 'resumo');
    }, theme);
    await page.goto('/?view=caixa');

    const trigger = page.locator('#btn-channels-central-trigger');
    const chatButton = page.locator('#btn-caixa-conversas-drawer');
    const expectedState = paused ? 'Pausada' : 'Aberta';
    await expect(trigger).toBeVisible();
    await expect(chatButton).toBeVisible();
    await expect(trigger).toHaveAttribute('data-availability-status', paused ? 'pausada' : 'aberta');
    await expect(page.locator('#online-orders-emergency-trigger')).toHaveCount(0);

    // No mobile 360/390 o botão Conversas não pode ser empurrado para fora da tela
    const topbarFit = await page.evaluate(() => {
      const trig = document.getElementById('btn-channels-central-trigger')?.getBoundingClientRect();
      const chat = document.getElementById('btn-caixa-conversas-drawer')?.getBoundingClientRect();
      return {
        trigRight: trig?.right ?? 0,
        chatLeft: chat?.left ?? 0,
        chatRight: chat?.right ?? 0,
        viewportWidth: window.innerWidth,
      };
    });
    expect(topbarFit.chatRight).toBeLessThanOrEqual(topbarFit.viewportWidth + 1);
    expect(topbarFit.trigRight).toBeLessThanOrEqual(topbarFit.chatLeft + 2);

    const capture = async (name: string) => {
      const dir = process.env.KOMA_CHANNELS_CENTRAL_SCREENSHOTS || process.env.KOMA_ONLINE_FOOTER_SCREENSHOTS;
      if (!dir) return;
      await mkdir(dir, { recursive: true });
      await page.screenshot({ path: `${dir}/${info.project.name}-${theme}-${paused ? 'paused' : 'open'}-${name}.png`, animations: 'disabled' });
    };
    await capture('header');

    // Abrir painel/gaveta da Central sem mudar rota
    const urlBefore = page.url();
    await trigger.click();
    const panel = page.getByTestId('channels-central-panel');
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('channels-central-status-badge')).toHaveText(expectedState);
    expect(page.url()).toBe(urlBefore);
    await capture('central-aberta');

    // Escape fecha e devolve foco ao trigger
    await page.keyboard.press('Escape');
    await expect(panel).toHaveCount(0);
    await expect(trigger).toBeFocused();

    // Lateral continua sem o botão isolado de rodapé
    if (!desktop) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
    const sidebar = page.locator('.cashier-sidebar:visible');
    await expect(sidebar.locator('#online-orders-emergency-trigger')).toHaveCount(0);
    await expect(sidebar.locator('[data-navigation-id=cardapio_digital]')).toHaveAccessibleDescription(paused ? /pausada/i : /aberta/i);
    await expect(sidebar.locator('.cashier-sidebar__footer').getByRole('button', { name: 'Abrir ajuda e feedback' })).toBeVisible();
    await expect(sidebar.locator('.cashier-sidebar__footer').getByRole('button', { name: 'Abrir conta e preferências' })).toBeVisible();
    expect(writes).toBe(0);
  });
}
