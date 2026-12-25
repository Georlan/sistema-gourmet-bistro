import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('histórico do turno separa concluídos e cancelados sem misturar a fila ativa', async ({ page }, testInfo) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  const seen: string[] = [];
  await page.route('**/comandas/turno-atual/*', async route => {
    const state = new URL(route.request().url()).pathname.split('/').at(-1);
    seen.push(state ?? '');
    await route.fulfill({
      json: {
        turno: { id: 9, aberto_em: '2026-12-15T22:00:00-03:00' },
        pedidos: [
          { id: `fake-${state}`, numero_pedido: state === 'cancelados' ? 492 : 481, mesa_id: null, tipo: 'Retirada', fechado_em: '2026-12-16T01:10:00-03:00' },
          { id: `fake-mesa-${state}`, numero_pedido: 479, mesa_id: 12, tipo: 'Consumo no Local', fechado_em: '2026-12-16T00:08:00-03:00' },
          { id: `fake-delivery-${state}`, numero_pedido: 474, mesa_id: null, tipo: 'Delivery', fechado_em: '2026-12-15T23:52:00-03:00' },
        ],
        mais_resultados: state === 'concluidos',
      },
    });
  });

  await page.goto('/?view=caixa');
  const salesNav = page.getByRole('navigation', { name: 'Telas desta área' });
  const history = salesNav.getByRole('button', { name: 'Histórico', exact: true });
  await expect(history).toBeVisible({ timeout: 20_000 });
  if (page.viewportSize()!.width >= 1024) {
    const children = page.locator('.cashier-nav-children .cashier-nav-child');
    await expect.poll(()=>children.evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-navigation-child-id')))).toEqual(await salesNav.locator('.cashier-subnav__button').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-navigation-id'))));
    await expect(salesNav.locator('[data-navigation-id="vendas_historico"]')).toBeVisible();
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth)).toBe(true);
  await expect(salesNav.getByRole('button', { name: 'Pedidos', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('.orders-board')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Situação no histórico do turno' })).toHaveCount(0);
  expect(seen).toEqual([]);

  await history.click();
  await expect(history).toHaveAttribute('aria-current', 'page');
  if(page.viewportSize()!.width>=1024) await expect(page.locator('.cashier-nav-child[data-navigation-child-id=vendas_historico]')).toHaveAttribute('aria-current','page');
  const tabs = page.getByRole('navigation', { name: 'Situação no histórico do turno' });
  await expect(tabs.getByRole('button', { name: 'Concluídos' })).toHaveAttribute('aria-pressed', 'true');
  const closed = page.getByRole('region', { name: 'Pedidos concluídos' });
  await expect(closed).toContainText('Pedido #481');
  await expect(closed.getByRole('list', { name: 'Pedidos concluídos' }).getByRole('listitem')).toHaveCount(3);
  await expect(closed.getByRole('listitem').filter({ hasText: 'Mesa 12' })).toContainText('Comanda #479');
  const geometry = await closed.evaluate(el => ({ width: el.clientWidth, scrollWidth: el.scrollWidth, viewport: document.documentElement.clientWidth, page: document.documentElement.scrollWidth }));
  expect(geometry.scrollWidth).toBeLessThanOrEqual(geometry.width);
  expect(geometry.page).toBeLessThanOrEqual(geometry.viewport);
  if (geometry.viewport >= 1366) expect(geometry.width).toBeGreaterThan(850);
  if (process.env.KOMA_HISTORY_CAPTURE) await page.screenshot({ path: testInfo.outputPath('historico-concluidos.png') });
  await expect(closed).toContainText('Exibindo os 50 registros mais recentes do turno.');
  await expect(page.locator('.orders-board')).toBeHidden();

  await tabs.getByRole('button', { name: 'Cancelados' }).click();
  const cancelled = page.getByRole('region', { name: 'Pedidos cancelados' });
  await expect(cancelled).toContainText('Pedido #492');
  await expect(cancelled).not.toContainText('Pedido #481');
  await expect(cancelled).toContainText('Apenas cancelamentos integrais e pedidos recusados.');
  if (process.env.KOMA_HISTORY_CAPTURE) await page.screenshot({ path: testInfo.outputPath('historico-cancelados.png') });
  await salesNav.getByRole('button', { name: 'Pedidos', exact: true }).click();
  await expect(page.locator('.orders-board')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Situação no histórico do turno' })).toHaveCount(0);
  expect(seen).toEqual(['concluidos', 'cancelados']);
});

test('histórico mantém controles no erro e distingue turno vazio depois de tentar novamente', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let reads = 0;
  await page.route('**/comandas/turno-atual/concluidos', route => {
    reads += 1;
    return reads === 1 ? route.fulfill({ status: 503, json: { detail: 'Falha temporária' } })
      : route.fulfill({ json: { turno: { id: 12, aberto_em: '2026-12-15T23:00:00-03:00' }, pedidos: [], mais_resultados: false } });
  });
  await page.goto('/?view=caixa');
  await page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Histórico', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Não foi possível carregar o histórico do turno.' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Situação no histórico do turno' })).toBeVisible();
  await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(page.getByText('Nenhum pedido concluído neste turno.', { exact: true })).toBeVisible();
  expect(reads).toBe(2);
});
