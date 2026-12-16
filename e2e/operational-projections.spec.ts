import { expect, Page, test } from '@playwright/test';
import { PRINT_ACTION_UNCONFIRMED } from '../src/utils/printActionRequest';

import { API_ORIGIN, openOperationalScenario, showStage } from './fixtures/operational';

test('checkout mantém a mesma tentativa após erro e bloqueia submits concorrentes', async ({ page }) => {
  await openOperationalScenario(page);
  const payments: { payload: Record<string, unknown>; authorization: string | undefined }[] = [];
  let releaseFirst!: () => void;
  const firstResponse = new Promise<void>(resolve => { releaseFirst = resolve; });
  await page.route(`${API_ORIGIN}/caixa/mesas/7/pagar`, async route => {
    payments.push({ payload: route.request().postDataJSON(), authorization: route.request().headers().authorization });
    const first = payments.length === 1;
    if (first) await firstResponse;
    await route.fulfill({
      status: first ? 503 : 200, contentType: 'application/json',
      body: JSON.stringify(first ? { detail: 'Falha controlada no pagamento' } : { ok: true }),
    });
  });
  await showStage(page, 'Mesas');
  await page.locator('.orders-card--closing').getByRole('button', { name: 'Receber mesa' }).click();
  const submit = page.locator('form button[type="submit"]').filter({ hasText: /Receber|Lançar|Processando/ });
  await expect(submit).toBeEnabled();
  await page.getByText('Prato da segunda rodada', { exact: true }).click();
  await page.getByRole('button', { name: 'Pix', exact: true }).click();
  // Two submit events in the same JS task exercise the synchronous ref guard,
  // independently from the disabled button set by React on the next render.
  await submit.evaluate(button => {
    const form = (button as HTMLButtonElement).form!;
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
  });
  await expect.poll(() => payments.length).toBe(1);
  await expect(page.locator('form button[type="submit"]').filter({ hasText: /Processando|Receber|Lançar/ })).toBeDisabled();
  expect(payments[0].authorization).toBe('Bearer phase7-fixture-token');
  expect(payments[0].payload).toMatchObject({
    valor: 48, metodo: 'pix', incluir_taxa_servico: false, item_ids: ['item-phase7-2'],
  });
  expect(payments[0].payload.idempotency_key).toEqual(expect.any(String));
  releaseFirst();
  await expect(page.getByText('Falha controlada no pagamento', { exact: true })).toBeVisible();
  await expect(submit).toBeEnabled();
  await submit.click();
  await expect.poll(() => payments.length).toBe(2);
  expect(payments[1]).toEqual(payments[0]);
  await expect(page.getByText('Checkout / Caixa', { exact: true })).toHaveCount(0);
});

for (const state of ['pagamento_processando', 'aprovado_pendente_liquidacao'] as const) {
  test(`SmartPOS ${state} impede baixa paralela e preserva recuperação`, async ({ page }) => {
    const scenario = await openOperationalScenario(page, { statuses: ['pronto', 'pronto'] });
    let projectionState: string = state;
    let reconciliations = 0;
    await page.route(`${API_ORIGIN}/auth/smartpos/caixa/operacao`, route => route.fulfill({
      contentType: 'application/json',
      body: JSON.stringify([{ mesa_id: 7, estado_operacional: projectionState,
        pagamento: { intent_id: 'intent-owned-7', status: 'APPROVED' } }]),
    }));
    await page.route(`${API_ORIGIN}/auth/smartpos/payment-intents/intent-owned-7/reconciliar-liquidacao`, async route => {
      reconciliations++;
      expect(route.request().method()).toBe('POST');
      expect(route.request().headers().authorization).toBe('Bearer phase7-fixture-token');
      if (reconciliations > 1) projectionState = 'pronto';
      await route.fulfill({ status: reconciliations === 1 ? 503 : 200, contentType: 'application/json',
        body: JSON.stringify(reconciliations === 1 ? { detail: 'Reconciliação temporariamente indisponível' } : { ok: true }) });
    });
    await page.evaluate(() => window.dispatchEvent(new Event('koma_orders_updated')));
    await showStage(page, 'Mesas');
    await page.locator('.orders-card--closing').getByRole('button', {
      name: state === 'pagamento_processando' ? 'Acompanhar pagamento' : 'Revisar pagamento',
    }).click();
    const submit = page.locator('form button[type="submit"]').filter({ hasText: /Receber|Lançar/ });
    await expect(submit).toBeDisabled();
    await page.getByRole('button', { name: 'Pix', exact: true }).click();
    await submit.evaluate(button => (button as HTMLButtonElement).form!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    ));
    await expect(page.getByText(/Revise a operação da maquininha antes de lançar outra baixa/)).toBeVisible();
    expect(scenario.actions.filter(action => action.path.endsWith('/pagar'))).toEqual([]);
    if (state === 'pagamento_processando') {
      await expect(page.getByRole('button', { name: 'Concluir pagamento aprovado' })).toHaveCount(0);
      expect(reconciliations).toBe(0);
    } else {
      const reconcile = page.getByRole('button', { name: 'Concluir pagamento aprovado' });
      await reconcile.click();
      await expect(page.getByText('Reconciliação temporariamente indisponível', { exact: true })).toBeVisible();
      await expect(reconcile).toBeEnabled();
      await reconcile.click();
      await expect(page.getByText('Pagamento da maquininha conciliado com sucesso.', { exact: true })).toBeVisible();
      await expect(page.getByText('Checkout / Caixa', { exact: true })).toHaveCount(0);
      expect(reconciliations).toBe(2);
      expect(scenario.actions.filter(action => action.path.endsWith('/pagar'))).toEqual([]);
    }
  });
}

test('fatias da mesma Comanda preservam R$112 em preparo e R$48 pronto', async ({ page }) => {
  await openOperationalScenario(page, { sameLaunch: true });
  await expect(page.locator('.orders-board')).toBeVisible();
  const production = page.locator('.orders-card--salon');
  await expect(production).toHaveCount(1);
  await expect(production.locator('.orders-card__price')).toHaveText(/R\$\s*112,00/);
  await expect(production).toContainText('Prato em preparo');
  await expect(production).not.toContainText('Prato da segunda rodada');

  await showStage(page, 'Mesas');
  const ready = page.locator('.orders-card--closing');
  await expect(ready).toHaveCount(1);
  await expect(ready.locator('.orders-card__price')).toHaveText(/R\$\s*48,00/);
  await expect(ready).toContainText('Em atendimento');
  await expect(ready).not.toContainText('Conta pedida');
  await expect(ready).toContainText('Outro item continua em preparo.');
  await ready.getByRole('button', { name: 'Receber mesa', exact: true }).click();
  await page.getByText('Prato da segunda rodada', { exact: true }).click();
  await expect(page.getByTitle('O valor é calculado automaticamente pelos itens selecionados.')).toHaveValue('48,00');
  await expect(page.locator('.orders-detail-modal')).toHaveCount(0);
});

test('todos prontos não significam conta pedida', async ({ page }) => {
  await openOperationalScenario(page, { statuses: ['pronto', 'pronto'] });
  await expect(page.locator('.orders-board')).toBeVisible();
  await expect(page.locator('.orders-card--salon')).toHaveCount(0);
  await showStage(page, 'Mesas');
  const ready = page.locator('.orders-card--closing');
  await expect(ready).toHaveCount(1);
  await expect(ready.locator('.orders-card__price')).toHaveText(/R\$\s*160,00/);
  await expect(ready).toContainText('Em atendimento');
  await expect(ready).not.toContainText('Conta pedida');
});

test('solicitação explícita de conta preserva a fatia financeira completa', async ({ page }) => {
  await openOperationalScenario(page, { checkStatus: 'aguardando_pagamento' });
  await expect(page.locator('.orders-board')).toBeVisible();
  await expect(page.locator('.orders-card--salon')).toHaveCount(0);
  await showStage(page, 'Mesas');
  const closing = page.locator('.orders-card--closing');
  await expect(closing).toHaveCount(1);
  await expect(closing.locator('.orders-card__price')).toHaveText(/R\$\s*160,00/);
  await expect(closing).toContainText('Conta pedida');
  await expect(closing).toContainText('Prato em preparo');
  await expect(closing).toContainText('Prato da segunda rodada');
});

test('lançamentos da mesma Comanda mantêm ações isoladas por item técnico', async ({ page }) => {
  const state = await openOperationalScenario(page, { statuses: ['preparando', 'preparando'] });
  const production = page.locator('.orders-card--salon');
  await expect(production).toHaveCount(2);
  await expect(production.nth(0).locator('.orders-card__price')).toHaveText(/R\$\s*112,00/);
  await expect(production.nth(1).locator('.orders-card__price')).toHaveText(/R\$\s*48,00/);
  await expect(production.first().getByRole('button', { name: 'Receber mesa' })).toBeVisible();
  await expect(production.getByRole('button', { name: /Marcar.*pronto/ })).toHaveCount(0);
  expect(state.writes).toEqual([]);
  await expect(page.locator('.orders-detail-modal')).toHaveCount(0);
});

test('salão preserva mesa livre e atendimento com consumo em aberto', async ({ page }) => {
  await openOperationalScenario(page, { statuses: ['preparando', 'preparando'], subtab: 'mesas' });
  const occupied = page.locator('article[data-table-status="occupied"]');
  const free = page.locator('article[data-table-status="free"]');
  await expect(occupied).toHaveCount(1);
  await expect(free).toHaveCount(1);
  await expect(occupied).toContainText('Em preparo');
  await expect(occupied).toHaveAttribute('data-operational-state', 'occupied');
  await expect(occupied).not.toContainText('Aguardando pagamento');
  await expect(occupied).toContainText(/R\$\s*160,00/);
  await expect(occupied.getByRole('button', { name: 'Ver comanda' })).toBeVisible();
  await expect(free.getByRole('button', { name: 'Abrir pedido' })).toBeVisible();
});

test('detalhes por teclado preservam a rota de impressão da fatia sem usar o número humano', async ({ page }) => {
  const state = await openOperationalScenario(page, { statuses: ['preparando', 'preparando'] });
  const firstLaunch = page.locator('.orders-card--salon').filter({ hasText: 'Prato em preparo' });
  await firstLaunch.focus();
  await firstLaunch.press('Enter');
  const details = page.locator('.orders-detail-modal');
  await expect(details).toContainText('Prato em preparo');
  await expect(details).not.toContainText('Prato da segunda rodada');
  await details.getByRole('button', { name: 'Reimprimir', exact: true }).click();
  await expect.poll(() => state.actions.filter(action => action.path.endsWith('/reimprimir'))).toEqual([
    { path: '/comandas/lancamentos/launch-phase7-1/reimprimir', query: '', method: 'POST', body: null },
  ]);
  await expect(details).toHaveCount(0);
});

test('falha de impressão mantém os detalhes abertos e não informa sucesso', async ({ page }) => {
  const state = await openOperationalScenario(page, { printFails: true });
  const launch = page.locator('.orders-card--salon');
  await launch.focus();
  await launch.press('Space');
  const details = page.locator('.orders-detail-modal');
  await details.getByRole('button', { name: 'Reimprimir', exact: true }).click();
  await expect(page.getByText(PRINT_ACTION_UNCONFIRMED, { exact: true })).toBeVisible();
  await expect(details).toBeVisible();
  expect(state.actions.filter(action => action.path.endsWith('/reimprimir'))).toHaveLength(1);
});

test('cancelar pelo detalhe do pedido envia somente os IDs dos itens daquela fatia', async ({ page }) => {
  const state = await openOperationalScenario(page, { statuses: ['preparando', 'preparando'] });
  await page.locator('.orders-card--salon').filter({ hasText: 'Prato em preparo' }).click();
  const details = page.locator('.orders-detail-modal');
  await expect(details).not.toContainText('Prato da segunda rodada');
  await expect(details.getByRole('combobox', { name: 'Mesa de destino' })).toHaveCount(0);
  await details.getByText('Mais opções', { exact: true }).click();
  await details.getByRole('button', { name: 'Cancelar somente este pedido', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Cancelar somente este pedido?' });
  await expect(confirmation.getByRole('button', { name: 'Cancelar pedido', exact: true })).toBeDisabled();
  await confirmation.getByPlaceholder('Ex.: pedido lançado por engano').fill('Pedido lançado por engano');
  await confirmation.getByRole('button', { name: 'Cancelar pedido', exact: true }).click();
  await expect.poll(() => state.actions.filter(action => action.path.includes('/cancelar-'))).toEqual([
    {
      path: '/mesas/7/cancelar-itens', query: '', method: 'POST',
      body: { motivo: 'Pedido lançado por engano', item_ids: ['item-phase7-1'] },
    },
  ]);
  await expect(page.locator('.orders-card--salon')).toHaveCount(1);
  await expect(page.locator('.orders-card--salon')).toContainText('Prato da segunda rodada');
});

test('cancelar a mesa inteira permanece uma ação de Salão com motivo e escopo próprios', async ({ page }) => {
  const state = await openOperationalScenario(page, { subtab: 'mesas' });
  await page.locator('article[data-table-status="occupied"]').getByRole('button', { name: 'Ver comanda' }).click();
  const details = page.locator('.orders-detail-modal');
  await expect(details).toContainText('Prato em preparo');
  await expect(details).toContainText('Prato da segunda rodada');
  await details.getByText('Mais opções', { exact: true }).click();
  await details.getByRole('button', { name: 'Cancelar toda a mesa e liberar', exact: true }).click();
  const confirmation = page.getByRole('dialog', { name: 'Cancelar consumo e liberar Mesa 7?' });
  await expect(confirmation.getByRole('button', { name: 'Cancelar e liberar', exact: true })).toBeDisabled();
  await confirmation.getByPlaceholder('Ex.: pedido lançado por engano').fill('Atendimento duplicado');
  await confirmation.getByRole('button', { name: 'Cancelar e liberar', exact: true }).click();
  await expect.poll(() => state.actions.filter(action => action.path.includes('/cancelar-'))).toEqual([
    { path: '/mesas/7/cancelar-consumo', query: '', method: 'POST', body: { motivo: 'Atendimento duplicado' } },
  ]);
});

test('transferência do Salão usa Comanda técnica e o destino selecionado', async ({ page }) => {
  const state = await openOperationalScenario(page, { subtab: 'mesas' });
  await page.locator('article[data-table-status="occupied"]').getByRole('button', { name: 'Ver comanda' }).click();
  const details = page.locator('.orders-detail-modal');
  await details.getByText('Mais opções', { exact: true }).click();
  await details.getByRole('button', { name: 'Transferir', exact: true }).click();
  const confirm = details.getByRole('button', { name: 'Confirmar transferência', exact: true });
  await expect(confirm).toBeDisabled();
  await details.getByRole('radio', { name: /^Mesa 8/ }).click();
  expect(state.actions.filter(action => action.path.includes('/transferir/'))).toHaveLength(0);
  await confirm.click();
  await expect.poll(() => state.actions.filter(action => action.path.includes('/transferir/'))).toEqual([
    { path: '/comandas/check-phase7-24/transferir/8', query: '', method: 'POST', body: null },
  ]);
  await expect(details).toHaveCount(0);
});

test('busca e etapa móvel do Kanban sobrevivem à troca entre Pedidos e Salão', async ({ page }) => {
  await openOperationalScenario(page);
  const search = page.getByPlaceholder('Buscar mesa, cliente, telefone ou item');
  await search.fill('segunda rodada');
  const closingTab = page.getByRole('tab', { name: /Mesas/ });
  const compact = await closingTab.isVisible();
  if (compact) await closingTab.click();
  await expect(page.locator('.orders-card--closing')).toHaveCount(1);
  await expect(page.locator('.orders-card--salon')).toHaveCount(0);
  if (compact) {
    await page.getByRole('button', { name: 'Abrir menu principal', exact: true }).click();
    await page.locator('.cashier-sidebar--mobile').getByRole('button', { name: 'Salão', exact: true }).click();
  } else {
    await page.locator('.cashier-subnav').getByRole('button', { name: 'Salão', exact: true }).click();
  }
  await expect(page.locator('article[data-table-status="occupied"]')).toHaveCount(1);
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Pedidos', exact: true }).click();
  await expect(search).toHaveValue('segunda rodada');
  await expect(page.locator('.orders-card--closing')).toHaveCount(1);
  await expect(page.locator('.orders-card--salon')).toHaveCount(0);
  if (compact) await expect(page.locator('.orders-column--salon')).toHaveClass(/is-mobile-active/);
});

test('identidade persistida aparece no lançamento, mas não identifica a Mesa agregada', async ({ page }) => {
  await openOperationalScenario(page, { canonicalIdentity: true, statuses: ['preparando', 'preparando'] });
  const firstLaunch = page.locator('.orders-card--salon').filter({ hasText: 'Prato em preparo' });
  await expect(firstLaunch).toContainText('Pedido 24-A');
  await page.getByRole('searchbox', { name: 'Buscar pedidos' }).fill('#24-a');
  await expect(page.locator('.orders-card--salon')).toHaveCount(1);
  await expect(firstLaunch).toBeVisible();
  await firstLaunch.click();
  await expect(page.locator('.orders-detail-modal')).toContainText('24-A');
});

test('Mesa compartilhada mantém tempo, estado e ações do Caixa', async ({ page }, testInfo) => {
  await openOperationalScenario(page, { canonicalIdentity: true, subtab: 'mesas' });
  const card = page.locator('article[data-table-status="occupied"]');
  await expect(card).toHaveAttribute('data-operational-state', 'ready');
  await expect(card).toContainText('12m');
  await expect(card).toContainText(/R\$\s*160,00/);
  // Compact overview retains the full context in details; Mesa identity stays unchanged.
  await expect(card).not.toHaveAttribute('aria-label', /24-A/);
  await expect(card.getByLabel('Contexto da mesa')).toHaveCount(0);
  await expect(card.getByRole('button', { name: 'Ver comanda' })).toBeVisible();
  if (process.env.KOMA_CAPTURE_UI) await page.screenshot({ path: testInfo.outputPath('shared-table.png'), fullPage: true });
  await card.getByRole('button', { name: 'Ver comanda' }).click();
  await expect(page.locator('.orders-detail-modal')).toContainText('Ver 2 itens');
  await expect(page.getByLabel('Contexto da mesa')).toContainText('24-A');
  await expect(page.getByLabel('Contexto da mesa')).toContainText('24-B');
});
