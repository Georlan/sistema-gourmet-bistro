import { openCashierArea } from './fixtures/cashier';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const billingStatus = {
  status: 'current',
  open_total: null,
  due_at: null,
  invoice_id: null,
  new_sales_allowed: true,
  can_manage_billing: true,
  payment_state: 'none',
  contract_acceptance_pending: true,
};

async function mockPdv(page: Page) {
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.route('**/api/cardapio-digital/promocoes', route => route.fulfill({ json: [] }));
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'operacao');
    sessionStorage.setItem('koma_active_subtab', 'balcao');
  });
}

async function visibleBox(locator: Locator) {
  await expect(locator).toBeInViewport({ timeout: 15_000 });
  return (await locator.boundingBox())!;
}

async function assertElementOnTop(locator: Locator) {
  await expect(locator).toBeVisible();
  const isOnTop = await locator.evaluate(el => {
    const rect = el.getBoundingClientRect();
    const hit = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return Boolean(hit && (el === hit || el.contains(hit)));
  });
  expect(isOnTop).toBe(true);
}

test('contrato pendente fora da dock não cobre navegação, busca, produtos ou sacola', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'Exercita 320 e 390 px num único projeto mobile.');
  let pending = false;
  await mockPdv(page);
  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({ json: { ...billingStatus, contract_acceptance_pending: pending } }),
  );

  for (const width of [320, 390]) {
    pending = false;
    await page.setViewportSize({ width, height: 620 });
    const initialBilling = page.waitForResponse('**/payments/direct-pix/billing-status');
    await page.goto('/?view=caixa');
    await initialBilling;

    const toolbar = page.locator('.cashier-topbar');
    const title = toolbar.getByRole('heading', { name: 'Pedidos' });
    const nav = page.locator('.cashier-mobile-bottom-bar');
    const bagButton = page.locator('#pdv-review-btn');
    const search = page.getByPlaceholder('Buscar item, descrição ou código');
    const compact = page.getByTestId('koma-contract-trigger');
    const banner = page.getByTestId('koma-billing-notice');

    await expect(compact).toHaveCount(0);
    await expect(banner).toHaveCount(0);
    const initialHeader = await visibleBox(toolbar);
    const subnav = page.getByRole('navigation', { name: 'Telas desta área' });
    const initialSubnav = await visibleBox(subnav);
    const initialNav = await visibleBox(nav);
    const initialBag = await visibleBox(bagButton);

    pending = true;
    await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
    await expect(compact).toBeVisible();
    await expect(banner).toBeVisible();
    await expect(nav.getByRole('button', { name: 'Revisar contrato' })).toHaveCount(0);

    const bannerBox = await visibleBox(banner);
    const contract = await visibleBox(compact);
    const subnavAfter = await visibleBox(subnav);
    const searchAfter = await visibleBox(search);

    expect(bannerBox.height).toBeLessThanOrEqual(58);
    expect(contract.width).toBeGreaterThanOrEqual(44);
    expect(contract.height).toBeGreaterThanOrEqual(44);
    expect(await visibleBox(toolbar)).toEqual(initialHeader);
    expect(subnavAfter.y).toBeGreaterThanOrEqual(bannerBox.y + bannerBox.height - 1);
    expect(subnavAfter.y).toBeGreaterThan(initialSubnav.y);
    expect(searchAfter.y).toBeGreaterThanOrEqual(subnavAfter.y + subnavAfter.height - 1);
    expect(contract.y + contract.height).toBeLessThanOrEqual(initialBag.y);
    expect(await visibleBox(nav)).toEqual(initialNav);
    expect(await visibleBox(bagButton)).toEqual(initialBag);
    await expect(title).toBeVisible();
    expect(await title.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    await toolbar.getByRole('button', { name: 'Abrir menu principal' }).click({ trial: true });
    await toolbar.getByRole('button', { name: /Conversas dos pedidos/i }).click({ trial: true });
    await toolbar.getByRole('button', { name: /modo PDV em tela cheia/ }).click({ trial: true });
    for (const label of ['Pedidos', '+ Pedido', 'Cozinha', 'Caixa', 'Abrir menu completo']) {
      const action = nav.getByRole('button', { name: label, exact: true });
      const box = await visibleBox(action);
      expect(box.width).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(await action.locator('.cashier-mobile-bottom-bar__label')
        .evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
      await action.click({ trial: true });
    }
    await bagButton.click();
    const cart = page.locator('#pdv-order-panel');
    await expect(cart.getByText('Carrinho vazio')).toBeVisible();
    const footer = await visibleBox(cart.locator('.cashier-pdv-cart__footer'));
    expect(footer.y + footer.height).toBeLessThanOrEqual(initialNav.y + 1);
    await cart.getByRole('button', { name: 'Escolher itens' }).click();
  }
});

test('fatura no mobile fica em barra fina e abre detalhes via portal sem cobrir dock, sacola ou pedidos', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'Verifica a variante compacta mobile.');
  let canManageBilling = true;
  let status = 'current';
  await mockPdv(page);
  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({ json: { ...billingStatus, status, open_total: '79.90', contract_acceptance_pending: false,
      new_sales_allowed: status !== 'restricted', can_manage_billing: canManageBilling } }),
  );
  await page.goto('/?view=caixa');
  const banner = page.getByTestId('koma-billing-notice');
  const chip = page.getByTestId('koma-billing-trigger');
  const dock = page.getByRole('navigation', { name: 'Navegação móvel principal' });
  const cart = page.locator('#pdv-review-btn');
  const details = page.getByTestId('koma-billing-details');
  await expect(chip).toHaveCount(0);
  const dockBefore = await visibleBox(dock);
  const cartBefore = await visibleBox(cart);

  status = 'overdue';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(chip).toContainText('Mensalidade pendente');
  await expect(chip).toContainText('Ver pagamento');
  await expect(details).toBeHidden();
  expect((await visibleBox(banner)).height).toBeLessThanOrEqual(58);
  expect(await visibleBox(dock)).toEqual(dockBefore);
  expect(await visibleBox(cart)).toEqual(cartBefore);

  await chip.click();
  await expect(chip).toHaveAttribute('aria-expanded', 'true');
  const title = details.getByText(/Mensalidade pendente.*79,90/);
  await assertElementOnTop(title);
  await expect(details.getByRole('button', { name: 'Ver pagamento' })).toBeVisible();
  await expect(page.getByRole('dialog')).toHaveCount(0);
  // Rendered in document.body portal, above sticky chrome, without covering dock or bag CTA.
  expect(await details.evaluate(el => el.parentElement === document.body)).toBe(true);
  const detailsBox = await visibleBox(details);
  expect(detailsBox.y + detailsBox.height).toBeLessThanOrEqual(cartBefore.y);
  expect(await visibleBox(dock)).toEqual(dockBefore);
  expect(await visibleBox(cart)).toEqual(cartBefore);
  await dock.getByRole('button', { name: 'Caixa', exact: true }).click({ trial: true });
  await cart.click({ trial: true });

  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(chip).toBeFocused();

  // Restricted for staff without billing permission: proportional copy and no payment button/values.
  status = 'restricted';
  canManageBilling = false;
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(chip).toContainText('Novas vendas bloqueadas · Avise o admin');
  await chip.click();
  await assertElementOnTop(details.getByText('Novas vendas temporariamente restringidas'));
  await expect(details.getByRole('button')).toHaveCount(1);
  await expect(details).not.toContainText('79,90');

  await page.keyboard.press('Escape');
  status = 'current';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(chip).toHaveCount(0);

  // Restricted for admin on Salão: thin persistent bar with "Novas vendas bloqueadas · Ver pagamento", never covering tables.
  canManageBilling = true;
  await page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Salão' }).click();
  const tables = page.getByRole('button', { name: /Ver comanda.*Mesa 01/ });
  const beforeRestriction = await visibleBox(tables);
  status = 'restricted';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(chip).toHaveText('Novas vendas bloqueadas · Ver pagamento');
  const { height } = await visibleBox(banner);
  expect(height).toBeLessThanOrEqual(58);
  const afterRestriction = await visibleBox(tables);
  expect(afterRestriction).toEqual({ ...beforeRestriction, y: beforeRestriction.y + height });
  expect(await visibleBox(dock)).toEqual(dockBefore);
});

test('lembrete some sem recarregar após o aceite', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'Verifica a variante compacta mobile.');
  let pending = true;
  await mockPdv(page);
  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({ json: { ...billingStatus, contract_acceptance_pending: pending } }),
  );
  await page.goto('/?view=caixa');
  await expect(page.getByTestId('koma-contract-trigger')).toBeVisible();
  pending = false;
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(page.getByTestId('koma-billing-notice')).toHaveCount(0);
});

test('desktop: portal em document.body fica acima da barra de busca de Pedidos, reposiciona e devolve foco', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1366', 'Exercita o aviso no Caixa desktop.');
  let status = 'current';
  let pending = false;
  await mockPdv(page);
  await page.addInitScript(() => sessionStorage.setItem('koma_active_subtab', 'pedidos'));
  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({ json: { ...billingStatus, status, open_total: '79.90', hosted_invoice_url: status === 'current' ? null : 'https://sandbox.asaas.com/i/inv-1', contract_acceptance_pending: pending } }),
  );
  await page.goto('/?view=caixa');
  const nav = page.getByRole('navigation', { name: 'Telas desta área' });
  const searchInput = page.getByPlaceholder('Buscar mesa, cliente, telefone ou item');
  await expect(searchInput).toBeVisible();
  const navBefore = await visibleBox(nav);
  const notice = page.getByTestId('koma-billing-notice');
  await expect(notice).toHaveCount(0);

  pending = true;
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(page.getByRole('button', { name: 'Revisar contrato' })).toBeVisible();
  expect(await visibleBox(nav)).toEqual(navBefore);

  // Dual pendency: overdue + contract_acceptance_pending in Pedidos (above sticky search toolbar).
  status = 'overdue';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  const trigger = page.getByTestId('koma-billing-trigger');
  const details = page.getByTestId('koma-billing-details');
  const topbar = page.locator('.cashier-topbar');
  await expect(topbar.getByTestId('koma-billing-trigger')).toBeVisible();
  const headerBox = await visibleBox(topbar);
  const triggerBox = await visibleBox(trigger);
  expect(triggerBox.y).toBeGreaterThanOrEqual(headerBox.y);
  expect(triggerBox.y + triggerBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height);
  const theme = page.locator('#btn-caixa-theme');
  expect(triggerBox.x + triggerBox.width).toBeLessThanOrEqual((await visibleBox(theme)).x);

  await expect(details).toBeHidden();
  await trigger.click();
  expect(await details.evaluate(el => el.parentElement === document.body)).toBe(true);
  await assertElementOnTop(details.getByText('Sua fatura KÔMA venceu'));
  await assertElementOnTop(details.getByText('R$ 79,90', { exact: true }));
  await assertElementOnTop(details.getByText('Aceite do contrato pendente'));
  await assertElementOnTop(details.getByRole('link', { name: 'Abrir fatura' }));
  await assertElementOnTop(details.getByRole('button', { name: 'Ver pagamento' }));
  await assertElementOnTop(details.getByRole('button', { name: 'Revisar e aceitar contrato' }));
  await expect(page.getByRole('dialog')).toHaveCount(0);

  // Reposition on viewport resize without clipping.
  await page.setViewportSize({ width: 1024, height: 720 });
  await expect(trigger).toBeInViewport();
  const resizedBox = await visibleBox(details);
  const resizedTrigger = await visibleBox(trigger);
  expect(resizedBox.y).toBeGreaterThanOrEqual(resizedTrigger.y + resizedTrigger.height);
  expect(resizedBox.x + resizedBox.width).toBeLessThanOrEqual(1024);
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(1024);

  // Keyboard Escape restores focus to trigger; outside click dismisses.
  await page.keyboard.press('Escape');
  await expect(details).toBeHidden();
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(details).toBeVisible();
  await page.locator('.cashier-topbar h2').click();
  await expect(details).toBeHidden();
});

test('fatura em atraso e contrato pendente coexistem com duas ações distintas sem apagar uma à outra', async ({ page }) => {
  await mockPdv(page);
  await page.addInitScript(() => sessionStorage.setItem('koma_active_subtab', 'pedidos'));
  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({
      json: {
        ...billingStatus,
        status: 'restricted',
        open_total: '79.90',
        due_at: '2026-12-01T03:00:00+00:00',
        new_sales_allowed: false,
        invoice_id: null,
        hosted_invoice_url: null,
        can_manage_billing: true,
        contract_acceptance_pending: true,
      },
    }),
  );
  await page.route('**/api/subscription', route =>
    route.fulfill({
      json: {
        subscription: { status: 'past_due', planLabel: 'KÔMA Founders', expectedAmount: '79.90', isFounder: true },
        pendingContractOffer: { required: true, plan: 'founders', planLabel: 'KÔMA Founders', billingCycle: 'mensal', expectedAmount: '79.90', isFounder: true, canAccept: true },
      },
    }),
  );
  await page.route('**/api/subscription/access-policy', route =>
    route.fulfill({ json: { delinquency: { restricted: true, restricted_scopes: ['new_orders'], preserved_scopes: ['existing_orders'] } } }),
  );

  await page.goto('/?view=caixa');
  const trigger = page.getByTestId('koma-billing-trigger');
  await expect(trigger).toBeVisible({ timeout: 15_000 });
  await trigger.click();
  const details = page.getByTestId('koma-billing-details');
  await assertElementOnTop(details.getByText('Novas vendas bloqueadas por fatura em atraso'));
  await assertElementOnTop(details.getByText('Aceite do contrato pendente'));
  const payBtn = details.getByRole('button', { name: 'Ver pagamento' });
  const contractBtn = details.getByRole('button', { name: 'Revisar e aceitar contrato' });
  await assertElementOnTop(payBtn);
  await assertElementOnTop(contractBtn);

  // Clicking "Ver pagamento" opens Meu Plano without auto-opening contract modal, keeping compact billing shortcut accessible in top chrome.
  await payBtn.click();
  await expect(page.getByTestId('subscription-control-panel')).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('koma_open_contract_offer'))).toBeNull();
  await expect(page.getByTestId('koma-sales-restriction')).toHaveCount(0);
  await expect(trigger).toBeVisible();

  // Clicking the compact shortcut from any screen opens the popover so "Revisar e aceitar contrato" opens contract offer directly.
  await trigger.click();
  await details.getByRole('button', { name: 'Revisar e aceitar contrato' }).click();
  await expect(page.getByTestId('pending-contract-offer-card')).toBeVisible();
});

test('ícone pula só com mensalidade pendente e some ao confirmar sem recarregar', async ({ page }, testInfo) => {
  test.skip(!['mobile-390', 'desktop-1366'].includes(testInfo.project.name), 'Exercita o movimento nos dois layouts.');
  let paymentState = 'pending';
  let contractPending = false;
  await mockPdv(page);
  await page.route('**/payments/direct-pix/billing-status', route => route.fulfill({ json: {
    ...billingStatus, contract_acceptance_pending: contractPending,
    payment_state: paymentState, invoice_id: 'invoice-synthetic', recently_confirmed: paymentState === 'confirmed',
  } }));
  await page.goto('/?view=caixa');
  await page.mouse.move(0, 0);
  const bill = page.getByTestId('koma-billing-trigger');
  const icon = bill.locator('.cashier-billing-notice__icon');
  const before = await visibleBox(bill);
  await expect.poll(() => icon.evaluate(el => {
    const motion = el.getAnimations().find(animation => animation.id === 'koma-billing-hop');
    if (!motion) return 0;
    motion.pause();
    motion.currentTime = 251.6;
    return new DOMMatrix(getComputedStyle(el).transform).m42;
  }), { timeout: 11_000, intervals: [50] }).toBeLessThan(-4);
  expect(await visibleBox(bill)).toEqual(before);
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await expect.poll(() => icon.evaluate(el => el.getAnimations().length)).toBe(0);
  await page.emulateMedia({ reducedMotion: 'no-preference' });

  paymentState = 'processing';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(bill).toHaveAccessibleName('Pagamento em processamento');
  await expect.poll(() => icon.evaluate(el => el.getAnimations().length)).toBe(0);
  await bill.click();
  await expect(bill).toHaveAttribute('aria-expanded', 'true');

  paymentState = 'confirmed';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(page.getByTestId('koma-billing-payment-confirmed')).toBeAttached();
  await expect(page.getByTestId('koma-billing-notice')).toHaveCount(0);

  contractPending = true;
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  const contract = page.getByTestId('koma-contract-trigger');
  await expect(contract).toBeVisible();
  expect(await contract.locator('.cashier-billing-notice__icon').evaluate(el => el.getAnimations().length)).toBe(0);
});

test('mensalidade bloqueada fica explícita sem travar pedidos existentes', async ({ page }, testInfo) => {
  let state = 'restricted';
  await mockPdv(page);
  await page.addInitScript(() => sessionStorage.setItem('koma_active_subtab', 'pedidos'));
  await page.route('**/payments/direct-pix/billing-status', route => route.fulfill({ json: {
    ...billingStatus, status: state, new_sales_allowed: state !== 'restricted',
    can_manage_billing: true, contract_acceptance_pending: false,
  } }));
  await page.goto('/?view=caixa');
  const isMobile = (page.viewportSize()?.width ?? 1366) < 1024;
  if (isMobile) {
    const trigger = page.getByTestId('koma-billing-trigger');
    await expect(trigger).toHaveText('Novas vendas bloqueadas · Ver pagamento', { timeout: 15_000 });
  } else {
    await expect(page.getByTestId('koma-billing-trigger')).toHaveCount(0);
    const restriction = page.getByTestId('koma-sales-restriction');
    await expect(restriction.getByText('Novas vendas bloqueadas por falta de pagamento')).toBeVisible({ timeout: 15_000 });
    await expect(restriction.getByRole('button', { name: 'Conta & assinatura' })).toBeVisible();
  }
  const nav = page.getByRole('navigation', { name: 'Telas desta área' });
  const newOrder = nav.getByRole('button', { name: /Novo pedido/ });
  await expect(newOrder).toBeDisabled();
  await expect(newOrder.getByText('Novo pedido', { exact: true })).toHaveCSS('text-decoration-line', 'line-through');
  await expect(newOrder).toHaveAttribute('title', 'Bloqueado por falta de pagamento');
  await expect(newOrder.locator('svg.lucide-lock')).toHaveCount(0);
  const salao = nav.getByRole('button', { name: 'Salão', exact: true });
  await expect(nav.getByRole('button', { name: 'Pedidos', exact: true })).toBeEnabled();
  await expect(salao).toBeEnabled();
  const [newOrderBox, salaoBox] = await Promise.all([newOrder.boundingBox(), salao.boundingBox()]);
  expect(Math.abs(newOrderBox!.y - salaoBox!.y)).toBeLessThanOrEqual(2);
  await expect(page.getByRole('button', { name: /Pedido #700.*ver detalhes/ }).first()).toBeEnabled();
  const mobileDock = page.getByRole('navigation', { name: 'Navegação móvel principal' });
  if (await mobileDock.isVisible()) {
    await expect(mobileDock.getByRole('button', { name: '+ Pedido', exact: true })).toBeDisabled();
  }
  state = 'current';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(page.getByTestId('koma-sales-restriction')).toHaveCount(0);
  await expect(newOrder).toBeEnabled();
  await newOrder.click();
  await expect(page.getByPlaceholder('Buscar item, descrição ou código')).toBeVisible();
  state = 'restricted';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(page.locator('[inert]').getByPlaceholder('Buscar item, descrição ou código')).toBeAttached();
  if (isMobile) {
    await page.getByTestId('koma-billing-trigger').click();
    await page.getByTestId('koma-billing-details').getByRole('button', { name: 'Ver pagamento' }).click();
  } else {
    await page.getByTestId('koma-sales-restriction').getByRole('button', { name: 'Conta & assinatura' }).click();
  }
  await expect(page.getByRole('heading', { name: /Meu Plano|Conta e assinatura|Assinatura/i }).first()).toBeVisible();
  // Fora de Vendas, oculta o banner largo mas mantém o botão compacto/pop-up de pagamento no topo.
  await expect(page.getByTestId('koma-sales-restriction')).toHaveCount(0);
  await expect(page.getByTestId('koma-billing-notice')).toBeVisible();
});

test('bloqueio que chega com personalização aberta libera a tela e preserva o carrinho', async ({ page }) => {
  let restricted = false;
  await mockPdv(page);
  await page.route('**/payments/direct-pix/billing-status', route => route.fulfill({ json: {
    ...billingStatus, status: restricted ? 'restricted' : 'current', new_sales_allowed: !restricted,
    can_manage_billing: true, contract_acceptance_pending: false,
  } }));
  await page.goto('/?view=caixa');
  const initialOverflow = await page.locator('body').evaluate(body => body.style.overflow);
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente', exact: true }).click();
  await page.getByRole('button', { name: 'Personalizar Risoto da casa', exact: true }).click();
  const overlay = page.locator('.cashier-pdv-config-overlay');
  await expect(overlay).toBeVisible();
  await expect.poll(() => page.locator('body').evaluate(body => body.style.overflow)).toBe('hidden');
  restricted = true;
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await expect(page.getByTestId('koma-billing-notice')).toBeVisible();
  } else {
    await expect(page.getByTestId('koma-sales-restriction')).toBeVisible();
    await expect(page.getByTestId('koma-billing-notice')).toHaveCount(0);
  }
  await expect(overlay).toHaveCount(0);
  await expect.poll(() => page.locator('body').evaluate(body => body.style.overflow)).toBe(initialOverflow);
  restricted = false;
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(page.getByTestId('koma-sales-restriction')).toHaveCount(0);
  await expect(overlay).toHaveCount(0);
  await expect(page.getByLabel('1 unidade no pedido', { exact: true })).toBeVisible();
});

test('contrato pendente não esconde bloqueio por falta de pagamento confirmado', async ({ page }) => {
  let status = 'restricted';
  await mockPdv(page);
  await page.addInitScript(() => sessionStorage.setItem('koma_active_subtab', 'pedidos'));
  await page.route('**/payments/direct-pix/billing-status', route => route.fulfill({ json: {
    ...billingStatus, status, new_sales_allowed: status !== 'restricted', contract_acceptance_pending: true,
    invoice_id: null, payment_state: 'none', restriction_reason: null,
  } }));
  await page.goto('/?view=caixa');
  const newOrder = page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Novo pedido', exact: true });
  await expect(page.getByTestId('koma-billing-trigger')).toContainText('Novas vendas bloqueadas', { timeout: 15_000 });
  await expect(newOrder).toBeDisabled();
  status = 'current';
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(page.getByTestId('koma-sales-restriction')).toHaveCount(0);
  await expect(newOrder).toBeEnabled();
  await expect(page.getByTestId('koma-contract-trigger')).toBeVisible();
});

test('atalho compacto de cobrança permanece acessível fora de Vendas sem banner largo, e Fechar caixa fica só na tela Caixa', async ({ page }) => {
  await mockPdv(page);
  await page.addInitScript(() => sessionStorage.setItem('koma_active_subtab', 'pedidos'));
  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({
      json: {
        ...billingStatus,
        status: 'restricted',
        open_total: '79.90',
        new_sales_allowed: false,
        can_manage_billing: true,
        contract_acceptance_pending: false,
      },
    }),
  );
  await page.goto('/?view=caixa');
  const isMobile = (page.viewportSize()?.width ?? 1366) < 1024;
  if (isMobile) {
    await expect(page.getByTestId('koma-billing-notice')).toBeVisible({ timeout: 15_000 });
  } else {
    await expect(page.getByTestId('koma-sales-restriction')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId('koma-billing-notice')).toHaveCount(0);
  }

  // Abre menu lateral e verifica ausência de "Fechar caixa" na lateral.
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await expect(sidebar).toContainText('Caixa Aberto');
  await expect(sidebar.getByRole('button', { name: 'Fechar caixa', exact: true })).toHaveCount(0);

  // Navega para Cardápio online -> Loja e aparência: zero banner largo, botão compacto acessível e subabas preservadas.
  await openCashierArea(page, 'online');
  await expect(page.getByTestId('koma-sales-restriction')).toHaveCount(0);
  await expect(page.getByTestId('koma-billing-notice')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Telas desta área' })).toBeVisible();

  // Clica no status do turno na lateral para ir ao Caixa: zero banner largo, botão compacto acessível e Fechar caixa presente.
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await sidebar.getByRole('button', { name: /Turno atual: Caixa Aberto/i }).click();
  await expect(page.getByTestId('koma-sales-restriction')).toHaveCount(0);
  await expect(page.getByTestId('koma-billing-notice')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fechar caixa', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Adicionar dinheiro/i })).toBeVisible();
  await expect(page.getByRole('button', { name: /Retirar dinheiro/i })).toBeVisible();
});
