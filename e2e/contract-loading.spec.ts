import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

function barrier() {
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  return { release, wait };
}

async function openContract(page: Page, options: {
  slow?: 'policy' | 'offer';
  fail?: boolean;
  offerFailed?: boolean;
  blocked?: boolean;
  polling?: boolean;
}) {
  const gate = barrier();
  const reads = { policy: 0, offer: 0, writes: 0 };
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/payments/direct-pix/billing-status', route => route.fulfill({ json: {
    status: 'current', new_sales_allowed: true, can_manage_billing: true, contract_acceptance_pending: true,
  } }));
  await page.route('**/api/contracts/self-accept', route => { reads.writes++; return route.abort(); });
  await page.route('**/api/subscription', async route => {
    reads.offer++;
    if (options.offerFailed) return route.fulfill({ status: 503, json: {} });
    if (options.slow === 'offer') await gate.wait;
    await route.fulfill({ json: {
      subscription: options.polling ? { status: 'active', paymentState: 'pending' } : null,
      pendingContractOffer: {
        required: true, plan: 'pocket', planLabel: 'KÔMA Pocket', billingCycle: 'mensal',
        canAccept: !options.blocked, trialDays: 7, blockedReason: 'Somente o proprietário pode aceitar.',
        prefill: { restaurantName: 'Restaurante QA' },
      },
    } });
  });
  await page.route('**/api/subscription/access-policy', async route => {
    reads.policy++;
    if (options.slow === 'policy') await gate.wait;
    if (options.fail) return route.fulfill({ status: 503, json: {} });
    await route.fulfill({ json: { delinquency: { restricted: false } } });
  });
  await page.goto('/?view=caixa');
  await page.getByTestId('koma-contract-trigger').click();
  return { gate, reads, card: page.getByTestId('pending-contract-offer-card') };
}

test('a política lenta não atrasa a revisão nem move os documentos', async ({ page }) => {
  const { gate, card, reads } = await openContract(page, { slow: 'policy' });
  const docs = card.locator('details');
  await expect(docs).toHaveCount(4);
  const y = () => docs.first().evaluate(el => el.getBoundingClientRect().top);
  const before = await y();
  await expect(card.locator('button[type=submit]')).toBeDisabled();
  const response = page.waitForResponse('**/api/subscription/access-policy');
  gate.release();
  await (await response).finished();
  await expect(page.getByTestId('subscription-policy-loading')).toHaveCount(0);
  expect(Math.abs((await y()) - before)).toBeLessThan(2);
  if (page.viewportSize()!.width >= 1024) await page.getByRole('button', { name: /^Pedidos/ }).click();
  else await page.getByRole('button', { name: 'Pedidos', exact: true }).last().click();
  await expect(page.locator('.orders-toolbar')).toBeVisible();
  await page.getByTestId('koma-contract-trigger').click();
  await expect(docs).toHaveCount(4);
  expect(reads.writes).toBe(0);
});

test('oferta lenta reserva espaço sem sugerir aceite nem liberar ações restritas', async ({ page }) => {
  const { gate, card, reads } = await openContract(page, { slow: 'offer', blocked: true });
  await expect(page.getByTestId('subscription-control-loading')).toBeVisible();
  await expect(page.getByTestId('contract-review-placeholder')).toBeInViewport();
  await expect(page.getByRole('button', { name: 'Confirmar aceite contratual' })).toHaveCount(0);
  gate.release();
  await expect(card).toContainText('Somente o proprietário');
  await expect(card.locator('button, form')).toHaveCount(0);
  expect(reads.writes).toBe(0);
});

test('falha isolada da política permite nova tentativa sem perder o preenchimento', async ({ page }) => {
  const scenario = { fail: true };
  const { card, reads } = await openContract(page, scenario);
  const name = card.getByLabel('Nome completo ou Razão Social');
  await name.fill('Restaurante Sintético');
  const retry = page.getByRole('button', { name: 'Tentar consultar a política novamente' });
  await expect(retry).toBeVisible();
  const panelHeight = () => page.getByTestId('subscription-control-panel').evaluate(el => el.getBoundingClientRect().height);
  const beforeHeight = await panelHeight();
  const before = { ...reads };
  scenario.fail = false;
  await retry.evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
  await expect(retry).toHaveCount(0);
  await expect(page.getByTestId('subscription-policy-loading')).toHaveCount(0);
  await expect(name).toHaveValue('Restaurante Sintético');
  expect(Math.abs(await panelHeight() - beforeHeight)).toBeLessThan(2);
  expect(reads).toEqual({ ...before, policy: before.policy + 1, writes: 0 });
});

test('falha da oferta não exibe dados presumidos e permite recuperar a revisão', async ({ page }) => {
  const scenario = { offerFailed: true };
  const { card, reads } = await openContract(page, scenario);
  const failure = page.getByTestId('subscription-control-unavailable');
  await expect(failure).toBeVisible();
  await expect(card).toHaveCount(0);
  scenario.offerFailed = false;
  await failure.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(card.locator('details')).toHaveCount(4);
  await expect(card.locator('button[type=submit]')).toBeDisabled();
  expect(reads.writes).toBe(0);
});

test('a atualização de 8 s preserva a consulta de restrições ainda em andamento', async ({ page }) => {
  await page.clock.install();
  const { gate, card, reads } = await openContract(page, { slow: 'policy', polling: true });
  await expect(card.locator('details')).toHaveCount(4);
  await expect(page.getByTestId('subscription-policy-loading')).toBeVisible();
  const before = { ...reads };
  const refresh = page.waitForResponse('**/api/subscription');
  await page.clock.fastForward(8100);
  await (await refresh).finished();
  gate.release();
  await expect(page.getByText('Sem bloqueio de vendas por atraso.')).toBeVisible();
  expect(reads.offer).toBeGreaterThan(before.offer);
  expect(reads.policy).toBe(before.policy);
  expect(reads.writes).toBe(0);
});
