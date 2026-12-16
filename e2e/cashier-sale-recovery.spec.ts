import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const status of [503, 422, 502]) {
  for (const size of ['padrao', 'gigante']) {
    test(`PDV preserves cart and retry key after ${status} with ${size} text`, async ({ page }) => {
      await mockCashierBackend(page);
      await seedCashierSession(page);
      await page.addInitScript(size => localStorage.setItem('koma_font_size', size), size);
      const requests: { key: string; body: unknown }[] = [];
      await page.route('**/cardapio/modificadores/venda-direta', async route => {
        const body = route.request().postDataJSON();
        requests.push({ key: body.idempotency_key, body });
        await route.fulfill({
          status: requests.length === 1 ? status : 200,
          contentType: requests.length === 1 && status === 502 ? 'text/html' : 'application/json',
          body: requests.length > 1 ? JSON.stringify({ id: 'sale-confirmed' })
            : status === 502 ? '<html>Bad gateway</html>'
            : status === 503 ? JSON.stringify({ detail: 'Falha controlada' })
            : JSON.stringify({ detail: [
              { loc: ['body', 'itens', 0, 'modificador_ids', 0], type: 'string_type', input: 'private-id' },
              { loc: ['body', 'identificador'], type: 'missing' },
            ] }),
        });
      });
      await page.goto('/?view=caixa');
      await expect(page.locator('.orders-board')).toBeVisible();
      // The compact sales header uses the bottom navigation on phones.
      const newOrder = () => (page.viewportSize()?.width ?? 1366) < 1024
        ? page.locator('.cashier-mobile-bottom-bar').getByRole('button', { name: '+ Pedido', exact: true })
        : page.locator('.cashier-subnav').getByRole('button', { name: 'Novo pedido', exact: true });
      const showCart = async () => {
        const cart = page.getByRole('button', { name: /^Carrinho \(/ });
        if (await cart.isVisible()) await cart.click();
        await expect(page.locator('#pdv-submit-btn')).toBeVisible();
      };
      await newOrder().click();
      await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente', exact: true }).click();
      await showCart();
      if ((page.viewportSize()?.width ?? 1366) < 1280) {
        await page.locator('.cashier-pdv-cart__modality-option').filter({ hasText: 'Consumo local' }).click();
      } else {
        await page.getByRole('button', { name: 'Consumo local', exact: true }).click();
      }
      await page.locator('#pdv-target-table').click();
      await page.locator('#pdv-table-picker').getByRole('button', { name: /^Mesa 10 / }).click();
      await page.locator('#pdv-submit-btn').click();
      const message = status === 502 ? 'Falha no servidor. Tente novamente.'
        : status === 503 ? 'Falha controlada'
        : 'Revise os dados do pedido: Item 1 — Complementos: valor inválido. Nome: campo obrigatório.';
      await expect(page.getByText(`Erro ao registrar venda: ${message}`, { exact: true })).toBeVisible();
      await expect(page.getByText('[object Object]', { exact: false })).toHaveCount(0);
      await expect(page.getByText('private-id', { exact: false })).toHaveCount(0);
      await expect(page.getByText('A rede falhou.', { exact: false })).toHaveCount(0);
      expect(requests).toHaveLength(1);
      await newOrder().click();
      await showCart();
      await expect(page.locator('#pdv-target-table')).toHaveAttribute('data-table-id', '10');
      await expect(page.locator('#pdv-submit-btn').locator('..').getByText('R$ 42,00', { exact: true })).toBeVisible();
      await page.locator('#pdv-submit-btn').click();
      const topbar = page.locator('.cashier-topbar');
      if (page.viewportSize()!.width < 640) await expect(topbar).toHaveCSS('position', 'sticky');
      const notice = topbar.getByTestId('cashier-status-notice');
      await expect(notice).toHaveText('Pedido confirmado e enviado à cozinha.');
      await expect(notice).toBeVisible();
      const { x, y, width, height } = (await notice.boundingBox())!;
      const header = (await topbar.boundingBox())!;
      expect(y).toBeGreaterThanOrEqual(header.y);
      expect(y).toBeLessThanOrEqual(header.y + header.height + 8);
      expect(x).toBeGreaterThanOrEqual(0);
      expect(x + width).toBeLessThanOrEqual(page.viewportSize()!.width);
      expect(height).toBeGreaterThan(0);
      await expect(notice).toHaveCSS('pointer-events', 'none');
      expect(requests).toHaveLength(2);
      expect(requests[1]).toEqual(requests[0]);
    });
}
}
