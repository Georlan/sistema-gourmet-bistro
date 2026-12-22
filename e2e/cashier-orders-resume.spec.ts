import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { wait, release };
}

async function setup(page: Page) {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/api/online-orders/control', route => route.fulfill({ json: { auto_accept: true } }));
}

test('sem turno não oferece ações e o aceite espera a política da loja', async ({ page }) => {
  await setup(page);
  const shift = barrier();
  const control = barrier();
  for (const path of ['turno/atual', 'turno-atual/resumo']) {
    await page.route('**/caixa/' + path, async route => { await shift.wait; await route.fallback(); });
  }
  await page.route('**/api/online-orders/control', async route => { await control.wait; await route.fallback(); });
  await page.goto('/?view=caixa');
  await expect(page.getByTestId('cashier-shift-blocker')).toBeVisible();
  await expect(page.locator('.orders-toolbar')).toHaveCount(0);
  shift.release();
  const indicator = page.locator('.orders-auto-accept');
  await expect(indicator).toHaveAttribute('data-readonly', 'true');
  await expect(indicator).not.toContainText('Manual');
  control.release();
  await expect(indicator).toHaveAttribute('data-auto-accept', 'true');
  await expect(indicator).toContainText('Ativo');
});

test('a leitura anterior ao aviso não reverte a política atual', async ({ page }) => {
  await setup(page);
  const slow = barrier();
  const started = barrier();
  let reads = 0;
  await page.route('**/api/online-orders/control', async route => {
    const first = ++reads === 1;
    if (first) { started.release(); await slow.wait; }
    await route.fulfill({ json: { auto_accept: !first } });
  });
  await page.goto('/?view=caixa');
  await started.wait;
  const indicator = page.locator('.orders-auto-accept');
  await expect(indicator).toBeAttached();
  await page.evaluate(() => window.dispatchEvent(new Event('koma_online_order_control_updated')));
  await expect(indicator).toHaveAttribute('data-auto-accept', 'true');
  const stale = page.waitForResponse('**/api/online-orders/control');
  slow.release();
  await (await stale).finished();
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(indicator).toHaveAttribute('data-auto-accept', 'true');
});

test('voltar de Preparo conserva a fila e a rolagem, sem reler pedidos', async ({ page }) => {
  await setup(page);
  const mobile = page.viewportSize()!.width < 1024;
  let reads = 0;
  await page.route('**/comandas/delivery/ativos', route => {
    reads++;
    return route.fulfill({ json: Array.from({ length: 12 }, (_, i) => ({
      id: 'retirada-' + i, numero_pedido: 100 + i, tipo: 'Retirada', identificador: 'Retirada QA ' + i,
      delivery_status: 'aceito', fechada: false, valor_pago: 0, criado_em: new Date().toISOString(),
      itens: [{ id: 'item-' + i, produto: { nome: 'Prato' }, preco_unit: 12, pago: false, status: 'preparando' }],
    })) });
  });
  await page.goto('/?view=caixa');
  const lane = mobile ? page.getByRole('tab', { name: /Retiradas/ })
    : page.locator('.orders-desktop-filters button').filter({ hasText: 'Retiradas' });
  await lane.click();
  const body = page.locator(mobile ? '.orders-workspace__scroll-region' : '.orders-column--digital .orders-column__body');
  await body.evaluate(el => { el.scrollTop = 286; });
  await expect(body).toHaveJSProperty('scrollTop', 286);
  const initialReads = reads;
  await page.getByText(/^(Preparo|Cozinha)$/).filter({ visible: true }).last().click();
  await expect(body).toHaveCount(0);
  await page.getByText('Pedidos', { exact: true }).filter({ visible: true }).last().click();
  await expect(page.locator('.orders-column--digital')).toBeVisible();
  await expect(body).toHaveJSProperty('scrollTop', 286);
  expect(reads).toBe(initialReads);
});

test('um aviso digital invalida a leitura antiga sem esvaziar a fila entre respostas', async ({ page }) => {
  await setup(page);
  const old = barrier();
  const current = barrier();
  const started = barrier();
  const trailing = barrier();
  let hold = false;
  let reads = 0;
  const order = {
    id: 'retirada-qa', numero_pedido: 110, tipo: 'Retirada', identificador: 'Retirada QA',
    delivery_status: 'aceito', fechada: false, valor_pago: 0, criado_em: new Date().toISOString(),
    itens: [{ id: 'item-qa', produto: { nome: 'Prato' }, preco_unit: 12, pago: false, status: 'preparando' }],
  };
  await page.route('**/comandas/delivery/ativos', async route => {
    if (!hold) return route.fulfill({ json: [order] });
    if (++reads === 1) {
      started.release();
      await old.wait;
      return route.fulfill({ json: [] });
    }
    trailing.release();
    await current.wait;
    await route.fulfill({ json: [{ ...order, delivery_status: 'pronto' }] });
  });
  await page.goto('/?view=caixa');
  const card = page.locator('.orders-column--digital .orders-card__state');
  await expect(card).toHaveAttribute('data-state', 'aceito');
  hold = true;
  const notify = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('koma_orders_updated', {
    detail: { resources: ['digital'] },
  })));
  await notify();
  await started.wait;
  await notify();
  old.release();
  await trailing.wait;
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
  await expect(card).toHaveAttribute('data-state', 'aceito');
  current.release();
  await expect(card).toHaveAttribute('data-state', 'pronto');
  expect(reads).toBe(2);
});

test('sem rede mantém o pedido visível e bloqueia avanço até a reconciliação HTTP', async ({ page, context }) => {
  await setup(page);
  const order = {
    id: 'retirada-rede', numero_pedido: 123, tipo: 'Retirada', identificador: 'Retirada de teste',
    delivery_status: 'aceito', fechada: false, valor_pago: 0, criado_em: new Date().toISOString(),
    itens: [{ id: 'item-rede', produto: { nome: 'Prato' }, preco_unit: 12, pago: false, status: 'preparando' }],
  };
  const response = barrier();
  let resuming = false;
  let reads = 0;
  await page.route('**/comandas/delivery/ativos', async route => {
    if (resuming) {
      reads++;
      await response.wait;
    }
    await route.fulfill({ json: [order] });
  });
  await page.goto('/?view=caixa');
  if (page.viewportSize()!.width < 1024) await page.getByRole('tab', { name: /Retiradas/ }).click();
  const action = page.getByRole('button', { name: /Pronto para retirada/ });
  await expect(action).toBeEnabled();
  await context.setOffline(true);
  await expect(page.getByRole('alert').filter({ hasText: 'Sem rede' })).toBeVisible();
  await expect(action).toBeDisabled();
  resuming = true;
  await context.setOffline(false);
  await expect.poll(() => reads).toBe(1);
  await expect(action).toBeDisabled();
  response.release();
  await expect(action).toBeEnabled();
  await expect(page.locator('.orders-card--digital')).toHaveCount(1);
  expect(reads).toBe(1);
});

test('avisos contínuos não impedem a leitura seguinte de atualizar a fila', async ({ page }) => {
  await setup(page);
  const held = [barrier(), barrier(), barrier()];
  let inBurst = false;
  let reads = 0;
  await page.route('**/comandas/delivery/ativos', async route => {
    const index = inBurst ? reads++ : -1;
    if (held[index]) await held[index].wait;
    await route.fulfill({ json: [{
      id: 'retirada-rajada', numero_pedido: 97, tipo: 'Retirada', identificador: 'Retirada QA',
      delivery_status: index < 1 ? 'aceito' : 'pronto', fechada: false, valor_pago: 0, criado_em: new Date().toISOString(),
      itens: [{ id: 'item-qa', produto: { nome: 'Prato' }, preco_unit: 12, pago: false, status: 'preparando' }],
    }] });
  });
  await page.goto('/?view=caixa');
  const card = page.locator('.orders-column--digital .orders-card__state');
  await expect(card).toHaveAttribute('data-state', 'aceito');
  inBurst = true;
  const hint = () => page.evaluate(() => window.dispatchEvent(new CustomEvent('koma_orders_updated', {
    detail: { resources: ['digital'] },
  })));
  try {
    await hint();
    for (let index = 0; index < 2; index++) {
      await expect.poll(() => reads).toBe(index + 1);
      await hint();
      held[index].release();
    }
    await expect.poll(() => reads).toBe(3);
    await expect(card).toHaveAttribute('data-state', 'pronto', { timeout: 1500 });
    await expect(card).toHaveCount(1);
  } finally {
    held.forEach(gate => gate.release());
  }
});

test('rajada no bootstrap libera a fila e repassa o último aviso ao Caixa', async ({ page }) => {
  await setup(page);
  const held = [barrier(), barrier(), barrier()];
  let reads = 0;
  // The development build can abort the first StrictMode effect. Start the
  // burst on the latest pending request, without assuming a request count.
  let phase = 0;
  await page.route('**/comandas/delivery/ativos', async route => {
    const index = phase;
    reads++;
    await held[index].wait;
    await route.fulfill({ json: [{
      id: 'inicial-qa', numero_pedido: 91, tipo: 'Retirada', identificador: 'Retirada QA',
      delivery_status: index === 2 ? 'pronto' : 'aceito', fechada: false, valor_pago: 0, criado_em: new Date().toISOString(),
      itens: [{ id: 'item-qa', produto: { nome: 'Prato' }, preco_unit: 12, pago: false, status: 'preparando' }],
    }] });
  });
  await page.goto('/?view=caixa');
  await expect.poll(() => reads).toBeGreaterThan(0);
  const card = page.locator('.orders-column--digital .orders-card__state');
  try {
    for (const index of [0, 1]) {
      const before = reads;
      await page.evaluate(() => window.dispatchEvent(new CustomEvent('koma_orders_updated', {
        detail: { resources: ['digital'] },
      })));
      phase++;
      held[index].release();
      await expect.poll(() => reads).toBeGreaterThan(before);
    }
    await expect(card).toHaveAttribute('data-state', 'aceito', { timeout: 2500 });
    held[2].release();
    await expect(card).toHaveAttribute('data-state', 'pronto');
  } finally {
    held.forEach(gate => gate.release());
  }
});
