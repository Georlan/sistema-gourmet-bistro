import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('recupera Pix aprovado sem aviso mesmo com socket aberto e uma leitura falha', async ({ page }) => {
  await page.clock.install();
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  const order = {
    id: 'qa-silent', restaurante_id: 99001, numero_pedido: 244, tipo: 'Delivery',
    identificador: 'Cliente Silencioso', fechada: false, valor_pago: 40,
    online_payment_status: 'approved', delivery_status: 'producao',
    delivery_endereco: 'Rua QA, 10', criado_em: new Date().toISOString(),
    lancamentos: [{ id: 'l1', origem: 'cardapio', status: 'producao' }],
    itens: [{ id: 'i1', lancamento_id: 'l1', produto_id: '101', produto: { nome: 'Prato' },
      preco_unit: 40, pago: true, status: 'preparando' }],
  };
  let boot = true;
  let reads = 0;
  await page.route('**/comandas/delivery/ativos', route => {
    if (boot) return route.fulfill({ json: [] });
    if (++reads === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: [order] });
  });
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible();
  await page.clock.runFor(1000);
  boot = false;
  await page.clock.fastForward(31_000);
  expect(reads).toBe(0);
  const failed = page.waitForResponse(r => r.url().endsWith('/comandas/delivery/ativos') && r.status() === 503);
  await page.clock.fastForward(42_000);
  await (await failed).finished();
  expect(reads).toBe(1);
  await page.clock.fastForward(70_000);
  const stages = page.getByRole('tablist', { name: 'Filas de atendimento' });
  if (await stages.isVisible()) await stages.getByRole('tab', { name: /Entregas/ }).click();
  const card = page.locator('.orders-card--digital').filter({ hasText: order.identificador });
  await expect(card).toBeVisible();
  await expect(card).toHaveCount(1);
  expect(reads).toBe(2);
  await page.screenshot({ path: test.info().outputPath('pix-recuperado.png') });
});
