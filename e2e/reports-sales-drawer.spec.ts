import { test, expect } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('sales drawer preserves focus and distinguishes loading, failure and real data', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  let requests = 0;
  await page.route('**/relatorios/vendas-detalhes?*', async route => {
    requests += 1;
    if (requests === 1) {
      await gate;
      return route.fulfill({ status: 503 });
    }
    return route.fulfill({ json: [{
      id: 1, data_hora: '2026-10-02T11:00:00', numero_pedido: 123, valor_total: 50,
      forma_pagamento: 'Pix', operador: 'QA', status: 'Pago',
    }] });
  });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'relatorios');
    sessionStorage.setItem('koma_active_subtab', 'visao_geral');
  });
  await page.goto('/?view=caixa');
  const opener = page.getByRole('button', {name: 'Ver vendas'});
  await opener.click();
  const dialog = page.getByRole('dialog', {name: 'Detalhamento de Vendas'});
  const close = dialog.getByRole('button', {name: 'Fechar detalhamento de vendas'});
  await expect(close).toBeFocused();
  await expect(dialog.getByText(/0 pedidos/)).toHaveCount(0);
  await expect(dialog.getByRole('button', {name: 'Exportar CSV'})).toBeDisabled();
  await expect(dialog.locator('[data-sales-skeleton]')).toBeVisible();
  if (process.env.KOMA_F_SCREENSHOTS) await page.screenshot({path: `${process.env.KOMA_F_SCREENSHOTS}/${info.project.name}-loading.png`});
  release();
  await expect(dialog.getByText('Não foi possível carregar as vendas.')).toBeVisible();
  await dialog.getByRole('button', {name: 'Tentar novamente'}).click();
  await expect(dialog.getByText('#123')).toBeVisible();
  await expect(dialog.getByRole('textbox', {name: 'Buscar vendas'})).toBeEnabled();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(info.project.use.viewport!.width);
  if (process.env.KOMA_AXE_SCRIPT) {
    await page.addScriptTag({path: process.env.KOMA_AXE_SCRIPT});
    const violations = await dialog.evaluate(async (element) => (await (window as any).axe.run(element, { runOnly: ['wcag2a','wcag2aa','wcag21a','wcag21aa'] })).violations);
    expect(violations).toEqual([]);
  }
  if (process.env.KOMA_F_SCREENSHOTS) await page.screenshot({path: `${process.env.KOMA_F_SCREENSHOTS}/${info.project.name}-loaded.png`});
  await expect(dialog.getByRole('button', {name: 'Exportar CSV'})).toBeEnabled();
  await close.focus();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('region', {name: 'Lista de vendas'})).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(dialog.getByRole('button', {name: 'Exportar CSV'})).toBeFocused();
  await page.keyboard.press('Tab');
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(opener).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await opener.click();
  await expect(dialog).toBeVisible();
  expect(await dialog.evaluate(el => getComputedStyle(el).animationName)).toBe('none');
  await page.keyboard.press('Escape');
  await expect(opener).toBeFocused();
});
