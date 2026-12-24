import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark', 'light']) {
  test(`pause/reopen uses the existing backend and keyboard return in ${theme}`, async ({ page, isMobile }) => {
    await mockCashierBackend(page); await seedCashierSession(page);
    await page.addInitScript(theme => localStorage.setItem('@koma:theme', theme), theme);
    let paused = false;
    const writes: unknown[] = [];
    const status = () => ({ paused, pause_reason: null, pause_until: null, max_active_orders: null, auto_pause: false,
      counts: { analise: 1, pendente: 0, producao: 3, pronto: 2, active: 6 }, level: paused ? 'paused' : 'normal' });
    await page.route('**/api/cardapio-digital/config*', route => route.fulfill({
      json: { id: 99001, slug: 'loja-qa', status_override: 'Automático', horarios_funcionamento: [] },
    }));
    await page.route('**/api/restaurant-features/scheduled-orders', route => route.fulfill({ json: { enabled: false } }));
    await page.route('**/api/online-orders/control', route => route.fulfill({ json: status() }));
    await page.route('**/api/online-orders/pause', route => { writes.push(route.request().postDataJSON()); paused = true; return route.fulfill({ json: status() }); });
    await page.route('**/api/online-orders/resume', route => { writes.push(route.request().postDataJSON()); paused = false; return route.fulfill({ json: status() }); });
    await page.goto('/?view=caixa');
    await expect(page.locator('.orders-board')).toBeVisible();
    if (isMobile) await page.getByRole('button', { name: 'Abrir menu principal', exact: true }).click();
    await page.locator('#online-orders-emergency-trigger:visible').click();
    await page.getByRole('button', { name: 'Pausar cardápio online', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Pausar cardápio online', exact: true });
    await expect(dialog.getByRole('button', { name: 'Fechar', exact: true })).toBeFocused();
    await expect(dialog.getByRole('heading')).toHaveText('Pausar cardápio online');
    await expect(dialog).toContainText('Pedidos recebidos e conversas continuam ativos.');
    const art = dialog.locator('.ko-overlay__art');
    await expect.poll(() => art.evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    await dialog.getByRole('button', { name: '30 min', exact: true }).click();
    await expect(dialog.getByRole('button', { name: '30 min', exact: true })).toHaveAttribute('aria-pressed', 'true');
    await page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    expect(writes).toEqual([]);
    await page.getByRole('button', { name: 'Pausar cardápio online', exact: true }).click();
    await dialog.getByRole('button', { name: 'Pausar cardápio online', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(writes[0]).toMatchObject({ reason: 'Cozinha lotada', duration_minutes: 30 });
    await page.getByRole('button', { name: 'Reabrir cardápio online', exact: true }).click();
    await page.getByRole('dialog', { name: 'Reabrir cardápio online', exact: true }).getByRole('button', { name: 'Reabrir cardápio online', exact: true }).click();
    await expect(page.getByRole('button', { name: 'Pausar cardápio online', exact: true })).toBeVisible();
    expect(writes).toHaveLength(2);
  });
}

test('chat distinguishes a failed list from an empty queue and quick replies focus the composer', async ({ page }) => {
  await mockCashierBackend(page); await seedCashierSession(page);
  let fails = true;
  let sent = 0;
  await page.route('**/api/caixa/conversas', route => route.fulfill({ status: fails ? 503 : 200, json: fails ? { detail: 'Teste' } : [{
    id: 'chat-demo', pedido_id: 'order-demo', numero_pedido: 172, cliente_nome: 'Cliente de teste', tipo_pedido: 'Delivery', status_pedido: 'producao', total_pedido: 35,
    unread_count: 0, closed_at: null, updated_at: new Date().toISOString(), last_message: null,
  }] }));
  await page.route('**/api/caixa/conversas/chat-demo/feed**', route => route.fulfill({ json: { items: [], has_more: false, oldest_seq: null, latest_seq: null } }));
  await page.route('**/api/caixa/conversas/chat-demo/messages', route => { if (route.request().method() === 'POST') sent++; return route.fulfill({ json: [] }); });
  await page.goto('/?view=caixa');
  await page.locator('#btn-caixa-conversas-drawer:visible, [data-cashier-chat-entry]:visible').click();
  const dialog = page.getByRole('dialog', { name: 'Central de Mensagens dos Pedidos', exact: true });
  await expect(dialog.getByRole('alert')).toContainText('Não foi possível atualizar');
  fails = false;
  await dialog.getByRole('button', { name: 'Atualizar conversas', exact: true }).click();
  await expect(dialog.getByRole('alert')).toHaveCount(0);
  await dialog.getByRole('searchbox', { name: 'Buscar conversas' }).fill('Entrega');
  await expect(dialog.getByRole('button', { name: /Pedido #172/ })).toBeVisible();
  await dialog.getByRole('searchbox', { name: 'Buscar conversas' }).fill('');
  await dialog.getByRole('button', { name: /Pedido #172/ }).click();
  await dialog.getByRole('button', { name: 'Vou verificar', exact: true }).click();
  const response = dialog.getByRole('textbox', { name: 'Responder ao cliente', exact: true });
  await expect(response).toHaveValue('Certo, vamos verificar.');
  await expect(response).toBeFocused();
  expect(sent).toBe(0);
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(page.locator('#btn-caixa-conversas-drawer:visible, [data-cashier-chat-entry]:visible')).toBeFocused();
});

test('contador de pedidos ativos exclui conversas encerradas mesmo com mensagens pendentes', async ({ page }) => {
  await mockCashierBackend(page); await seedCashierSession(page);
  const base = { tipo_pedido: 'Delivery', total_pedido: 35, unread_count: 0, updated_at: new Date().toISOString(), last_message: null };
  await page.route('**/api/caixa/conversas?archived=true', route => route.fulfill({ json: [] }));
  await page.route('**/api/caixa/conversas', route => route.fulfill({ json: [
    { ...base, id: 'active', pedido_id: 'active', numero_pedido: 10, cliente_nome: 'Ativo', status_pedido: 'producao', closed_at: null },
    { ...base, id: 'closed', pedido_id: 'closed', numero_pedido: 11, cliente_nome: 'Encerrado', status_pedido: 'finalizado', closed_at: new Date().toISOString(), unread_count: 1 },
  ] }));
  await page.route(/\/api\/caixa\/conversas\/[^/]+\/feed/, route => route.fulfill({ json: { items: [], has_more: false, oldest_seq: null, latest_seq: null } }));
  await page.goto('/?view=caixa');
  await page.locator('#btn-caixa-conversas-drawer:visible, [data-cashier-chat-entry]:visible').click();
  const dialog = page.getByRole('dialog', { name: 'Central de Mensagens dos Pedidos', exact: true });
  await expect(dialog.getByRole('button', { name: /Pedidos ativos · 1/ })).toBeVisible();
  await expect(dialog.getByRole('button', { name: /Pedido #11/ })).toHaveCount(0);
  await dialog.getByRole('button', { name: /Arquivadas · 1/ }).click();
  await expect(dialog.getByRole('button', { name: /Pedido #11/ })).toBeVisible();
});

test('histórico real é consultado sob demanda, recupera falhas e permanece somente leitura', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  const created = new Date().toISOString();
  const base = { tipo_pedido: 'Delivery', total_pedido: 35, unread_count: 0, updated_at: created, closed_at: null, last_message: null };
  let archives = 0;
  let feeds = 0;
  const writes: string[] = [];
  page.on('request', request => {
    if (request.method() === 'POST' && request.url().includes('/api/caixa/conversas/')) writes.push(request.url());
  });
  await page.route('**/api/caixa/conversas', route => route.fulfill({ json: [
    { ...base, id: 'a', pedido_id: 'a', numero_pedido: 10, cliente_nome: 'Ativo', status_pedido: 'producao' },
    { ...base, id: 'b', pedido_id: 'b', numero_pedido: 12, cliente_nome: 'Legado', status_pedido: 'concluído', unread_count: 1 },
  ] }));
  await page.route('**/api/caixa/conversas?archived=true', route => {
    if (++archives === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: [
      { ...base, id: 'c', pedido_id: 'c', numero_pedido: 13, cliente_nome: 'Histórico', status_pedido: 'finalizado', closed_at: created },
    ] });
  });
  await page.route('**/api/caixa/conversas/c/feed**', route => {
    if (++feeds === 1) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { items: [
      { id: 'm', conversation_id: 'c', pedido_id: 'c', sender_type: 'customer', body: 'Mensagem arquivada', created_at: created, seq: 1 },
    ], has_more: false } });
  });
  await page.goto('/?view=caixa');
  const trigger = page.locator('#btn-caixa-conversas-drawer:visible, [data-cashier-chat-entry]:visible');
  const panel = page.locator('#cashier-chat-panel');
  await trigger.click();
  await expect(panel.getByRole('button', { name: /Pedidos ativos · 1/ })).toBeVisible();
  expect(archives).toBe(0);
  await panel.getByRole('button', { name: /Arquivadas/ }).click();
  await expect(panel.getByRole('alert')).toContainText('atualizar as arquivadas');
  await expect(panel.getByRole('button', { name: /Pedido #12/ })).toBeVisible();
  await panel.getByRole('button', { name: 'Atualizar conversas' }).click();
  await expect(panel.getByRole('button', { name: /Arquivadas · 2.*1 não lida/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /Pedido #10/ })).toHaveCount(0);
  await panel.getByRole('button', { name: /Pedido #13/ }).click();
  await expect(panel.getByRole('alert')).toContainText('atualizar as mensagens');
  await panel.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(panel.getByText('Mensagem arquivada')).toBeVisible();
  await expect(panel.getByText(/somente para leitura/)).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Marcar como lida' })).toHaveCount(0);
  await expect(panel.getByRole('textbox', { name: 'Responder ao cliente' })).toHaveCount(0);
  await panel.getByRole('button', { name: 'Atualizar conversas' }).click();
  await expect.poll(() => archives).toBeGreaterThanOrEqual(3);
  await expect(panel.getByText('Mensagem arquivada')).toBeVisible();
  await panel.getByRole('button', { name: 'Fechar conversas' }).click();
  await trigger.click();
  await expect(panel.getByRole('button', { name: /Pedido #10/ })).toBeVisible();
  await expect(panel.locator('h3')).toHaveCount(0);
  expect(writes).toEqual([]);
});

test('consultar mensagens e arquivadas não confirma leitura nem substitui o total global', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  const created = new Date(Date.now() - 12 * 60000).toISOString();
  const message = { id: 'm1', conversation_id: 'a', pedido_id: 'a', sender_type: 'customer', body: 'Retirada?', created_at: created, seq: 7 };
  const base = { tipo_pedido: 'Delivery', total_pedido: 35, closed_at: null, updated_at: created, last_message: message };
  let reads = 0;
  let total = 16;
  let throughSeq = '';
  await page.route('**/api/caixa/conversas/unread-count', route => route.fulfill({
    json: { total_unread: total, oldest_unread_at: created },
  }));
  await page.route('**/api/caixa/conversas', route => route.fulfill({ json: [
    { ...base, id: 'b', pedido_id: 'b', numero_pedido: 12, cliente_nome: 'Encerrado', status_pedido: 'concluído', unread_count: 1 },
    { ...base, id: 'c', pedido_id: 'c', numero_pedido: 13, cliente_nome: 'Recusado', status_pedido: 'recusado', unread_count: 2 },
    { ...base, id: 'a', pedido_id: 'a', numero_pedido: 10, cliente_nome: 'Ativo', status_pedido: 'producao', unread_count: total === 16 ? 1 : 0 },
  ] }));
  await page.route('**/api/caixa/conversas/*/feed**', route => route.fulfill({ json: { items: [message], has_more: false } }));
  await page.route('**/api/caixa/conversas/*/read**', route => {
    reads++;
    throughSeq = new URL(route.request().url()).searchParams.get('through_seq') ?? '';
    if (reads === 1) return route.fulfill({ status: 503, json: {} });
    total--;
    return route.fulfill({ json: { changed: true } });
  });
  await page.goto('/?view=caixa');
  const trigger = page.locator('#btn-caixa-conversas-drawer:visible, [data-cashier-chat-entry]:visible');
  await expect(trigger.getByRole('status')).toHaveText('16');
  await trigger.click();
  const panel = page.locator('#cashier-chat-panel');
  await expect(panel.getByRole('button', { name: /Pedidos ativos · 1/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /Arquivadas · 2.*3 não lidas/ })).toBeVisible();
  await expect(panel.getByRole('button', { name: /Pedido #1[23]/ })).toHaveCount(0);
  await expect(panel.locator('h3')).toHaveCount(0);
  await expect(panel.getByText('16 mensagens não lidas')).toBeVisible();
  await panel.getByRole('button', { name: /Pedido #10/ }).click();
  const mark = panel.getByRole('button', { name: 'Marcar como lida' });
  await expect(mark).toBeEnabled();
  expect(reads).toBe(0);
  await mark.click();
  await expect(panel.getByRole('alert')).toContainText('confirmar a leitura');
  await expect(trigger.getByRole('status')).toHaveText('16');
  await mark.click();
  await expect(trigger.getByRole('status')).toHaveText('15');
  await expect(mark).toHaveCount(0);
  expect(throughSeq).toBe('7');
  expect(reads).toBe(2);
  const input = panel.getByRole('textbox', { name: 'Responder ao cliente' });
  await input.fill('Rascunho sem envio');
  await panel.getByRole('button', { name: 'Fechar conversas' }).click();
  await trigger.click();
  await panel.getByRole('button', { name: /Pedido #10/ }).click();
  await expect(input).toHaveValue('Rascunho sem envio');
});
