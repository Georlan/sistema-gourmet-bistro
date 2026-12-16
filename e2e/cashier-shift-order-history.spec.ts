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
  const tabs = page.getByRole('navigation', { name: 'Visualização de pedidos do turno' });
  await expect(tabs).toBeVisible({ timeout: 20_000 });
  await expect(tabs.getByRole('button', { name: 'Ativos' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.locator('.orders-board')).toBeVisible();
  expect(seen).toEqual([]);

  await tabs.getByRole('button', { name: 'Concluídos' }).click();
  const closed = page.getByRole('region', { name: 'Pedidos concluídos' });
  await expect(closed).toContainText('Pedido #481');
  await expect(closed).toContainText('Exibindo os 50 registros mais recentes do turno.');
  await expect(page.locator('.orders-board')).toBeHidden();

  await tabs.getByRole('button', { name: 'Cancelados' }).click();
  const cancelled = page.getByRole('region', { name: 'Pedidos cancelados' });
  await expect(cancelled).toContainText('Pedido #492');
  await expect(cancelled).not.toContainText('Pedido #481');
  await tabs.getByRole('button', { name: 'Ativos' }).click();
  await expect(page.locator('.orders-board')).toBeVisible();
  expect(seen).toEqual(['concluidos', 'cancelados']);
});
