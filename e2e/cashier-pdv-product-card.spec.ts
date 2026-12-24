import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, commands } from './fixtures/cashier';

async function openNewOrder(page: Parameters<typeof mockCashierBackend>[0]) {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'operacao');
    sessionStorage.setItem('koma_active_subtab', 'balcao');
  });
  await page.goto('/?view=caixa');
  await expect(page.getByPlaceholder('Buscar item, descrição ou código')).toBeVisible();
}

test('PDV: quick-add and personalize are independent on desktop and mobile', async ({ page }) => {
  await openNewOrder(page);

  const card = page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first();
  await expect(card).toBeVisible();

  const add = card.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' });
  const customize = card.getByRole('button', { name: 'Personalizar Risoto da casa' });
  await expect(add).toBeVisible();
  await expect(customize).toBeVisible();
  await expect(card.locator('.cashier-pdv-product-card__price')).toContainText('42,00');

  await add.click();
  await expect(card.locator('.cashier-pdv-product-card__quantity')).toHaveText('1');
  await expect(page.getByText('Personalizar item', { exact: true })).toHaveCount(0);

  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await page.getByRole('button', { name: /Carrinho \(1\)/ }).click();
  }
  await expect(page.locator('.cashier-pdv-cart__line').first()).toContainText('Risoto da casa');
  await expect(page.locator('.cashier-pdv-cart__total')).toContainText('42,00');

  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await page.getByRole('button', { name: 'Escolher itens' }).click();
  }
  await customize.click();
  await expect(page.getByText('Personalizar item', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Fechar personalização' }).click();
});

test('PDV: readable product action and visible focus without horizontal overflow', async ({ page }) => {
  await openNewOrder(page);
  const card = page.getByTestId('cashier-pdv-product-card').first();
  const fontSize = await card.locator('.cashier-pdv-product-card__name').evaluate((node) => parseFloat(getComputedStyle(node).fontSize));
  expect(fontSize).toBeGreaterThanOrEqual(13);

  await expect(page.locator('body')).toHaveJSProperty('scrollWidth', await page.locator('body').evaluate(el => el.clientWidth));

  const focusButton = card.getByRole('button', { name: /Personalizar/ });
  await page.keyboard.press('Tab');
  await focusButton.focus();
  await expect(focusButton).toBeFocused();
  const outline = await focusButton.evaluate(el => getComputedStyle(el).outlineStyle);
  expect(outline).not.toBe('none');
});

test('PDV mobile cart dock stays above bottom navigation and supports a quick return to the catalog', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 1024, 'Touch dock contract for narrow phone viewports');
  await openNewOrder(page);

  await expect(page.locator('.cashier-pdv-mobile-switch')).toHaveCount(0);

  const card = page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first();
  await card.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();

  const dock = page.locator('.cashier-pdv-mobile-cart-cta');
  const navigation = page.locator('.cashier-mobile-bottom-bar');
  await expect(dock).toBeVisible();
  await expect(navigation).toBeVisible();

  const dockBox = await dock.boundingBox();
  const navBox = await navigation.boundingBox();
  expect(dockBox).not.toBeNull();
  expect(navBox).not.toBeNull();
  expect((dockBox?.y ?? 0) + (dockBox?.height ?? 0)).toBeLessThanOrEqual((navBox?.y ?? 0) + 1);

  await dock.click();
  await expect(page.locator('#pdv-order-panel')).toBeVisible();
  await expect(dock).toHaveCount(0);
  await expect(page.locator('.cashier-pdv-cart__header-back')).toBeVisible();

  const cartRow = page.locator('.cashier-pdv-cart__line').first();
  await expect(cartRow).toContainText('Risoto da casa');
  await cartRow.getByRole('button', { name: 'Aumentar quantidade de Risoto da casa' }).click();
  await expect(page.locator('.cashier-pdv-cart__total')).toContainText('84,00');

  await page.getByRole('button', { name: 'Escolher itens' }).click();
  await expect(card.locator('.cashier-pdv-product-card__quantity')).toHaveText('2');
  await expect(dock).toBeVisible();
});

test('PDV mobile search and quantity controls remain comfortably touchable', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 1024, 'Phone touch-target contract');
  await openNewOrder(page);
  const search = page.getByPlaceholder('Buscar item, descrição ou código');
  const searchBox = await search.boundingBox();
  expect(searchBox).not.toBeNull();
  expect(searchBox?.height ?? 0).toBeGreaterThanOrEqual(44);

  const categories = page.locator('.cashier-pdv-category');
  await expect(categories.first()).toHaveAttribute('aria-pressed', 'true');
  const categoryBox = await categories.first().boundingBox();
  expect(categoryBox?.height ?? 0).toBeGreaterThanOrEqual(44);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('PDV lets the operator edit items and launch from a single order view', async ({ page }) => {
  await openNewOrder(page);
  const card = page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first();
  await card.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();

  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  }
  await expect(page.getByRole('heading', { name: 'Pedido atual' })).toBeVisible();
  const panel = page.locator('.cashier-pdv-cart');
  const line = panel.getByTestId('cashier-pdv-cart-line');
  await expect(line).toHaveCount(1);
  await expect(panel.getByText('Identificação do cliente', { exact: true })).toBeVisible();
  await expect(panel.locator('#pdv-submit-btn')).toBeEnabled();
  await expect(page.locator('#pdv-review-btn')).toBeHidden();

  await line.locator('.cashier-pdv-cart__notes summary').click();
  await line.getByRole('textbox', { name: 'Observação de Risoto da casa' }).fill('Sem cebola');
  await expect(line.locator('.cashier-pdv-cart__notes summary')).toContainText('Sem cebola');
  await expect(panel.locator('.cashier-pdv-cart__total')).toContainText('42,00');

  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await page.getByRole('button', { name: 'Escolher itens' }).click();
    await expect(card.locator('.cashier-pdv-product-card__quantity')).toHaveText('1');
    await page.getByRole('button', { name: 'Carrinho (1)' }).click();
    await expect(line).toContainText('Sem cebola');
    await expect(panel.locator('#pdv-submit-btn')).toBeVisible();
  }
});

test('PDV F4 first exposes or focuses the submit button without launching a sale', async ({ page }) => {
  await openNewOrder(page);
  let saleCount = 0;
  page.on('request', request => { if (request.url().includes('/cardapio/modificadores/venda-direta')) saleCount += 1; });
  await page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first()
    .getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();

  await page.keyboard.press('F4');
  await expect(page.getByRole('heading', { name: 'Pedido atual' })).toBeVisible();
  await expect(page.locator('#pdv-submit-btn')).toBeFocused();
  expect(saleCount).toBe(0);

  await page.keyboard.press('F3');
  const mobile = (page.viewportSize()?.width ?? 1366) < 1280;
  if (mobile) {
    await expect(page.locator('.cashier-pdv-cart__modality-option').filter({ hasText: 'Consumo local' })).toHaveAttribute('aria-pressed', 'true');
  } else {
    await expect(page.getByRole('button', { name: 'Consumo local' })).toHaveAttribute('aria-pressed', 'true');
  }
  await expect(page.locator('#pdv-target-table')).toBeVisible();
  await expect(page.locator('#pdv-target-table')).toBeFocused();

  await page.keyboard.press('F2');
  if (mobile) {
    await expect(page.locator('.cashier-pdv-cart__modality-option').filter({ hasText: 'Retirada' })).toHaveAttribute('aria-pressed', 'true');
  } else {
    await expect(page.locator('.cashier-pdv-cart__modality-option').filter({ hasText: 'Retirada' })).toHaveAttribute('aria-pressed', 'true');
  }
  expect(saleCount).toBe(0);
});

test('PDV has no horizontal overflow at 320px and 430px with optional fields', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 1024, 'Mobile-only widths');
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: 760 });
    await openNewOrder(page);
    const card = page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first();
    await card.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
    await page.getByRole('button', { name: /Carrinho \(1\)/ }).click();
    await expect(page.locator('#pdv-submit-btn')).toBeVisible();
    const overflow = async () => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(await overflow()).toBeLessThanOrEqual(1);
    await page.locator('.cashier-pdv-cart__modality-option').filter({ hasText: 'Delivery' }).click();
    await expect(page.locator('#pdv-customer-phone-input')).toBeVisible();
    await expect(page.locator('#pdv-delivery-address-logradouro')).toBeVisible();
    expect(await overflow()).toBeLessThanOrEqual(1);
  }
});

test('mobile operator switches modality in the order and retains items when returning', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 1280, 'Mobile and tablet order');
  await openNewOrder(page);
  const card = page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first();
  await card.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  const modality = page.locator('.cashier-pdv-cart__modality-option');
  await expect(modality.filter({ hasText: 'Retirada' })).toHaveAttribute('aria-pressed', 'true');
  await modality.filter({ hasText: 'Consumo local' }).click();
  await expect(page.locator('#pdv-target-table')).toBeVisible();
  await modality.filter({ hasText: 'Delivery' }).click();
  await expect(page.locator('#pdv-target-table')).toHaveCount(0);
  await expect(page.locator('#pdv-customer-phone-input')).toBeVisible();
  await expect(page.locator('#pdv-delivery-address-logradouro')).toBeVisible();
  await expect(page.getByTestId('cashier-pdv-cart-line')).toHaveCount(1);
  await page.getByRole('button', { name: 'Escolher itens' }).click();
  await expect(card.locator('.cashier-pdv-product-card__quantity')).toHaveText('1');
  await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  await expect(modality.filter({ hasText: 'Delivery' })).toHaveAttribute('aria-pressed', 'true');
});

test('mobile modality uses three custom touch buttons and no duplicate task bar', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 1280, 'Mobile and tablet order');
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 760 });
    await openNewOrder(page);
    await expect(page.locator('.cashier-pdv-mobile-switch')).toHaveCount(0);
    await expect(page.getByRole('combobox', { name: 'Tipo de atendimento' })).toHaveCount(0);
    // An empty pickup cart hides optional checkout details intentionally.
    await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
    await page.locator('#pdv-review-btn').click();
    const buttons = page.locator('.cashier-pdv-cart__modality-option');
    await expect(buttons).toHaveCount(3);
    for (const button of await buttons.all()) {
      const box = await button.boundingBox();
      expect(box?.height ?? 0).toBeGreaterThanOrEqual(44);
    }
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
  }
});

test('mobile unified checkout keeps action inside bounded viewport', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 768, 'Phone-only sticky confirmation');
  await openNewOrder(page);
  await page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first()
    .getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  const footer = page.locator('.cashier-pdv-cart__footer');
  await expect(footer).toBeVisible();
  await expect(page.locator('#pdv-submit-btn')).toBeEnabled();
  const position = await footer.evaluate((element) => getComputedStyle(element).position);
  expect(position).toBe('static');
  const nav = page.locator('.cashier-mobile-bottom-bar');
  const footerBox = await footer.boundingBox();
  const navBox = await nav.boundingBox();
  expect((footerBox?.y ?? 0) + (footerBox?.height ?? 0)).toBeLessThanOrEqual((navBox?.y ?? 0) + 1);
  await expect(page.locator('.cashier-mobile-bottom-bar')).toBeVisible();
});


test('PDV customizer is scrollable but retains its total and confirm action at phone widths', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 1024, 'Phone-only sizing');
  for (const width of [320, 390, 430]) {
    await page.setViewportSize({ width, height: 700 });
    await openNewOrder(page);
    await page.getByRole('button', { name: 'Personalizar Risoto da casa' }).click();
    const dialog = page.getByRole('dialog', { name: 'Risoto da casa' });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('button', { name: 'Fechar personalização' })).toBeFocused();
    await dialog.getByRole('button', { name: 'Aumentar quantidade' }).click();
    await expect(dialog.locator('.cashier-pdv-config__total')).toContainText('84,00');
    await dialog.getByLabel('Observações (opcional)').fill('Sem cebola');
    const save = dialog.getByRole('button', { name: 'Adicionar ao pedido' });
    await expect(save).toBeVisible();
    const rect = await save.boundingBox();
    expect(rect).not.toBeNull();
    expect((rect?.y ?? 0) + (rect?.height ?? 0)).toBeLessThanOrEqual(701);
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(overflow).toBeLessThanOrEqual(1);
    await save.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('pdv-added-feedback')).toHaveCount(0);
    await expect(page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first()).toHaveClass(/is-just-added/);
    await expect(page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first()
      .locator('.cashier-pdv-product-card__quantity')).toHaveText('2');
  }
});

test('PDV cart animation respects reduced motion, omits add toast and customization Escape restores focus', async ({ page }) => {
  await openNewOrder(page);
  const customize = page.getByRole('button', { name: 'Personalizar Risoto da casa' }).first();
  await customize.focus();
  await customize.click();
  await expect(page.getByRole('dialog', { name: 'Risoto da casa' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: 'Risoto da casa' })).toHaveCount(0);
  await expect(customize).toBeFocused();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  await expect(page.getByTestId('pdv-added-feedback')).toHaveCount(0);
  const productCard = page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first();
  await expect(productCard).toHaveClass(/is-just-added/);
  await expect(productCard).toHaveCSS('animation-name', 'none');
  await expect(page.locator('#pdv-review-btn')).toContainText('1 item');
  const count = page.locator('.cashier-pdv-mobile-cart-cta__count');
  await expect(count).toHaveClass(/is-bumped/);
  await expect(count).toHaveCSS('animation-name', 'none');
});

test('PDV optional customer/payment panels preserve checkout context without additional modals', async ({ page }) => {
  await openNewOrder(page);
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  }
  const cart = page.locator('.cashier-pdv-cart');
  await expect(cart.getByText('Identificação do cliente', { exact: true })).toBeVisible();
  await cart.locator('details').filter({ hasText: 'Identificação do cliente' }).locator('summary').click();
  await cart.getByLabel('Telefone', { exact: true }).fill('(85) 98888-7777');
  await cart.getByLabel('Nome', { exact: true }).fill('Maria');
  await cart.locator('details').filter({ hasText: 'Pagamento' }).locator('summary').click();
  await expect(cart.getByRole('group', { name: 'Forma de pagamento' })).toBeVisible();
  await expect(cart.locator('#pdv-submit-btn')).toBeEnabled();
});


test('PDV phone sales tabs are always visible, left-aligned and scrollbar-free', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 768, 'Phone-only horizontal navigation');

  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 780 });
    await openNewOrder(page);

    const nav = page.getByRole('navigation', { name: 'Telas desta área' });
    const strip = nav.locator('.cashier-subnav__scroll');
    await expect(nav).toBeVisible();
    // Entregas faz parte de Vendas; Acerto permanece sinalizado como pendência do roadmap.
    await expect.poll(()=>nav.locator('.cashier-subnav__button').evaluateAll(nodes=>nodes.map(node=>node.getAttribute('aria-label')))).toEqual([
      'Pedidos', 'Novo pedido', 'Salão', 'Cozinha', 'Entregas', 'Acerto', 'Histórico',
    ]);
    await expect(nav.getByRole('button',{name:'Acerto',exact:true})).toContainText('Pendente');
    await expect(nav.getByRole('button',{name:'Pedidos',exact:true})).toContainText('10');
    await expect(page.getByRole('button', { name: /(?:Mostrar|Ocultar) telas de Vendas/ })).toHaveCount(0);
    await expect(nav.getByRole('button', { name: 'Novo pedido', exact: true })).toHaveAttribute('aria-current', 'page');

    // Native touch scrolling plus visible edge controls, without the grey track.
    await expect.poll(() => strip.evaluate(el => el.scrollLeft)).toBe(0);
    const geometry = await strip.evaluate(el => {
      const viewport = el.getBoundingClientRect();
      const first = el.querySelector('button')!.getBoundingClientRect();
      return {
        leadingGap: Math.round(first.left - viewport.left),
        track: getComputedStyle(el).scrollbarWidth,
        overflow: el.scrollWidth - el.clientWidth,
      };
    });
    expect(geometry.leadingGap).toBeGreaterThanOrEqual(-1);
    expect(geometry.leadingGap).toBeLessThanOrEqual(2);
    expect(geometry.track).toBe('none');

    const previous = nav.locator('.cashier-subnav__arrow').first();
    const next = nav.locator('.cashier-subnav__arrow').last();
    if (geometry.overflow > 2) {
      await expect(previous).toBeVisible();
      await expect(previous).toBeDisabled();
      await expect(next).toBeVisible();
      await expect(next).toBeEnabled();
    } else {
      await expect(previous).toBeHidden();
      await expect(next).toBeHidden();
    }

    const maxScroll = await strip.evaluate(el => {
      const max = el.scrollWidth - el.clientWidth;
      el.scrollLeft = max;
      return max;
    });

    expect(Math.abs(await strip.evaluate(el => el.scrollLeft) - maxScroll)).toBeLessThanOrEqual(1);
    await nav.getByRole('button', { name: 'Cozinha', exact: true }).click();
    await nav.getByRole('button', { name: 'Novo pedido', exact: true }).click();
    await expect(nav).toBeVisible();
    await expect.poll(() => strip.evaluate(el => el.scrollLeft)).toBe(0);
    await expect(page.getByTestId('cashier-pdv-product-card').first()).toBeVisible();

    const horizontalOverflow = await page.evaluate(() =>
      document.documentElement.scrollWidth - document.documentElement.clientWidth
    );
    expect(horizontalOverflow).toBeLessThanOrEqual(1);
  }
});

test('PDV keeps desktop sales navigation in the existing position', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) < 1280, 'Desktop-only navigation baseline');
  await openNewOrder(page);
  await expect(page.getByRole('navigation', { name: 'Telas desta área' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Mostrar telas de Vendas' })).toHaveCount(0);
});


test('novice cashier cannot skip a required product choice via quick add', async ({ page }) => {
  await mockCashierBackend(page);
  await page.route('http://127.0.0.1:8000/produtos/catalogo', async route => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        categorias: [{ id: 'meals', nome: 'Refeições' }],
        produtos: [{
          id: 'required-meal',
          nome: 'Marmita P',
          preco: 20,
          ativo: true,
          categoria_id: 'meals',
          grupos_modificadores: [{
            id: 'protein',
            nome: 'Escolha a proteína',
            min_selecoes: 1,
            max_selecoes: 1,
            tipo: 'obrigatorio',
            recomendado: true,
            opcoes: [
              { id: 'chicken', grupo_id: 'protein', nome: 'Frango', preco_adicional: 0, ativo: true },
              { id: 'beef', grupo_id: 'protein', nome: 'Carne', preco_adicional: 3, ativo: true },
            ],
          }],
        }],
      }),
    });
  });
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'operacao');
    sessionStorage.setItem('koma_active_subtab', 'balcao');
  });
  await page.goto('/?view=caixa');
  const card = page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Marmita P' });
  await expect(card).toBeVisible();
  await expect(card.getByRole('button', { name: 'Adicionar Marmita P rapidamente' })).toHaveCount(0);
  await card.getByRole('button', { name: 'Escolher opções de Marmita P' }).click();
  const dialog = page.getByTestId('cashier-pdv-config-dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByRole('button', { name: 'Adicionar ao pedido' })).toBeDisabled();
  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await expect(page.getByRole('button', { name: /Carrinho \(0\)/ })).toBeVisible();
  } else {
    await expect(page.getByTestId('cashier-pdv-cart-line')).toHaveCount(0);
  }
  await dialog.getByRole('button', { name: 'Selecionar Frango' }).click();
  await expect(dialog.getByRole('button', { name: 'Adicionar ao pedido' })).toBeEnabled();
  await dialog.getByRole('button', { name: 'Adicionar ao pedido' }).click();
  await expect(dialog).toBeHidden();
  await expect(card.locator('.cashier-pdv-product-card__quantity')).toHaveText('1');
  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await page.getByRole('button', { name: /Carrinho \(1\)/ }).click();
  }
  await expect(page.getByTestId('cashier-pdv-cart-line')).toContainText('Frango');
});

test('four fixture-only cashiers stay responsive with 240 products and repeated additions', async ({ browser }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'Exercise synthetic burst once on a phone viewport');
  const numOperators = 4;
  const products = Array.from({ length: 240 }, (_, index) => ({
    id: 'burst-' + index,
    nome: 'Produto ' + index,
    preco: 10 + (index % 12),
    categoria_id: 'cat-' + (index % 24),
    ativo: true,
    grupos_modificadores: [],
  }));
  const categories = Array.from({ length: 24 }, (_, index) => ({
    id: 'cat-' + index, nome: 'Categoria ' + index,
  }));
  const sessions = await Promise.all(Array.from({ length: numOperators }, async () => {
    const context = await browser.newContext({ viewport: { width: 390, height: 780 }, isMobile: true, hasTouch: true });
    const page = await context.newPage();
    await mockCashierBackend(page);
    await page.route('http://127.0.0.1:8000/produtos/catalogo', async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ categorias: categories, produtos: products }) });
    });
    await seedCashierSession(page);
    // The shared fixture initializes Pedidos. Navigate explicitly instead
    // of relying on browser-dependent ordering of multiple init scripts.
    let salePosts = 0;
    page.on('request', request => {
      if (request.method() === 'POST' && request.url().includes('/cardapio/modificadores/venda-direta')) salePosts++;
    });
    return { context, page, getSalePosts: () => salePosts };
  }));
  try {
    const durations = await Promise.all(sessions.map(async ({ page }) => {
      await page.goto('/?view=caixa');
      const salesNav = page.getByRole('navigation', { name: 'Navegação móvel principal' });
      await salesNav.getByRole('button', { name: '+ Pedido', exact: true }).click();
      const search = page.getByRole('searchbox', { name: 'Buscar produtos do cardápio' });
      await expect(search).toBeVisible();
      const card = page.getByTestId('cashier-pdv-product-card').filter({ hasText: /^Produto 0/ }).first();
      const add = card.getByRole('button', { name: 'Adicionar Produto 0 rapidamente' });
      await expect(add).toBeVisible();
      const start = Date.now();
      for (let n = 0; n < 12; n++) await add.click();
      await expect(card.locator('.cashier-pdv-product-card__quantity')).toHaveText('12');
      await search.fill('Produto 199');
      await expect(page.getByTestId('cashier-pdv-product-card')).toHaveCount(1);
      await expect(page.getByTestId('cashier-pdv-product-card').first()).toContainText('Produto 199');
      return Date.now() - start;
    }));
    for (const { getSalePosts } of sessions) expect(getSalePosts()).toBe(0);
    const independent = sessions[1].page.getByRole('button', { name: /Carrinho \(12\)/ });
    await expect(independent).toBeVisible();
    const sorted = durations.slice().sort((a, b) => a - b);
    console.log('PDV fixture-only burst (4 independent sessions, 240 items each, 12 additions/session; not production TPS):', JSON.stringify({
      elapsedPerOperatorMs: durations,
      medianOperatorMs: sorted[2],
      maxOperatorMs: sorted[sorted.length - 1],
    }));
  } finally {
    await Promise.all(sessions.map(({ context }) => context.close()));
  }
});

test('PDV hides quick-add notification but keeps item-edit confirmation', async ({ page }) => {
  await openNewOrder(page);
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  await expect(page.getByTestId('pdv-added-feedback')).toHaveCount(0);
  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  }
  await page.getByRole('button', { name: 'Editar Risoto da casa' }).click();
  const edit = page.getByRole('dialog', { name: 'Risoto da casa' });
  await expect(edit).toBeVisible();
  await edit.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(page.getByTestId('pdv-added-feedback')).toContainText('Item atualizado');
});


test('PDV: cart and products remain reachable by a fixed two-way control after scrolling and quantity edits', async ({ page }, testInfo) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 1024, 'Phone bottom navigation contract');
  await page.setViewportSize({ width: 390, height: 720 });
  await openNewOrder(page);
  const dock = page.locator('#pdv-review-btn');
  const navigation = page.locator('.cashier-mobile-bottom-bar');
  await expect(dock).toBeVisible();
  await expect(dock).toContainText('0 itens');
  await expect(dock).toContainText('R$ 0,00');
  await dock.click();
  const panel = page.locator('#pdv-order-panel');
  const footer = panel.locator('.cashier-pdv-cart__footer');
  await expect(panel.getByText('Carrinho vazio')).toBeVisible();
  await expect(panel.getByText('Identificação do cliente', { exact: true })).toBeHidden();
  await expect(footer).toBeVisible();
  await panel.getByRole('button', { name: 'Escolher itens' }).click();
  const card = page.getByTestId('cashier-pdv-product-card').filter({ hasText: 'Risoto da casa' }).first();
  await card.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  await expect(dock).toBeVisible();
  await expect(dock).toContainText('42,00');
  await dock.click();
  await panel.getByTestId('cashier-pdv-cart-line').first().getByRole('button', { name: 'Aumentar quantidade de Risoto da casa' }).click();
  await expect(footer).toContainText('R$ 84,00');
  await panel.locator('details').filter({ hasText: 'Identificação do cliente' }).locator('summary').click();
  await panel.getByLabel('Nome', { exact: true }).fill('Maria');
  await panel.locator('details').filter({ hasText: 'Pagamento' }).locator('summary').click();
  await panel.getByRole('group', { name: 'Forma de pagamento' }).getByRole('button', { name: 'Pix' }).click();
  // A long checkout scroll must not detach the amount or hide submission.
  await panel.locator('.cashier-pdv-cart__body').evaluate(el => { el.scrollTop = el.scrollHeight; });
  await expect(footer).toBeInViewport();
  const footerBox = await footer.boundingBox();
  const navBox = await navigation.boundingBox();
  expect((footerBox?.y ?? 0) + (footerBox?.height ?? 0)).toBeLessThanOrEqual((navBox?.y ?? 0) + 1);
  await expect(panel.locator('#pdv-submit-btn')).toBeEnabled();
  if (process.env.KOMA_CAPTURE_UI) await page.screenshot({ path: testInfo.outputPath('cart-fixed-footer-390.png') });
  await panel.getByRole('button', { name: 'Escolher itens' }).click();
  await expect(dock).toBeVisible();
  await expect(dock).toContainText('84,00');
  await dock.click();
  await expect(panel.getByLabel('Nome', { exact: true })).toHaveValue('Maria');
  await expect(panel.getByRole('button', { name: 'Pix' })).toHaveAttribute('aria-pressed', 'true');
});

test('PDV checkout maintains a fixed total and no horizontal overflow at 320/430 phone widths', async ({ page }) => {
  test.skip((page.viewportSize()?.width ?? 1366) >= 1024, 'Phone layouts');
  for (const width of [320, 430]) {
    await page.setViewportSize({ width, height: 700 });
    await openNewOrder(page);
    await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
    await page.locator('#pdv-review-btn').click();
    const footer = page.locator('.cashier-pdv-cart__footer');
    const amount = footer.locator('.cashier-pdv-cart__total');
    await expect(footer).toHaveCSS('position', 'static');
    await expect(amount).toContainText('R$ 42,00');
    const left = await footer.evaluate(el => el.getBoundingClientRect().left);
    expect(left).toBeGreaterThanOrEqual(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    await page.locator('.cashier-pdv-cart__modality-option').filter({ hasText: 'Delivery' }).click();
    await expect(page.locator('#pdv-delivery-address-logradouro')).toBeVisible();
    await expect(footer).toBeInViewport();
  }
});

test('PDV checkout dock respects 360/768/1024 layouts and a short mobile viewport', async ({ page }, testInfo) => {
  for (const width of [360, 768, 1024]) {
    await page.setViewportSize({ width, height: 620 });
    await openNewOrder(page);
    await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
    await page.getByRole('button', { name: 'Carrinho (1)' }).click();
    const footer = page.locator('.cashier-pdv-cart__footer');
    await expect(footer).toHaveCSS('position', 'static');
    const nav = page.locator('.cashier-mobile-bottom-bar');
    if (width < 1024) {
      await expect(nav).toBeVisible();
      const bottom = await footer.evaluate(el => el.getBoundingClientRect().bottom);
      const navTop = await nav.evaluate(el => el.getBoundingClientRect().top);
      expect(bottom).toBeLessThanOrEqual(navTop + 1);
    } else {
      await expect(nav).toBeHidden();
    }
    await expect(footer.locator('#pdv-submit-btn')).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBeLessThanOrEqual(1);
    if (width === 360 && process.env.KOMA_CAPTURE_UI) {
      await page.evaluate(() => { document.documentElement.dataset.komaTheme = 'light'; });
      await page.screenshot({ path: testInfo.outputPath('light-mobile-cart-360.png') });
    }
  }
});

for (const failure of ['network', 'http'] as const) {
  test(`PDV recupera o carrinho visível e a intenção idempotente após falha ${failure}`, async ({ page }) => {
    await openNewOrder(page);
    const bodies: Array<Record<string, unknown>> = [];
    await page.route('**/cardapio/modificadores/venda-direta', async route => {
      bodies.push(route.request().postDataJSON());
      if (bodies.length === 1) return failure === 'network' ? route.abort('failed') : route.fulfill({ status: 503, json: { detail: 'Falha controlada de venda' } });
      return route.fulfill({ status: 201, json: { ...commands[0], id: 'qa-pdv-recovery', mesa_id: null, tipo: 'Retirada', identificador: 'Balcão', numero_pedido: 9001, delivery_status: 'producao' } });
    });
    await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente', exact: true }).click();
    if ((page.viewportSize()?.width ?? 1366) < 1280) await page.getByRole('button', { name: 'Carrinho (1)' }).click();
    const panel = page.locator('#pdv-order-panel');
    await panel.locator('.cashier-pdv-cart__notes summary').click();
    await panel.getByRole('textbox', { name: 'Observação de Risoto da casa' }).fill('Rascunho preservado na queda');
    await panel.locator('#pdv-submit-btn').click();
    await expect(page.getByText(failure === 'network' ? 'Envio sem confirmação. Confira em Pedidos.' : 'Erro ao registrar venda: Falha controlada de venda', { exact: true })).toBeVisible();
    await expect(panel).toBeVisible();
    await expect(panel.getByTestId('cashier-pdv-cart-line')).toContainText('Risoto da casa');
    await expect(panel.getByTestId('cashier-pdv-cart-line')).toContainText('Rascunho preservado na queda');
    expect(bodies).toHaveLength(1);
    await panel.locator('#pdv-submit-btn').click();
    await expect(page.locator('.orders-board')).toBeVisible();
    expect(bodies).toHaveLength(2);
    expect(bodies[1]).toEqual(bodies[0]);
  });
}

test('PDV não toma a navegação escolhida em outra área enquanto aguarda falha', async ({ page }) => {
  await openNewOrder(page);
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/cardapio/modificadores/venda-direta', async route => {
    await held;
    await route.fulfill({ status: 503, json: { detail: 'Falha tardia controlada' } });
  });
  try {
    await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente', exact: true }).click();
    if ((page.viewportSize()?.width ?? 1366) < 1280) await page.getByRole('button', { name: 'Carrinho (1)' }).click();
    await page.locator('#pdv-submit-btn').click();
    await expect(page.locator('.orders-board')).toBeVisible();
    if (!await page.locator('.cashier-sidebar:visible').isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
    await page.locator('.cashier-sidebar:visible').getByRole('button', { name: /^Configurações$/ }).click();
    release();
    await expect(page.getByText('Erro ao registrar venda: Falha tardia controlada', { exact: true })).toBeVisible();
    await expect(page.locator('.cashier-topbar h2')).toHaveText('Configurações');
    await expect(page.locator('#pdv-order-panel')).toHaveCount(0);
  } finally { release(); }
});

async function openLargeCatalog(page: Page) {
  await mockCashierBackend(page);
  await page.route('**/produtos/catalogo', async (route) => {
    await route.fulfill({ json: {
      categorias: [
        { id: 'cat-pratos', nome: 'Pratos', destino_impressao: 'COZINHA' },
        { id: 'cat-bebidas', nome: 'Bebidas', destino_impressao: 'BAR' },
      ],
      produtos: Array.from({ length: 320 }, (_, index) => ({
        id: String(1000 + index),
        nome: index === 319 ? 'Bebida Caju Especial' : `Refeição ${String(index + 1).padStart(3, '0')}`,
        descricao: index === 319 ? 'Suco da casa' : 'Descrição sintética',
        preco: 12,
        categoria_id: index === 319 ? 'cat-bebidas' : 'cat-pratos',
        ativo: true,
      })),
    } });
  });
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'operacao');
    sessionStorage.setItem('koma_active_subtab', 'balcao');
  });
  await page.goto('/?view=caixa');
  await expect(page.getByRole('heading', { name: 'Refeição 001', exact: true })).toBeVisible();
}

test('PDV mounts the first catalog batch but still searches and adds items from the full catalog', async ({ page }) => {
  await openLargeCatalog(page);
  const cards = page.getByTestId('cashier-pdv-product-card');
  await expect(cards).toHaveCount(40);
  await expect(page.getByText('Bebida Caju Especial', { exact: true })).toHaveCount(0);

  const search = page.getByPlaceholder('Buscar item, descrição ou código');
  await search.fill('Caju Especial');
  await expect(cards).toHaveCount(1);
  const add = cards.getByRole('button', { name: 'Adicionar Bebida Caju Especial rapidamente' });
  await add.focus();
  await page.keyboard.press('Enter');
  await expect(cards.locator('.cashier-pdv-product-card__quantity')).toHaveText('1');

  await search.fill('');
  await expect(cards).toHaveCount(40);
  await page.getByRole('button', { name: 'Bebidas', exact: true }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.locator('.cashier-pdv-product-card__quantity')).toHaveText('1');
});

test('PDV continues scrolling and supports keyboard access to the next catalog batch', async ({ page }) => {
  await openLargeCatalog(page);
  const cards = page.getByTestId('cashier-pdv-product-card');
  const scroll = page.locator('.cashier-pdv-product-scroll');
  await expect(cards).toHaveCount(40);

  await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight; });
  await expect(cards).toHaveCount(80);
  await expect(page.getByRole('heading', { name: 'Refeição 081', exact: true })).toHaveCount(0);

  const next = page.getByRole('button', { name: 'Mostrar mais produtos' });
  await next.focus();
  await expect(next).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(cards).toHaveCount(120);
  await expect(page.getByRole('button', { name: 'Personalizar Refeição 081' })).toBeFocused();

  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    const originalOffset = await scroll.evaluate((element) => element.scrollTop);
    await page.locator('#pdv-review-btn').click();
    await page.getByRole('button', { name: 'Escolher itens' }).click();
    await expect(cards).toHaveCount(120);
    await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(originalOffset);
  }

  for (const count of [160, 200, 240, 280, 320]) {
    await scroll.evaluate((element) => { element.scrollTop = element.scrollHeight; });
    await expect(cards).toHaveCount(count);
  }
  await expect(page.getByRole('heading', { name: 'Bebida Caju Especial' })).toHaveCount(1);
  await expect(next).toHaveCount(0);

  await page.getByRole('button', { name: 'Bebidas', exact: true }).click();
  await expect(cards).toHaveCount(1);
  await page.getByRole('button', { name: 'Todos 320', exact: true }).click();
  await expect(cards).toHaveCount(40);
  await expect.poll(() => scroll.evaluate((element) => element.scrollTop)).toBe(0);
});

for (const failure of ['resposta perdida', '200 incompleto']) {
  test(`PDV exige confirmação após ${failure} e reutiliza a chave ao voltar a rede`, async ({ page, context }) => {
    await openNewOrder(page);
    const sends: unknown[] = [];
    await page.route('**/cardapio/modificadores/venda-direta', route => {
      sends.push(route.request().postDataJSON());
      if (sends.length === 1) return failure === 'resposta perdida'
        ? route.abort('connectionreset') : route.fulfill({ status: 200, json: {} });
      return route.fulfill({ json: { ...commands[0], id: 'qa-original', numero_pedido: 321, delivery_status: 'producao' } });
    });
    await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
    if ((page.viewportSize()?.width ?? 1366) < 1280) await page.getByRole('button', { name: 'Carrinho (1)' }).click();
    const submit = page.locator('#pdv-submit-btn');
    await submit.click();
    await expect(page.getByTestId('pdv-unconfirmed')).toContainText('Sem confirmação');
    await expect(page.getByText('Pedido confirmado e enviado à cozinha.')).toHaveCount(0);
    await context.setOffline(true);
    await expect(submit).toBeDisabled();
    await expect(submit).toHaveText('Sem conexão');
    await context.setOffline(false);
    await expect(submit).toHaveText('Tentar novamente');
    await expect(submit).toBeInViewport();
    expect(sends).toHaveLength(1);
    await submit.evaluate((el: HTMLButtonElement) => { el.click(); el.click(); });
    await expect(page.getByText('Pedido #321 confirmado. Confira em Pedidos.')).toBeVisible();
    expect(sends).toHaveLength(2);
    expect(sends[0]).toEqual(sends[1]);
  });
}

test('PDV impede outra chave após editar envio incerto até conferir o pedido', async ({ page }) => {
  await openNewOrder(page);
  const keys: string[] = [];
  await page.route('**/cardapio/modificadores/venda-direta', route => {
    keys.push(route.request().postDataJSON().idempotency_key);
    if (keys.length === 1) return route.abort('connectionreset');
    return route.fulfill({ json: { id: 'qa-checked' } });
  });
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  if ((page.viewportSize()?.width ?? 1366) < 1280) await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  const submit = page.locator('#pdv-submit-btn');
  await submit.click();
  await expect(submit).toHaveText('Tentar novamente');
  await page.locator('#pdv-order-panel .cashier-pdv-cart__notes summary').click();
  await page.getByRole('textbox', { name: 'Observação de Risoto da casa' }).fill('Sem cebola');
  await submit.click();
  await expect(submit).toBeDisabled();
  expect(keys).toHaveLength(1);
  await page.getByRole('button', { name: 'Já conferi em Pedidos' }).click();
  await expect(submit).toHaveText('Lançar Pedido');
  expect(keys).toHaveLength(1);
  await submit.click();
  await expect.poll(() => new Set(keys).size).toBe(2);
});

test('PDV repete o envio original quando o primeiro POST cadastrou o cliente', async ({ page }) => {
  await openNewOrder(page);
  const sends: Array<Record<string, unknown>> = [];
  await page.route('**/fidelidade/clientes/lookup?*', route => sends.length
    ? route.fulfill({ json: { id: 'cliente-criado', nome: 'Cliente QA' } })
    : route.fulfill({ status: 404, json: { detail: 'Cliente não encontrado' } }));
  await page.route('**/cardapio/modificadores/venda-direta', route => {
    sends.push(route.request().postDataJSON());
    if (sends.length === 1) return route.abort('connectionreset');
    return route.fulfill({ json: { id: 'qa-original', numero_pedido: 321, delivery_status: 'producao' } });
  });
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  if ((page.viewportSize()?.width ?? 1366) < 1280) await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  const cart = page.locator('.cashier-pdv-cart');
  await cart.locator('details').filter({ hasText: 'Identificação do cliente' }).locator('summary').click();
  const lookup = page.waitForResponse(res => res.url().includes('/clientes/lookup?') && res.status() === 404);
  await cart.getByLabel('Telefone', { exact: true }).fill('(11) 98888-7777');
  await lookup;
  await cart.getByLabel('Nome', { exact: true }).fill('Cliente QA');
  const submit = cart.locator('#pdv-submit-btn');
  await submit.click();
  await expect(submit).toHaveText('Tentar novamente');
  // Let the 180 ms phone lookup debounce elapse before the operator retries.
  await page.waitForTimeout(600);
  await submit.click();
  await expect(page.getByText('Pedido #321 confirmado. Confira em Pedidos.')).toBeVisible();
  expect(sends).toHaveLength(2);
  expect(sends[0].cliente_id).toBeUndefined();
  expect(sends[1]).toEqual(sends[0]);
});

test('PDV mantém a falha de venda visível se as ofertas chegam inválidas na recuperação', async ({ page }) => {
  await openNewOrder(page);
  await page.route('**/cardapio/modificadores/venda-direta', route =>
    route.fulfill({ status: 503, json: { detail: 'Venda em conferência' } }));
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente' }).click();
  if ((page.viewportSize()?.width ?? 1366) < 1280) await page.getByRole('button', { name: 'Carrinho (1)' }).click();
  await page.locator('#pdv-submit-btn').click();
  await expect(page.getByTestId('pdv-unconfirmed')).toBeVisible();
  await page.route('**/api/cardapio-digital/promocoes', route => route.fulfill({ json: {} }));
  const refreshed = page.waitForResponse(res => res.url().endsWith('/api/cardapio-digital/promocoes'));
  await page.evaluate(() => window.dispatchEvent(new Event('koma_catalog_updated')));
  await (await refreshed).finished();
  await page.evaluate(() => new Promise<void>(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
  await expect(page.getByRole('alert').filter({ hasText: 'Erro ao registrar venda: Venda em conferência' })).toBeVisible({ timeout: 1200 });
});
