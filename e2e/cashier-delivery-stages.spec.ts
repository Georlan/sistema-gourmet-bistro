import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('delivery pronto despacha, registra o pagamento e só conclui no clique explícito', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let currentStatus = 'pendente';
  let courier: number | null = null;
  let paid = false;
  const transitions: string[] = [];
  const check = () => ({
    id: 'delivery-stages', restaurante_id: 99001, numero_pedido: 87,
    tipo: 'Delivery', identificador: 'Cliente entrega', fechada: currentStatus === 'finalizado',
    garcom_id: 'caixa-e2e', valor_pago: paid ? 47 : 0, delivery_status: currentStatus,
    delivery_taxa: 5, delivery_endereco: 'Rua de teste, 123',
    delivery_telefone: '85999999999', delivery_forma_pagamento: 'dinheiro',
    motoboy_id: courier, criado_em: new Date().toISOString(),
    lancamentos: [{ id: 'launch-stages', origem: 'cardapio', status: currentStatus }],
    itens: [{ id: 'item-stages', produto_id: '101', produto: { nome: 'Quentinha G' }, observacao: 'Opções: Bisteca, Costela, Baião, Arroz, Salada verde',
      preco_unit: 42, pago: paid, status: currentStatus === 'pronto' || currentStatus === 'transito' ? 'pronto' : 'preparando', lancamento_id: 'launch-stages' }],
  });
  await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: currentStatus === 'finalizado' ? [] : [check()] }));
  await page.route('**/comandas/delivery/pendentes', route => route.fulfill({ json: currentStatus === 'pendente' ? [check()] : [] }));
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: currentStatus === 'finalizado' ? [] : [check()] }));
  await page.route('**/comandas/motoboys/lista', route => route.fulfill({ json: [{ id: 7, nome: 'Entregador teste', ativo: true }] }));
  await page.route('**/comandas/delivery-stages/delivery/status?*', async route => {
    currentStatus = new URL(route.request().url()).searchParams.get('status_novo')!;
    transitions.push(currentStatus);
    await route.fulfill({ json: check() });
  });
  await page.route('**/comandas/delivery-stages/delivery/entregador', async route => {
    courier = route.request().postDataJSON().motoboy_id;
    const { itens, lancamentos, ...header } = check();
    await route.fulfill({ json: header });
  });
  await page.route('**/comandas/delivery-stages/delivery/despachar', async route => {
    courier = route.request().postDataJSON().motoboy_id;
    expect(courier).toBe(7);
    expect(currentStatus).toBe('pronto');
    currentStatus = 'transito';
    transitions.push(currentStatus);
    const { itens, lancamentos, ...header } = check();
    await route.fulfill({ json: header });
  });
  await page.route('**/comandas/delivery-stages/fechar', async route => {
    expect(paid).toBe(true);
    currentStatus = 'finalizado';
    transitions.push(currentStatus);
    await route.fulfill({ json: check() });
  });
  await page.route('**/caixa/comandas/delivery-stages/pagar', async route => {
    expect(currentStatus).toBe('transito');
    expect(route.request().postDataJSON().valor).toBe(47);
    paid = true;
    await route.fulfill({ json: check() });
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: /Novos pedidos/ }).click();
  await expect(page.locator('.orders-pending-card')).toContainText('Opções: Bisteca, Costela, Baião, Arroz, Salada verde');
  await page.getByRole('button', { name: 'Aceitar', exact: true }).click();
  const digital = page.locator('.orders-column--delivery');
  const closing = page.locator('.orders-column--delivery');
  const digitalTab = page.getByRole('tab', { name: /^Entregas/ });
  if (await digitalTab.isVisible()) await digitalTab.click();
  await expect(digital.getByRole('button', { name: 'Marcar como pronto', exact: true })).toBeVisible();
  await expect(closing.locator('.orders-card--closing')).toHaveCount(0);
  await expect(digital.getByRole('combobox')).toHaveCount(0);
  await expect(digital).toContainText('Opções: Bisteca, Costela, Baião, Arroz, Salada verde');
  await expect(digital).not.toContainText('Cozinha');
  await digital.locator('.orders-card--digital').click();
  await expect(page.locator('.orders-detail-modal').getByRole('combobox', { name: 'Entregador do pedido' })).toHaveCount(0);
  await page.locator('.orders-detail-modal').getByRole('button', { name: 'Fechar detalhes' }).click();
  await digital.getByRole('button', { name: 'Marcar como pronto', exact: true }).click();
  await expect(digital.locator('.orders-card--digital')).toHaveCount(0);
  const closingTab = page.getByRole('tab', { name: /^Entregas/ });
  if (await closingTab.isVisible()) await closingTab.click();
  await expect(closing.getByRole('button', { name: 'Despachar pedido', exact: true })).toBeDisabled();
  await closing.getByRole('combobox', { name: 'Entregador do pedido 87' }).selectOption('7');
  await expect(closing.getByText('R$ 47,00', { exact: true })).toBeVisible();
  await expect(closing).toContainText('Quentinha G');
  await expect(closing).toContainText('Opções: Bisteca, Costela, Baião, Arroz, Salada verde');
  await expect(closing.getByRole('button', { name: 'Despachar pedido', exact: true })).toBeEnabled();
  await closing.getByRole('button', { name: 'Despachar pedido', exact: true }).click();
  await expect(closing.locator('.orders-card--closing')).toHaveCount(1);
  await expect(closing).toContainText('Em rota');
  await expect(closing.getByRole('button', { name: 'Receber pagamento', exact: true })).toBeVisible();
  await expect(closing.getByRole('combobox')).toHaveCount(0);
  await expect(closing.getByRole('button', { name: 'Trocar entregador', exact: true })).toHaveCount(0);
  await expect(closing.getByRole('button', { name: 'Despachar pedido', exact: true })).toHaveCount(0);
  await expect(closing.getByText('R$ 47,00', { exact: true })).toBeVisible();
  await closing.getByRole('button', { name: 'Receber pagamento', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Receber pagamento' })).toBeVisible();
  await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await page.getByRole('button', { name: /Receber saldo total/i }).click();
  await expect(closing.getByRole('button', { name: 'Marcar entregue', exact: true })).toBeVisible();
  expect(paid).toBe(true);
  expect(transitions).toEqual(['aceito', 'pronto', 'transito']);
  await closing.getByRole('button', { name: 'Marcar entregue', exact: true }).click();
  await expect(page.locator('.cashier-topbar').getByTestId('cashier-status-notice')).toHaveText('Pedido #87 finalizado.');
  await expect(closing.locator('.orders-card--closing')).toHaveCount(0);
  expect(transitions).toEqual(['aceito', 'pronto', 'transito', 'finalizado']);
});


test('retirada paga continua pronta até confirmar a retirada', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let paid = false;
  let closed = false;
  let closeRequests = 0;
  const order = () => ({
    id: 'pickup-separate', restaurante_id: 99001, numero_pedido: 88,
    tipo: 'Retirada', identificador: 'Retirada separada', fechada: closed,
    valor_pago: paid ? 40 : 0, delivery_status: closed ? 'finalizado' : 'pronto',
    delivery_forma_pagamento: 'dinheiro', criado_em: new Date().toISOString(),
    lancamentos: [{ id: 'pickup-launch', origem: 'cardapio' }],
    itens: [{ id: 'pickup-item', produto_id: '101', produto: { nome: 'Quentinha' },
      preco_unit: 40, pago: paid, status: 'pronto', lancamento_id: 'pickup-launch' }],
  });
  for (const route of ['delivery/ativos', 'detalhes/todos?*']) {
    await page.route('**/comandas/' + route, call => call.fulfill({ json: closed ? [] : [order()] }));
  }
  await page.route('**/caixa/comandas/pickup-separate/pagar', async call => {
    expect(call.request().postDataJSON().valor).toBe(40);
    paid = true;
    await call.fulfill({ status: 201, json: { status: 'aprovado', valor: 40 } });
  });
  await page.route('**/comandas/pickup-separate/fechar', async call => {
    expect(paid).toBe(true);
    ++closeRequests;
    closed = true;
    await call.fulfill({ json: order() });
  });

  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible();
  const pickups = page.locator('.orders-column--digital');
  const pickupTab = page.getByRole('tab', { name: /^Retiradas/ });
  if (await pickupTab.isVisible()) await pickupTab.click();
  await pickups.getByRole('button', { name: 'Receber pagamento', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Receber pagamento' });
  await dialog.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await dialog.getByRole('button', { name: /Receber saldo total/i }).click();
  const confirm = pickups.getByRole('button', { name: 'Confirmar retirada', exact: true });
  await expect(confirm).toBeVisible();
  expect(closeRequests).toBe(0);
  expect(order().delivery_status).toBe('pronto');
  await confirm.click();
  await expect(pickups).not.toContainText('Retirada separada');
  expect(closeRequests).toBe(1);
});


test('marmitaria sem consumo local reaproveita duas etapas sem coluna de salão', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: {
    plano: 'pro', plano_efetivo: 'pro', operation_profile: 'marmitaria',
    tipos_pedido_ativos: ['delivery'], delivery_ativo: true,
    entitlements: { printing: true, kds: true, waiter_app: false },
  } }));
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: [] }));
  await page.route('**/comandas/detalhes/todos', route => route.fulfill({ json: [] }));
  await page.goto('/?view=caixa');
  const board = page.locator('.orders-board--without-salon');
  await expect(board).toBeVisible();
  await expect(page.locator('.orders-column--salon')).toHaveCount(0);
  await expect(page.locator('.orders-column--delivery')).toHaveClass(/is-mobile-active/);
  if ((page.viewportSize()?.width || 0) <= 768) {
    const boardBox = await board.boundingBox();
    const columnBox = await page.locator('.orders-column--delivery').boundingBox();
    expect(columnBox!.width).toBeGreaterThan(boardBox!.width * 0.95);
  }
  await expect(page.locator('.orders-column--delivery')).toContainText('Entregas');
  await expect(board.locator('.orders-column')).toHaveCount(1);
});

test('restaurante genérico com impressão e sem consumo local não reserva coluna nem menu Salão', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: {
    plano: 'pro', plano_efetivo: 'pro', operation_profile: 'generic',
    tipos_pedido_ativos: ['delivery', 'retirada'],
    entitlements: { printing: true, kds: true, waiter_app: true },
  } }));
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: [] }));
  await page.route('**/comandas/detalhes/todos', route => route.fulfill({ json: [] }));
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board--without-salon')).toBeVisible();
  await expect(page.locator('.orders-column--salon')).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Telas desta área' })
    .getByRole('button', { name: 'Salão', exact: true })).toHaveCount(0);
});

test('Retiradas preserva o foco e permite avançar pelo detalhe uma única vez', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  const transitions: string[] = [];
  const order = () => ({
    id: 'qa-retirada', restaurante_id: 99001, numero_pedido: 707,
    tipo: 'Retirada', identificador: 'Cliente QA', fechada: false, valor_pago: 0,
    delivery_status: transitions.at(-1) ?? 'producao', delivery_forma_pagamento: 'dinheiro',
    criado_em: new Date().toISOString(),
    lancamentos: [{ id: 'qa-l', origem: 'cardapio', status: transitions.at(-1) ?? 'producao' }],
    itens: [{ id: 'qa-item', produto_id: '101', produto: { nome: 'Prato' }, preco_unit: 10,
      status: transitions.length ? 'pronto' : 'preparando', lancamento_id: 'qa-l' }],
  });
  for (const endpoint of ['delivery/ativos', 'detalhes/todos?*']) {
    await page.route('**/comandas/' + endpoint, route => route.fulfill({ json: [order()] }));
  }
  await page.route('**/comandas/delivery/pendentes', route => route.fulfill({ json: [] }));
  await page.route('**/comandas/qa-retirada/delivery/status?*', route => {
    transitions.push(new URL(route.request().url()).searchParams.get('status_novo')!);
    return route.fulfill({ json: order() });
  });
  await page.goto('/?view=caixa');
  const card = page.locator('.orders-card--digital').filter({ hasText: 'Cliente QA' });
  await card.waitFor({ state: 'attached' });
  const tab = page.getByRole('tab', { name: /^Retiradas/ });
  if (await tab.isVisible()) await tab.click();
  await card.press('Enter');
  const detail = page.locator('.orders-detail-modal');
  await expect(detail.getByRole('button', { name: 'Fechar detalhes' })).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(card).toBeFocused();
  await card.press('Enter');
  const advance = detail.getByRole('button', { name: 'Pronto para retirada' });
  await expect(advance).toBeInViewport({ ratio: 0.99 });
  await advance.click();
  await expect(detail).toHaveCount(0);
  await expect(page.locator('.orders-card--closing').getByRole('button', { name: 'Receber pagamento' })).toBeEnabled();
  expect(transitions).toEqual(['pronto']);
});
