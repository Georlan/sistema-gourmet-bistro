import { expect, test, type WebSocketRoute } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { API_ORIGIN, openOperationalScenario } from './fixtures/operational';

test('KDS avança pedido aceito quando o último item fica pronto', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let status = 'aceito';
  let itemStatus = 'preparando';
  let readyWasOptIn = false;
  const check = () => ({ id:'kds-flow', restaurante_id:99001, numero_pedido:333, tipo:'Retirada', identificador:'Teste KDS', fechada:false,
    garcom_id:'caixa-e2e', valor_pago:0, delivery_status:status, delivery_telefone:'85999990000', criado_em:new Date().toISOString(),
    lancamentos:[{id:'kds-launch',origem:'cardapio',status}], itens:[{id:'kds-item',produto_id:'101',preco_unit:15,status:itemStatus,pago:false,lancamento_id:'kds-launch',produto:{id:'101',nome:'Suco KDS',preco:15}}] });
  await page.route('**/comandas/delivery/ativos', route => route.fulfill({json:[check()]}));
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({json:[check()]}));
  await page.route('**/comandas/kds-flow/delivery/status?*', async route => { status = new URL(route.request().url()).searchParams.get('status_novo')!; await route.fulfill({json:check()}); });
  await page.route('**/comandas/itens/kds-item/status?*', async route => { const url = new URL(route.request().url()); readyWasOptIn = url.searchParams.get('avancar_pedido') === 'true'; itemStatus='pronto'; if (readyWasOptIn) status='pronto'; await route.fulfill({json:{id:'kds-item',status:'pronto'}}); });
  await page.goto('/?view=caixa');
  await page.getByRole('button', {name:'Cozinha', exact:true}).first().click();
  await expect(page.getByRole('button',{name:'Iniciar preparo'})).toHaveCount(0);
  await page.getByRole('button',{name:'Marcar como pronto: Suco KDS'}).click();
  await expect.poll(() => status).toBe('pronto');
  expect(readyWasOptIn).toBe(true);
  await expect(page.getByRole('button', { name: 'Prontos 1' })).toBeVisible();
  await page.getByRole('button', { name: 'Prontos 1' }).click();
  await expect(page.locator('[data-stage="pronto"]')).toContainText('Para expedição');
  await expect(page.getByRole('button', { name: /marcar como entregue/i })).toHaveCount(0);
});


test('Salão confirma o lote e refaz apenas uma leitura; evento de outro terminal ainda atualiza', async ({ page }) => {
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket(/\/ws\//, route => { socket = route; });
  let snapshotReads = 0;
  page.on('request', request => {
    if (request.method() === 'GET' && new URL(request.url()).pathname === '/comandas/detalhes/todos') {
      snapshotReads++;
    }
  });
  const sendReady = (requestId: string) => socket!.send(JSON.stringify({
    event: 'tables_updated',
    detail: { type: 'kds_items_ready', resource: 'salon', client_request_id: requestId },
  }));

  const state = await openOperationalScenario(page, {
    subtab: 'pedidos', sameLaunch: true, statuses: ['preparando', 'preparando'],
  });
  const ready = page.getByRole('button', { name: 'Pronto para servir', exact: true });
  let started = false;
  let releaseResponse!: () => void;
  const responseGate = new Promise<void>(resolve => { releaseResponse = resolve; });
  const batches: { item_ids: string[]; client_request_id: string }[] = [];
  await page.route(`${API_ORIGIN}/comandas/kds/itens/prontos`, async route => {
    const batch = route.request().postDataJSON();
    batches.push(batch);
    sendReady(batch.client_request_id);
    started = true;
    await responseGate;
    await route.fulfill({ json: { confirmed_ids: batch.item_ids, already_ready_ids: [], delivery_status: null } });
  });

  await expect.poll(() => Boolean(socket)).toBe(true);
  const before = snapshotReads;
  await ready.click();
  try {
    await expect.poll(() => started).toBe(true);
    await expect(ready).toBeDisabled();
    await expect(ready).toBeVisible();
    // Wait out the websocket's 90 ms debounce before releasing the server acknowledgement.
    await page.waitForTimeout(150);
    expect(snapshotReads).toBe(before);
  } finally {
    releaseResponse();
  }
  await expect(ready).toBeHidden();
  expect(batches).toEqual([{
    item_ids: ['item-phase7-1', 'item-phase7-2'],
    client_request_id: expect.stringMatching(/^kds-ready-/),
  }]);
  expect(state.writes).toEqual([]);
  await expect.poll(() => snapshotReads).toBe(before + 1);
  sendReady(batches[0].client_request_id);
  await page.waitForTimeout(150);
  expect(snapshotReads).toBe(before + 1);

  sendReady('outro-terminal');
  await expect.poll(() => snapshotReads).toBe(before + 2);
});
