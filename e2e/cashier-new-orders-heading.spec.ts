import { expect, test } from '@playwright/test';
import { openOperationalScenario } from './fixtures/operational';

test('Novos pedidos fica ao lado do mascote, sem botão duplicado na faixa do Kanban', async ({ page }) => {
  await openOperationalScenario(page);
  const header = page.locator('.cashier-topbar');
  const trigger = header.getByRole('button', { name: 'Novos pedidos', exact: true });
  await expect(trigger).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.cashier-topbar__art + button')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Novos pedidos', exact: true })).toHaveCount(1);
  await expect(page.locator('.orders-toolbar').getByRole('button', { name: /Novos pedidos/ })).toHaveCount(0);
  expect(await trigger.evaluate(el => {
    const box = el.getBoundingClientRect();
    const visible = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
    return { height: box.height, width: box.width, unobstructed: Boolean(visible && el.contains(visible)) };
  })).toEqual(expect.objectContaining({ height: expect.any(Number), width: expect.any(Number), unobstructed: true }));
  const bounds = (await trigger.boundingBox())!;
  expect(bounds.height).toBeGreaterThanOrEqual(44);
  expect(bounds.width).toBeGreaterThanOrEqual(44);
  await trigger.press('Enter');
  const panel = page.getByRole('dialog', { name: 'Novos pedidos', exact: true });
  await expect(panel).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Fechar novos pedidos' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(panel).toHaveCount(0);
  await expect(trigger).toBeFocused();
});
