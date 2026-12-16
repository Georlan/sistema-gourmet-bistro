import { expect, test } from '@playwright/test';

import { API_ORIGIN, openOperationalScenario } from './fixtures/operational';

for (const outcome of ['closed', 'closed-after-stale-read', 'partial', 'error'] as const) {
  test(`checkout identifica a mesa conforme o resultado confirmado: ${outcome}`, async ({ page }) => {
    let released = false;
    await openOperationalScenario(page, { subtab: 'mesas', statuses: ['entregue', 'entregue'] });
    // Last route wins over the fixture's catch-all, falling through while occupied.
    if (outcome === 'closed' || outcome === 'closed-after-stale-read') {
      await page.route(`${API_ORIGIN}/comandas/detalhes/todos?*`, async route => {
        if (released) await route.fulfill({ json: [] });
        else await route.fallback();
      });
    }
    await page.route(`${API_ORIGIN}/mesas/`, async route => {
      if (released) await route.fulfill({ json: [
        { id: 7, nome: 'Mesa 7', capacidade: 4, status: 'livre' },
        { id: 8, nome: 'Mesa 8', capacidade: 4, status: 'livre' },
      ] });
      else await route.fallback();
    });
    let focusedReads = 0;
    if (outcome === 'closed-after-stale-read') {
      await page.route(`${API_ORIGIN}/comandas/detalhes/todos?mesa_id=7&fechada=false`, async route => {
        focusedReads += 1;
        released = true;
        await route.fulfill({ json: [] });
      });
    }
    await page.route(`${API_ORIGIN}/caixa/mesas/7/pagar`, async route => {
      const body = route.request().postDataJSON();
      if (outcome === 'error') {
        await route.fulfill({ status: 503, json: { detail: 'Falha controlada no recebimento' } });
        return;
      }
      released = outcome === 'closed';
      await route.fulfill({ status: 201, json: { valor: body.valor, status: 'aprovado' } });
    });
    await page.locator('article[data-table-status="occupied"]').getByRole('button', { name: /^Ver comanda/ }).click();
    await page.getByRole('dialog', { name: 'Mesa 07', exact: true }).getByRole('button', { name: 'Receber', exact: true }).click();
    await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
    if (outcome === 'partial') await page.getByRole('textbox', { name: /valor/i }).fill('50,00');
    await page.locator('button[type="submit"]').click();
    const closed = page.locator('.cashier-topbar__identity').getByRole('status').filter({ hasText: 'Mesa 07 fechada.' });
    if (outcome === 'closed' || outcome === 'closed-after-stale-read') {
      await expect(closed).toBeVisible();
      await expect(page.locator('article[data-table-status="occupied"]')).toHaveCount(0);
      if (outcome === 'closed-after-stale-read') expect(focusedReads).toBe(1);
    } else if (outcome === 'partial') {
      await expect(page.getByRole('status').filter({ hasText: 'Recebimento registrado na Mesa 07.' })).toBeVisible();
      await expect(closed).toHaveCount(0);
    } else {
      await expect(page.getByText('Falha controlada no recebimento', { exact: true })).toBeVisible();
      await expect(closed).toHaveCount(0);
      await expect(page.getByRole('status').filter({ hasText: 'Recebimento registrado' })).toHaveCount(0);
    }
  });
}
