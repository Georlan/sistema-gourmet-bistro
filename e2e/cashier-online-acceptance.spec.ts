import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function setup(page: Page, options: { count?: number; payment?: string; change?: number | null; fail?: boolean; hold?: boolean; pickup?: boolean; scheduledFor?: string; printFailure?: boolean } = {}) {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let socket: WebSocketRoute;
  await page.routeWebSocket(/\/ws\//, ws => { socket = ws; ws.onMessage(() => {}); });
  const statuses = new Map(Array.from({ length: options.count ?? 1 }, (_, i) => [`online-${i + 1}`, 'pendente']));
  let recoveryRequests = 0;
  let acceptRequests = 0;
  let firstPrintFailed = false;
  const check = (id: string) => ({
    id, restaurante_id: 99001, numero_pedido: Number(id.split('-')[1]) + 100,
    tipo: options.pickup ? 'Retirada' : 'Delivery', identificador: `Cliente ${id}`, fechada: false,
    garcom_id: 'caixa-e2e', valor_pago: 0, delivery_status: statuses.get(id),
    delivery_taxa: 5, delivery_endereco: 'Rua de teste, 123', delivery_telefone: '85999999999',
    delivery_forma_pagamento: options.payment ?? 'dinheiro', delivery_troco_para: options.change === undefined ? 50 : options.change,
    criado_em: new Date().toISOString(),
    scheduled_for: options.scheduledFor || null,
    impressao_primeira_via_falhou: firstPrintFailed,
    lancamentos: [{ id: `launch-${id}`, origem: 'cardapio', status: statuses.get(id) }],
    itens: [{ id: `item-${id}`, produto_id: '101', produto: { nome: 'Prato de teste' },
      preco_unit: 42, pago: false, status: 'preparando', lancamento_id: `launch-${id}` }],
  });
  const all = () => [...statuses.keys()].map(check);
  await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: all() }));
  await page.route('**/comandas/delivery/pendentes', route => route.fulfill({ json: all().filter(c => c.delivery_status === 'pendente') }));
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: all() }));
  let release = () => {};
  const gate = options.hold ? new Promise<void>(resolve => { release = resolve; }) : Promise.resolve();
  let requested = false;
  await page.route('**/comandas/online-*/delivery/status?*', async route => {
    requested = true;
    acceptRequests++;
    await gate;
    const id = new URL(route.request().url()).pathname.split('/')[2];
    if (options.fail) await route.fulfill({ status: 503, json: { detail: 'Falha de teste no aceite' } });
    else {
      statuses.set(id, new URL(route.request().url()).searchParams.get('status_novo')!);
      firstPrintFailed = Boolean(options.printFailure);
      await route.fulfill({ json: check(id) });
    }
  });
  await page.route('**/comandas/online-1/imprimir-recibo?*', async route => {
    expect(route.request().method()).toBe('POST');
    expect(new URL(route.request().url()).searchParams.get('recuperar_primeira_via')).toBe('true');
    recoveryRequests++;
    firstPrintFailed = false;
    await route.fulfill({ json: { status: 'success', job_id: 'print-qa-1' } });
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: /Novos pedidos/ }).click();
  await expect(page.locator('.orders-pending-card')).toHaveCount(options.count ?? 1);
  return { release, requested: () => requested, recoveries: () => recoveryRequests, accepts: () => acceptRequests, arrive: () => {
    statuses.set('online-2', 'pendente');
    socket!.send(JSON.stringify({ event: 'tables_updated' }));
  } };
}

for (const payment of ['dinheiro', 'pix']) {
  test(`card mostra pagamento ${payment} e troco somente em dinheiro`, async ({ page }) => {
    await setup(page, { payment });
    const card = page.locator('.orders-pending-card');
    await expect(card).toContainText(payment === 'dinheiro' ? 'Dinheiro' : 'Pix');
    await expect(card).toContainText('Rua de teste, 123');
    if (payment === 'dinheiro') await expect(card).toContainText('Troco para R$ 50,00');
    else await expect(card).not.toContainText('Troco para');
    await expect(card.getByRole('button', { name: 'Aceitar', exact: true })).toBeEnabled();
  });
}

test('dinheiro sem solicitação não inventa troco', async ({ page }) => {
  await setup(page, { change: null });
  await expect(page.locator('.orders-pending-card')).not.toContainText('Troco para');
});

test('aceita dois pedidos e fecha painel apenas após confirmação do último', async ({ page }) => {
  await setup(page, { count: 2 });
  await page.locator('.orders-pending-card').first().getByRole('button', { name: 'Aceitar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toBeVisible();
  await expect(page.locator('.orders-pending-card')).toHaveCount(1);
  await page.locator('.orders-pending-card').getByRole('button', { name: 'Aceitar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toHaveCount(0);
  await expect(page.locator('.orders-card--digital')).toHaveCount(2);
});

test('aguarda confirmação antes de fechar e mantém painel em falha', async ({ page }) => {
  const state = await setup(page, { fail: true, hold: true });
  await page.getByRole('button', { name: 'Aceitar', exact: true }).click();
  await expect.poll(state.requested).toBe(true);
  await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toBeVisible();
  state.release();
  await expect(page.locator('.orders-pending-card')).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Aceitar', exact: true })).toBeEnabled();
});

test('pedido novo durante aceite mantém painel aberto', async ({ page }) => {
  const state = await setup(page, { hold: true });
  await page.getByRole('button', { name: 'Aceitar', exact: true }).click();
  await expect.poll(state.requested).toBe(true);
  state.arrive();
  await expect(page.locator('.orders-pending-card')).toContainText('Cliente online-2');
  state.release();
  await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toBeVisible();
  await expect(page.locator('.orders-pending-card')).toHaveCount(1);
});


test('última retirada exibe troco e volta ao Kanban somente depois do aceite confirmado', async ({ page }) => {
  const state = await setup(page, { pickup: true, hold: true });
  await expect(page.locator('.orders-pending-card')).toContainText('Troco para R$ 50,00');
  if (process.env.ACCEPTANCE_SCREENSHOT) await page.screenshot({ path: process.env.ACCEPTANCE_SCREENSHOT });
  await page.getByRole('button', { name: 'Aceitar', exact: true }).click();
  await expect.poll(state.requested).toBe(true);
  await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toBeVisible();
  state.release();
  await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toHaveCount(0);
  await expect(page.locator('.orders-card--digital')).toContainText('Cliente online-1');
});


test.describe('horário do pedido agendado', () => {
  test.use({ timezoneId: 'America/Fortaleza' });

test('pedido agendado chega no painel online com data e horário antes do preparo', async ({ page }) => {
  await setup(page, { scheduledFor: '2026-10-10T14:30:00Z' });
  const card = page.locator('.orders-pending-card');
  await expect(card).toContainText('Agendado para');
  await expect(card).toContainText('10/10/2026');
  await expect(card).toContainText('11:30');
  await expect(card.getByRole('button', { name: 'Aceitar', exact: true })).toBeEnabled();
});

});

test('aceite com resposta compacta não exibe somente a taxa enquanto atualiza', async ({ page }) => {
  await setup(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/comandas/delivery/ativos', async route => { await gate; await route.fulfill({ json: [] }).catch(() => {}); });
  await page.route('**/comandas/delivery/pendentes', async route => { await gate; await route.fulfill({ json: [] }).catch(() => {}); });
  await page.route('**/comandas/online-1/delivery/status?*', route => route.fulfill({ json: {
    id: 'online-1', tipo: 'Delivery', identificador: 'Cliente online-1', fechada: false,
    delivery_status: 'aceito', delivery_taxa: 5, valor_pago: 0,
  } }));
  try {
    await page.getByRole('button', { name: 'Aceitar', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toHaveCount(0);
    const card = page.locator('.orders-card--digital').filter({ hasText: 'Cliente online-1' });
    await expect(card).toContainText('R$ 47,00');
    await expect(card).not.toContainText('R$ 5,00');
  } finally { release(); }
});

test('entrega concluída com saldo não oferece cancelamento incompatível', async ({ page }) => {
  await mockCashierBackend(page); await seedCashierSession(page);
  const order = { id: 'delivered-open', restaurante_id: 99001, numero_pedido: 99, tipo: 'Delivery', identificador: 'Cliente entregue', fechada: false, valor_pago: 0, delivery_status: 'finalizado', delivery_taxa: 5, delivery_endereco: 'Rua Teste', criado_em: new Date().toISOString(), lancamentos: [{ id: 'delivered-launch', origem: 'cardapio', status: 'finalizado' }], itens: [{ id: 'delivered-item', produto_id: '101', produto: { nome: 'Prato' }, preco_unit: 42, pago: false, status: 'pronto', lancamento_id: 'delivered-launch' }] };
  await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: [order] }));
  await page.route('**/comandas/delivery/pendentes', route => route.fulfill({ json: [] }));
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: [order] }));
  await page.goto('/?view=caixa');
  const receivedTab = page.getByRole('tab', { name: /Entregas/i });
  if ((page.viewportSize()?.width || 1366) <= 768) await receivedTab.click();
  await page.getByRole('button', { name: /pedido 99, ver detalhes/i }).click();
  const detail = page.locator('.orders-detail-modal');
  await expect(detail.getByRole('button', { name: 'Cancelar pedido', exact: true })).toHaveCount(0);
  await expect(detail).toContainText('Entrega concluída');
});


test('Kanban mantém a falha após recarregar e recupera a primeira via sem aceitar de novo', async ({ page }) => {
  const state = await setup(page, { pickup: true, printFailure: true });
  await page.getByRole('button', { name: 'Aceitar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Novos pedidos' })).toHaveCount(0);
  const card = page.locator('.orders-card--digital').filter({ hasText: 'Cliente online-1' });
  await expect(card).toContainText('Via de produção não enfileirada');
  await page.reload();
  if ((page.viewportSize()?.width || 1366) <= 768) {
    await page.getByRole('tab', { name: /Retiradas 1/ }).click();
  }
  await expect(card).toBeVisible();
  await expect(card).toContainText('Via de produção não enfileirada');
  await page.getByRole('button', { name: /pedido 101, ver detalhes/ }).click();
  await expect(page.getByRole('dialog').getByRole('button', { name: 'Recuperar via de produção' })).toBeVisible();
  await page.getByRole('button', { name: 'Fechar detalhes' }).click();
  await card.getByRole('button', { name: 'Recuperar via de produção' }).click();
  await expect(card).not.toContainText('Via de produção não enfileirada');
  await expect(card.getByRole('button', { name: 'Recuperar via de produção' })).toHaveCount(0);
  expect(state.recoveries()).toBe(1);
  expect(state.accepts()).toBe(1);
});
