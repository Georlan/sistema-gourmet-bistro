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
  await expect(locator).toBeInViewport();
  return (await locator.boundingBox())!;
}

test('contrato pendente na barra inferior não ocupa espaço nem cobre navegação ou sacola', async ({ page }, testInfo) => {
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
    const title = toolbar.getByRole('heading', { name: 'Vendas' });
    const nav = page.locator('.cashier-mobile-bottom-bar');
    const bagButton = page.locator('#pdv-review-btn');
    const search = page.getByPlaceholder('Buscar item, descrição ou código');
    const compact = nav.getByRole('button', { name: 'Revisar contrato' });
    const banner = page.getByTestId('koma-billing-notice');

    await expect(compact).toHaveCount(0);
    await expect(banner).toHaveCount(0);
    const initialHeader = await visibleBox(toolbar);
    const initialSearch = await visibleBox(search);
    const initialNav = await visibleBox(nav);
    const initialBag = await visibleBox(bagButton);

    pending = true;
    await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
    await expect(compact).toBeVisible();
    await expect(banner).toBeHidden();
    const contract = await visibleBox(compact);
    expect(contract.width).toBeGreaterThanOrEqual(44);
    expect(contract.height).toBeGreaterThanOrEqual(44);
    expect(await visibleBox(toolbar)).toEqual(initialHeader);
    expect(await visibleBox(search)).toEqual(initialSearch);
    expect(await visibleBox(nav)).toEqual(initialNav);
    expect(await visibleBox(bagButton)).toEqual(initialBag);
    await expect(title).toBeVisible();
    expect(await title.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);

    // All controls remain reachable, including the main menu and cart.
    await toolbar.getByRole('button', { name: 'Abrir menu principal' }).click({ trial: true });
    await toolbar.getByRole('button', { name: /Conversas dos pedidos/i }).click({ trial: true });
    await toolbar.getByRole('button', { name: /modo PDV em tela cheia/ }).click({ trial: true });
    for (const label of ['Pedidos', '+ Pedido', 'Cozinha', 'Caixa', 'Revisar contrato', 'Abrir menu completo']) {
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
    expect(footer.y + footer.height).toBeLessThanOrEqual(contract.y + 1);
    await cart.getByRole('button', { name: 'Escolher itens' }).click();

    if (process.env.CONTRACT_UI_EVIDENCE_DIR) {
      await page.screenshot({ path: `${process.env.CONTRACT_UI_EVIDENCE_DIR}/contrato-pdv-${width}.png` });
    }
  }
});

test('mantém aviso de restrição e não oferece contrato a quem não gerencia a cobrança', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'Verifica a variante compacta mobile.');
  let canManageBilling = true;
  await mockPdv(page);
  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({ json: { ...billingStatus, status: 'restricted', new_sales_allowed: false, can_manage_billing: canManageBilling } }),
  );
  await page.goto('/?view=caixa');

  const banner = page.getByTestId('koma-billing-notice');
  const compact = page.getByTestId('koma-mobile-contract-button');
  await expect(banner).toContainText('Regularize sua assinatura');
  await expect(banner.getByRole('button', { name: 'Revisar e aceitar contrato' })).toBeVisible();
  await expect(compact).toHaveCount(0);

  canManageBilling = false;
  await page.evaluate(() => window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(banner).toContainText('Novas vendas temporariamente restringidas');
  await expect(banner.getByRole('button')).toHaveCount(0);
  await expect(compact).toHaveCount(0);
});
