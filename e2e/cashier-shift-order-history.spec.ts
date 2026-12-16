import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('histórico do turno separa concluídos e cancelados sem misturar a fila ativa', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  const seen: string[] = [];
  await page.route('**/comandas/turno-atual/*', async route => {
    const state = new URL(route.request().url()).pathname.split('/').at(-1);
    seen.push(state ?? '');
    await route.fulfill({
      json: {
        turno: { id: 9, aberto_em: '2026-12-15T22:00:00-03:00' },
        pedidos: [{ id: `fake-${state}`, numero_pedido: state === 'cancelados' ? 492 : 481, mesa_id: null, tipo: 'Retirada', fechado_em: '2026-12-16T01:10:00-03:00' }],
        mais_resultados: state === 'concluidos',
      },
    });
  });

  await page.goto('/?view=caixa');
  const salesNav = page.getByRole('navigation', { name: 'Telas desta área' });
  const history = salesNav.getByRole('button', { name: 'Histórico', exact: true });
  await expect(history).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('.cashier-nav-children').getByRole('button', { name: 'Histórico', exact: true })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await expect(salesNav.getByRole('button', { name: 'Pedidos', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.orders-board')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Situação no histórico do turno' })).toHaveCount(0);
  expect(seen).toEqual([]);

  await history.click();
  await expect(history).toHaveAttribute('aria-current', 'page');
  const tabs = page.getByRole('navigation', { name: 'Situação no histórico do turno' });
  await expect(tabs.getByRole('button', { name: 'Concluídos' })).toHaveAttribute('aria-pressed', 'true');
  const closed = page.getByRole('region', { name: 'Pedidos concluídos' });
  await expect(closed).toContainText('Pedido #481');
  await expect(closed).toContainText('Exibindo os 50 registros mais recentes do turno.');
  await expect(page.locator('.orders-board')).toBeHidden();

  await tabs.getByRole('button', { name: 'Cancelados' }).click();
  const cancelled = page.getByRole('region', { name: 'Pedidos cancelados' });
  await expect(cancelled).toContainText('Pedido #492');
  await expect(cancelled).not.toContainText('Pedido #481');
  await salesNav.getByRole('button', { name: 'Pedidos', exact: true }).click();
  await expect(page.locator('.orders-board')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Situação no histórico do turno' })).toHaveCount(0);
  expect(seen).toEqual(['concluidos', 'cancelados']);
});
