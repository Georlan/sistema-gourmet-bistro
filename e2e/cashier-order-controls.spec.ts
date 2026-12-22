import { expect, test } from '@playwright/test';
import { openOperationalScenario } from './fixtures/operational';

for (const theme of ['dark', 'light']) {
  test(`search, table identity and online controls remain clear in ${theme}`, async ({ page }) => {
    await page.addInitScript(theme => localStorage.setItem('@koma:theme', theme), theme);
    await openOperationalScenario(page);
    await page.route('**/api/online-orders/control', route => route.fulfill({ json: {
      paused: false, counts: { active: 7 }, level: 'normal', auto_accept: false,
    } }));
    await page.reload();
    await expect(page.locator('.orders-board')).toBeVisible();
    await expect(page.locator('.orders-delivery-total')).toHaveCount(0);
    const search = page.getByRole('searchbox', { name: 'Buscar pedidos' });
    await search.fill('Produto inexistente 9981');
    await expect(page.locator('.orders-card')).toHaveCount(0);
    await page.getByRole('button', { name: 'Limpar busca', exact: true }).click();
    await expect(page.locator('.orders-card').first()).toBeVisible();
    const table = page.locator('.orders-column--salon .orders-card__number.is-table').first();
    await expect(table.locator('.orders-card__table-label')).toHaveText('Mesa');
    await expect(table.locator('strong')).toHaveText('07');
    const pause = page.locator('#online-orders-emergency-trigger');
    if (await pause.isVisible()) {
      // The availability indicator remains distinguishable and readable in both themes.
      const style = await pause.evaluate(el => ({ color: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
      expect(style.color).not.toBe(style.background);
      await expect(pause).toContainText('Aberta');
      await expect(pause).toHaveAttribute('data-readonly', 'true');
    }
    await page.getByRole('button', { name: 'Novos pedidos', exact: true }).click();
    await expect(page.getByRole('dialog', { name: 'Novos pedidos' }).getByRole('heading', { name: 'Novos pedidos' })).toBeVisible();
  });
}

test('auto acceptance keeps server confirmation and rolls back a refused update', async ({ page, isMobile }) => {
  await openOperationalScenario(page);
  await expect(page.locator('.orders-board')).toBeVisible();
  await expect(page.locator('.orders-auto-accept input')).toHaveCount(0);
  await expect(page.locator('.orders-auto-accept')).toHaveAttribute('data-readonly', 'true');
  let requests: unknown[] = [];
  let fail = false;
  await page.route('**/api/cardapio-digital/config*', route => route.fulfill({
    json: { id: 99001, slug: 'loja-qa', status_override: 'Automático', horarios_funcionamento: [] },
  }));
  await page.route('**/api/restaurant-features/scheduled-orders', route => route.fulfill({ json: { enabled: false } }));
  await page.route('**/api/online-orders/auto-accept', async route => {
    requests.push(route.request().postDataJSON());
    await route.fulfill({ status: fail ? 503 : 200, json: fail ? { detail: 'Indisponível no teste' } : { auto_accept: true } });
  });
  if (isMobile) await page.getByRole('button', { name: 'Abrir menu principal', exact: true }).click();
  await page.locator('#online-orders-emergency-trigger:visible').click();
  const automatic = page.getByRole('switch', { name: 'Aceitar pedidos online automaticamente' });
  await expect(automatic).toBeVisible();
  await automatic.click();
  await expect(automatic).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByTestId('online-auto-accept-state')).toHaveText('Ativo');
  fail = true;
  await automatic.click();
  await expect(page.getByText('Indisponível no teste', { exact: true })).toBeVisible();
  await expect(automatic).toHaveAttribute('aria-checked', 'true');
  expect(requests).toEqual([{ enabled: true }, { enabled: false }]);
});
