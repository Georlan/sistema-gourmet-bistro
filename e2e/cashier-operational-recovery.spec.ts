import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function prepareCashier(page: Page) {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
}

test('abertura monta a fila de aceite com uma única consulta de pedidos digitais', async ({ page }) => {
  await prepareCashier(page);
  let pendingReads = 0;
  await page.route('**/comandas/delivery/pendentes', async route => {
    pendingReads++;
    await route.fulfill({ status: 503, json: {} });
  });
  const order = {
    id: 'delivery-bootstrap-qa', numero_pedido: 618, tipo: 'Delivery', fechada: false,
    identificador: 'Entrega de bancada', criado_em: new Date().toISOString(),
    delivery_status: 'pendente', delivery_endereco: 'Rua de teste',
    lancamentos: [{ id: 'launch-bootstrap-qa', origem: 'cardapio' }],
    itens: [{
      id: 'item-bootstrap-qa', lancamento_id: 'launch-bootstrap-qa', produto_id: '101',
      produto: { nome: 'Produto de bancada' }, status: 'pendente', preco_unit: 23,
    }],
  };
  await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: [order] }));
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible();
  expect(pendingReads).toBe(0);
  await page.getByRole('button', { name: /^Novos pedidos/ }).click();
  await expect(page.getByRole('dialog', { name: 'Novos pedidos' })).toContainText('Entrega de bancada');
});

test('contador do chat recupera uma falha temporária sem nova interação', async ({ page }) => {
  await prepareCashier(page);
  let refreshing = false;
  let refreshReads = 0;
  await page.route('**/api/caixa/conversas/unread-count', async route => {
    if (!refreshing) return route.fulfill({ json: { total_unread: 2 } });
    if (++refreshReads === 1) return route.fulfill({ status: 503, json: {} });
    await route.fulfill({ json: { total_unread: 3 } });
  });
  await page.route('**/api/caixa/conversas/events', route =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto('/?view=caixa');
  await page.bringToFront();
  const chat = page.locator('#btn-caixa-conversas-drawer:visible, [data-cashier-chat-entry]:visible');
  await expect(chat).toHaveAccessibleName(/2 mensagens não lidas/);
  refreshing = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect.poll(() => refreshReads).toBe(1);
  await expect(chat).toHaveAccessibleName(/2 mensagens não lidas/);
  await expect(chat).toHaveAccessibleName(/3 mensagens não lidas/, { timeout: 4000 });
  expect(refreshReads).toBe(2);
});

test('a fila existente fica disponível durante falha e o botão consulta novamente', async ({ page }) => {
  await prepareCashier(page);
  let offline = false;
  let reads = 0;
  await page.route('**/comandas/delivery/ativos', async route => {
    reads++;
    await route.fulfill(offline ? { status: 503, json: {} } : { json: [] });
  });
  await page.goto('/?view=caixa');
  const board = page.locator('.orders-board');
  await expect(board).toBeVisible();
  offline = true;
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('koma_orders_updated', {
    detail: { resources: ['digital'] },
  })));
  const warning = page.getByRole('alert').filter({ hasText: /Pedidos digitais desatualizados/ });
  await expect(warning).toBeVisible();
  await expect(board).toBeVisible();
  const readsAfterFailure = reads;
  offline = false;
  await warning.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(warning).toHaveCount(0);
  await expect(page.getByRole('status').filter({ hasText: /Atualizando pedidos digitais/ })).toHaveCount(0);
  await expect(board).toBeVisible();
  expect(reads).toBeGreaterThan(readsAfterFailure);
});

test('filas de Pedidos permitem navegar com teclado e deixam o nome visível a 390 px', async ({ page }) => {
  await prepareCashier(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/?view=caixa');
  const queues = page.getByRole('tablist', { name: 'Filas de atendimento' });
  const last = queues.getByRole('tab', { name: /^Entregas/ });
  await expect(last.getByText('Entregas', { exact: true })).toBeVisible();
  await expect(last).toHaveAttribute('tabindex', '-1');
  const active = queues.locator('[aria-selected="true"]');
  await active.press('End');
  await expect(last).toBeFocused();
  await expect(last).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByRole('region', { name: 'Entregas', exact: true })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
});

async function actionContrast(button: Locator) {
  return button.evaluate(el => {
    const style = getComputedStyle(el);
    const context = document.createElement('canvas').getContext('2d')!;
    function luminance(color: string) {
      context.clearRect(0, 0, 1, 1);
      context.fillStyle = color;
      context.fillRect(0, 0, 1, 1);
      const [r, g, b] = Array.from(context.getImageData(0, 0, 1, 1).data).map(channel => {
        const v = channel / 255;
        return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    }
    const fg = luminance(style.color);
    const bg = luminance(style.backgroundColor);
    return (Math.max(fg, bg) + 0.05) / (Math.min(fg, bg) + 0.05);
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`confirmação de dinheiro tem botão legível e de 44 px no tema ${theme}`, async ({ page }) => {
    await prepareCashier(page);
    await page.addInitScript(value => localStorage.setItem('@koma:theme', value), theme);
    await page.route('**/caixa/pagamentos/pendentes', route => route.fulfill({ json: [
      { id: 'payment-qa', comanda_id: 'check-qa', valor: 15, nome_cliente: 'Operador de bancada' },
    ] }));
    await page.goto('/?view=caixa');
    const button = page.getByRole('button', { name: /^Confirmar recebimento$/i });
    await expect(button).toBeVisible();
    expect(await actionContrast(button)).toBeGreaterThanOrEqual(4.5);
    expect((await button.boundingBox())?.height).toBeGreaterThanOrEqual(44);
  });
}
