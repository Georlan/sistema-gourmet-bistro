import { expect, Page, test } from '@playwright/test';

import { mockCashierBackend, seedCashierSession, cashierConfig, commands, DESKTOP_BREAKPOINT } from './fixtures/cashier';

async function seedReportSession(page: Page) {
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_caixa_token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', 'caixa-e2e');
    sessionStorage.setItem('koma_caixa_name', 'Caixa E2E');
    sessionStorage.setItem('koma_caixa_role', 'caixa');
    localStorage.setItem('token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_tab', 'relatorios');
    sessionStorage.setItem('koma_active_subtab', 'visao_geral');
  });
}

async function seedTeamSession(page: Page) {
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_caixa_token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', 'caixa-e2e');
    sessionStorage.setItem('koma_caixa_name', 'Caixa E2E');
    sessionStorage.setItem('koma_caixa_role', 'caixa');
    localStorage.setItem('token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_tab', 'permissoes_cargos');
    sessionStorage.setItem('koma_active_subtab', 'pessoas');
  });
}

async function seedCatalogSession(page: Page) {
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_caixa_token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', 'caixa-e2e');
    sessionStorage.setItem('koma_caixa_name', 'Caixa E2E');
    sessionStorage.setItem('koma_caixa_role', 'caixa');
    localStorage.setItem('token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
}

async function seedKitchenSession(page: Page) {
  await page.addInitScript(() => {
    const token = 'playwright-kitchen-token';
    const user = {
      id: 'cozinha-e2e',
      nome: 'Cozinha E2E',
      role: 'cozinha',
    };
    sessionStorage.setItem('koma_operator_session_caixa', JSON.stringify({
      token,
      user,
      expiresAt: Date.now() + 60_000,
    }));
    sessionStorage.setItem('koma_caixa_token', token);
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', user.id);
    sessionStorage.setItem('koma_caixa_name', user.nome);
    sessionStorage.setItem('koma_caixa_role', user.role);
  });
}

async function expectNoHorizontalOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(dimensions.bodyWidth).toBeLessThanOrEqual(dimensions.viewport + 1);
}

function cashierSubnavButton(page: Page, name: string) {
  return page.locator('.cashier-subnav').getByRole('button', { name, exact: true });
}

async function swipeDocumentUp(page: Page, region = page.locator('body')) {
  const client = await page.context().newCDPSession(page);
  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Viewport indisponível para o gesto de toque.');
  const bounds = await region.boundingBox();
  if (!bounds) throw new Error('Área de rolagem indisponível.');
  const top = Math.max(bounds.y, 0);
  const bottom = Math.min(bounds.y + bounds.height, viewport.height);
  const x = Math.round(bounds.x + bounds.width / 2);
  const startY = Math.round(top + (bottom - top) * 0.78);
  const endY = Math.round(top + (bottom - top) * 0.28);

  await client.send('Input.dispatchTouchEvent', {
    type: 'touchStart',
    touchPoints: [{ x, y: startY }],
  });
  for (let step = 1; step <= 6; step += 1) {
    await client.send('Input.dispatchTouchEvent', {
      type: 'touchMove',
      touchPoints: [{ x, y: startY + ((endY - startY) * step) / 6 }],
    });
  }
  await client.send('Input.dispatchTouchEvent', {
    type: 'touchEnd',
    touchPoints: [],
  });
}

test('login continua utilizável sem overflow horizontal', async ({ page }) => {
  await page.goto('/?view=caixa');

  await expect(page.getByLabel('E-MAIL')).toBeVisible();
  await expect(page.getByLabel('Senha', { exact: true })).toBeVisible();
  await page.getByLabel('E-MAIL').fill('caixa@koma.test');
  await page.getByLabel('Senha', { exact: true }).fill('senha-segura-e2e');
  await expect(page.getByRole('button', { name: 'Entrar' })).toBeEnabled();
  await expectNoHorizontalOverflow(page);
});

test('Caixa respeita scroll móvel e colunas simultâneas no desktop', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.goto('/?view=caixa');

  const board = page.locator('.orders-board');
  await expect(board).toBeVisible();
  await expect(page.locator('.orders-card--salon')).toHaveCount(commands.length);
  await expectNoHorizontalOverflow(page);

  const viewport = page.viewportSize();
  if (!viewport) throw new Error('Viewport não configurado.');

  const enabledColumns = page.locator('.orders-column:not(.is-channel-disabled)');
  const stageTabs = page.getByRole('tablist', { name: 'Filas de atendimento' });

  if (await stageTabs.isVisible()) {
    await expect(stageTabs).toBeVisible();
    await expect(page.getByRole('tab')).toHaveCount(3);
    await expect(page.getByRole('tab', { name: /Mesas/ })).toHaveAttribute('aria-selected', 'true');

    if (viewport.width <= 767) {
      // The order list scrolls independently; the stage selector stays put.
      const scrollOwner = page.locator('.orders-workspace__scroll-region');
      const toolbarBefore = await stageTabs.boundingBox();
      const scrollBefore = await scrollOwner.evaluate(el => el.scrollTop);
      expect(await scrollOwner.evaluate(el => el.scrollHeight - el.clientHeight)).toBeGreaterThan(0);
      await swipeDocumentUp(page, scrollOwner);
      await expect.poll(() => scrollOwner.evaluate(el => el.scrollTop)).toBeGreaterThan(scrollBefore);
      if (!toolbarBefore) throw new Error('Seletor de filas fora da tela.');
      expect((await stageTabs.boundingBox())?.y).toBeCloseTo(toolbarBefore.y, 0);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    }
    await page.getByRole('tab', { name: /Retiradas/ }).click();
    await expect(page.getByRole('tab', { name: /Retiradas/ })).toHaveAttribute('aria-selected', 'true');
    await expect(enabledColumns.and(page.getByRole('region', { name: 'Retiradas', exact: true }))).toBeVisible();
  } else {
    await expect(stageTabs).toBeHidden();
    await expect(enabledColumns).toHaveCount(3);
    for (const column of await enabledColumns.all()) {
      await expect(column).toBeVisible();
    }

    const positions = await enabledColumns.evaluateAll(columns => columns.map(column => {
      const rect = column.getBoundingClientRect();
      return { left: rect.left, right: rect.right, width: rect.width };
    }));
    expect(positions.every(position => position.width > 0)).toBe(true);
    expect(positions[0].right).toBeLessThanOrEqual(positions[1].left + 1);
    expect(positions[1].right).toBeLessThanOrEqual(positions[2].left + 1);

    const expandedThemeButton = page.locator('#btn-caixa-theme');
    await expect(expandedThemeButton).toBeVisible();
    await expect(page.locator('#btn-caixa-text-size')).toBeVisible();

    await expandedThemeButton.click();
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'light');
    const pendingItemsWarning = page.getByText('Outro item continua em preparo.', { exact: true });
    await expect(pendingItemsWarning).toBeVisible();
    await expect.poll(() => pendingItemsWarning.evaluate(element => getComputedStyle(element).color)).toBe('rgb(23, 61, 80)');

    await cashierSubnavButton(page, 'Salão').click();
    const freeTableCard = page.locator('[data-table-status="free"]').first();
    const occupiedTableCard = page.locator('[data-table-status="occupied"]').first();
    const freeTableAction = freeTableCard.getByRole('button', { name: /^Abrir pedido/ });
    const occupiedTableAction = occupiedTableCard.getByRole('button', { name: /^Ver comanda/ });
    await expect(freeTableAction).toBeVisible();
    await expect(occupiedTableAction).toBeVisible();
    await expect(freeTableCard.locator('.koma-salon-card__state')).toHaveText('Livre');
    // The current Salão encodes occupancy in the identity strip and in text.
    const identityColors = await Promise.all([freeTableCard, occupiedTableCard].map(card =>
      card.locator('.koma-salon-card__identity').evaluate(el => getComputedStyle(el).backgroundColor)));
    expect(identityColors[0]).not.toBe(identityColors[1]);

    const rail = page.getByRole('separator', { name: /Largura do menu/ });
    await rail.focus();
    await page.keyboard.press('ArrowLeft');
    const collapsedSidebar = page.locator('.cashier-sidebar:visible');
    const compactLogo = collapsedSidebar.locator('.cashier-sidebar__logo-wrap--compact');
    await expect(compactLogo).toBeVisible();
    await expect(collapsedSidebar.locator('.cashier-sidebar__logo-wrap--expanded')).toBeHidden();
    await expect(compactLogo.locator('[data-koma-logo="icon"]')).toBeVisible();

    const logoBounds = await compactLogo.evaluate(element => {
      const logo = element.getBoundingClientRect();
      const sidebar = element.closest('.cashier-sidebar')?.getBoundingClientRect();
      return {
        logoWidth: logo.width,
        logoLeft: logo.left,
        logoRight: logo.right,
        sidebarLeft: sidebar?.left ?? 0,
        sidebarRight: sidebar?.right ?? 0,
      };
    });
    expect(logoBounds.logoWidth).toBeLessThanOrEqual(35);
    expect(logoBounds.logoLeft).toBeGreaterThanOrEqual(logoBounds.sidebarLeft - 1);
    expect(logoBounds.logoRight).toBeLessThanOrEqual(logoBounds.sidebarRight + 1);
    await expect(page.locator('#btn-caixa-theme')).toBeVisible();
    await expect(page.locator('#btn-caixa-text-size')).toBeVisible();
  }
});

test('Cozinha conclui preparo pela API operacional', async ({ page }) => {
  await mockCashierBackend(page);
  await seedKitchenSession(page);
  await page.goto('/?view=caixa');

  const finishButton = page.locator('#kitchen-finish-btn-item-e2e-1');
  await expect(finishButton).toBeVisible();

  const statusRequest = page.waitForRequest(request => {
    const url = new URL(request.url());
    return request.method() === 'PUT'
      && url.pathname === '/comandas/itens/item-e2e-1/status'
      && url.searchParams.get('status') === 'pronto';
  });

  await finishButton.click();
  await statusRequest;
});

test('áreas de gestão usam navegação consolidada sem listas redundantes', async ({ page }) => {
  const viewport = page.viewportSize();
  test.skip(!viewport || viewport.width < DESKTOP_BREAKPOINT, 'Fluxo coberto nas variações desktop.');

  await mockCashierBackend(page);
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: {
      ...cashierConfig, plano: 'premium', plano_efetivo: 'premium',
      entitlements: { ...cashierConfig.entitlements, loyalty: true },
    },
  }));
  await seedCashierSession(page);
  await page.goto('/?view=caixa');

  const desktopSidebar = page.locator('.cashier-sidebar:visible');
  await desktopSidebar.getByRole('button', { name: 'Cardápio', exact: true }).click();
  const catalogProducts = cashierSubnavButton(page, 'Produtos');
  await expect(catalogProducts).toBeVisible();
  await catalogProducts.click();
  await expect(cashierSubnavButton(page, 'Preparo e impressão')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Abrir busca de produtos', exact: true })).toBeVisible();
  await expect(page.getByLabel('Categorias do cardápio')).toBeVisible();
  const filters = page.getByRole('button', { name: 'Filtros', exact: true });
  await expect(page.getByLabel('Filtrar por disponibilidade')).toBeHidden();
  await filters.click();
  await expect(page.getByLabel('Filtrar por disponibilidade')).toBeVisible();
  await filters.click();
  // Products keeps one category action under Mais ações; the Preparo toolbar is not mounted here.
  const actions = page.getByRole('button', { name: 'Mais ações', exact: true });
  await actions.click();
  await expect(page.getByRole('button', { name: 'Nova categoria', exact: true })).toHaveCount(1);
  await actions.click();
  await expect(page.getByLabel('Buscar categorias')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Pratos', exact: true })).toHaveCount(0);

  await cashierSubnavButton(page, 'Preparo e impressão').click();
  await expect(page.getByLabel('Buscar categorias')).toBeVisible();
  await expect(page.getByLabel('Rotas de impressão')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Nova categoria', exact: true })).toBeVisible();
  await expect(page.getByText('cat-pratos', { exact: true })).toHaveCount(0);

  await desktopSidebar.getByRole('button', { name: 'Estoque & compras', exact: true }).click();
  await expect(cashierSubnavButton(page, 'Ingredientes')).toBeVisible();
  await expect(cashierSubnavButton(page, 'Compras')).toBeVisible();
  await expect(cashierSubnavButton(page, 'Inventário')).toBeVisible();
  await expect(cashierSubnavButton(page, 'Fornecedores')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Entradas', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Reposição', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Fichas técnicas', exact: true })).toBeVisible();
  await expect(page.getByText('ID: ins-arroz', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Fichas técnicas', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Fichas técnicas universais', exact: true })).toBeVisible();
  const recipe = page.getByRole('dialog');
  await expect(recipe.getByRole('combobox').filter({ has: page.locator('option[value="101"]') })).toHaveValue('101');
  await expect(recipe.getByRole('combobox').filter({ has: page.locator('option[value="ins-arroz"]') })).toHaveValue('ins-arroz');
  await page.getByRole('button', { name: 'Fechar fichas técnicas' }).click();

  await cashierSubnavButton(page, 'Compras').click();
  await expect(page.getByRole('heading', { name: 'Tudo que mudou', exact: true })).toBeVisible();
  await expect(page.getByLabel('Buscar no histórico de estoque')).toBeVisible();
  await expect(page.getByText('Distribuidora E2E · NF-900')).toBeVisible();
  await expect(page.getByText('Avaria')).toBeVisible();

  await desktopSidebar.getByRole('button', { name: 'Relacionamento', exact: true }).click();
  await cashierSubnavButton(page, 'Clientes').click();
  await expect(page.getByLabel('Buscar clientes')).toBeVisible();
  await expect(cashierSubnavButton(page, 'Clientes')).toHaveAttribute('aria-current', 'page');
  await cashierSubnavButton(page, 'Benefícios').click();
  await expect(page.getByRole('region', { name: 'Programa vigente' })).toBeVisible();
  await expect(page.getByRole('table')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test('Cardápio mantém filtros e ações principais fáceis em qualquer largura', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCatalogSession(page);
  await page.goto('/?view=caixa');

  const menuNav = page.getByRole('navigation', { name: 'Telas desta área' });
  for (const label of ['Produtos', 'Complementos', 'Promoções e vitrine', 'Preparo e impressão']) {
    await expect(menuNav.getByRole('button', { name: label, exact: true })).toBeInViewport({ ratio: 1 });
  }
  await expect(menuNav.locator('button[data-navigation-id] svg')).toHaveCount(0);
  const navGeometry = await menuNav.evaluate(nav => {
    const buttons = Array.from(nav.querySelectorAll('button[data-navigation-id]'));
    const first = buttons.at(0)!.getBoundingClientRect();
    const last = buttons.at(-1)!.getBoundingClientRect();
    return { leftInset: first.left - nav.getBoundingClientRect().left, sameRow: first.top === last.top, height: first.height };
  });
  if ((page.viewportSize()?.width ?? 0) < 768) {
    expect(navGeometry.leftInset).toBeLessThanOrEqual(16);
    expect(navGeometry.sameRow).toBe(true);
    expect(navGeometry.height).toBeGreaterThanOrEqual(44);
  }
  await expect(menuNav.getByRole('button', { name: 'Produtos', exact: true })).toHaveAttribute('aria-current', 'page');
  await menuNav.getByRole('button', { name: 'Complementos', exact: true }).click();
  await expect(menuNav.getByRole('button', { name: 'Complementos', exact: true })).toHaveAttribute('aria-current', 'page');
  await menuNav.getByRole('button', { name: 'Promoções e vitrine', exact: true }).click();
  await expect(page.locator('#menu-promotions-heading')).toBeVisible();
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await page.screenshot({ path: test.info().outputPath('Promocoes.png'), animations: 'disabled' });
  }
  await menuNav.getByRole('button', { name: 'Preparo e impressão', exact: true }).click();
  await expect(page.getByLabel('Buscar categorias')).toBeVisible();
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await page.screenshot({ path: test.info().outputPath('Preparo.png'), animations: 'disabled' });
  }
  await menuNav.getByRole('button', { name: 'Produtos', exact: true }).click();
  await expect(page.getByRole('button', { name: 'Abrir busca de produtos', exact: true })).toBeVisible();
  await expect(page.getByLabel('Categorias do cardápio')).toBeVisible();
  const filters = page.getByRole('button', { name: 'Filtros', exact: true });
  if (await filters.isVisible()) await filters.click();
  await expect(page.getByLabel('Filtrar por disponibilidade')).toBeVisible();
  if (await filters.isVisible()) await filters.click();
  await expect(page.getByText('Risoto da casa', { exact: true })).toBeVisible();
  await expect(page.getByText('Suco natural', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  const moreActions = page.getByRole('button', { name: 'Mais ações', exact: true });
  if (await moreActions.isVisible()) await moreActions.click();
  await page.getByRole('button', { name: 'Selecionar produtos', exact: true }).click();
  await page.getByRole('button', { name: 'Selecionar todos os 2', exact: true }).click();
  await expect(page.getByText('2 produtos selecionados', { exact: true })).toBeVisible();
  const batchAvailabilityRequest = page.waitForRequest(request => (
    request.method() === 'PATCH'
    && new URL(request.url()).pathname === '/produtos/disponibilidade'
  ));
  await page.locator('section').filter({ hasText: '2 produtos selecionados' }).getByRole('button', { name: 'Pausar', exact: true }).click();
  await batchAvailabilityRequest;

  await page.getByRole('button', { name: 'Novo produto', exact: true }).click();
  const productDialog = page.getByRole('dialog', { name: 'Novo produto' });
  await expect(productDialog).toBeVisible();
  await expect(productDialog.getByLabel('Código do produto')).toHaveValue('202');
  await expect(productDialog.getByLabel('Nome do produto')).toBeVisible();
  await expect(productDialog.getByLabel('Preço de venda')).toBeVisible();
  await expect(productDialog.getByLabel('Categoria', { exact: true })).toHaveValue('cat-pratos');
  const name = productDialog.getByLabel('Nome do produto');
  await name.fill('Produto provisório');
  await expect(productDialog.getByText('Foto do produto')).toBeHidden();
  await productDialog.getByRole('tab', { name: 'Fotos', exact: true }).click();
  await expect(productDialog.getByText('Foto do produto')).toBeVisible();
  await expect(productDialog.locator('input[type="file"]')).toHaveCount(1);
  const chooser = page.waitForEvent('filechooser');
  await productDialog.getByRole('button', { name: 'Adicionar foto do produto', exact: true }).click();
  expect((await chooser).isMultiple()).toBe(false);
  await productDialog.getByRole('tab', { name: 'Produto', exact: true }).click();
  await expect(name).toHaveValue('Produto provisório');
  await expectNoHorizontalOverflow(page);
  await productDialog.getByRole('button', { name: 'Fechar' }).click();

  await page.locator('#cardapio-subtab-categorias').click();
  await expect(page.getByLabel('Buscar categorias')).toBeVisible();
  await expect(page.getByLabel('Rotas de impressão')).toBeVisible();
  const categorySearch = page.getByLabel('Buscar categorias');
  await categorySearch.fill('Pratos');
  await expect(page.getByRole('button', { name: 'Mover Pratos para baixo' })).toBeDisabled();
  await page.getByRole('button', { name: 'Limpar filtros para reordenar' }).click();
  await expect(page.getByRole('button', { name: 'Mover Pratos para baixo' })).toBeEnabled();
  const routeRequest = page.waitForRequest(request => (
    request.method() === 'PUT'
    && new URL(request.url()).pathname === '/produtos/categorias/cat-pratos'
  ));
  const printRouteGroup = page.getByRole('group', { name: 'Escolher impressão para Pratos' });
  await expect(printRouteGroup.getByRole('button', { name: 'Imprimir na cozinha para Pratos' })).toHaveAttribute('aria-pressed', 'true');
  await printRouteGroup.getByRole('button', { name: 'Não imprimir para Pratos' }).click();
  await routeRequest;
  await page.locator('article').filter({ has: page.getByRole('heading', { name: 'Pratos', exact: true }) }).getByRole('button', { name: 'Ver 1 produto', exact: true }).click();
  await expect(page.getByRole('button', { name: /^Pratos: 1 item/ })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Risoto da casa', { exact: true })).toBeVisible();
  await expect(page.getByText('Suco natural', { exact: true })).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test('Relatórios preservam uma leitura responsiva sem consultas legadas duplicadas', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  await mockCashierBackend(page);
  await seedReportSession(page);
  await page.goto('/?view=caixa');

  await expect(page.getByText('Recebido no dia do pagamento, menos estornos do período', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  expect(requests.filter(path => path === '/relatorios/visao-geral')).toHaveLength(1);
  expect(requests.filter(path => path === '/garcons/relatorio')).toHaveLength(0);

  const reportsSubnav = page.locator('.cashier-subnav');
  const reportLabels = ['Visão geral', 'Recebimentos', 'DRE Gerencial', 'Fluxo de Caixa',
    'Contas a pagar e receber', 'Vendas por produto', 'Inteligência do Cardápio', 'Desempenho da equipe', 'Entregas'];
  await expect(reportsSubnav.locator('button[data-navigation-id]')).toHaveCount(reportLabels.length);
  for (const label of reportLabels) await expect(reportsSubnav.getByRole('button', { name: label, exact: true })).toHaveCount(1);

  const visibleSidebar = page.locator('.cashier-sidebar:visible');
  if (await visibleSidebar.isVisible()) {
    const reportShortcuts = visibleSidebar.getByLabel('Atalhos de Relatórios');
    for (const label of ['Visão geral', 'Recebimentos', 'Vendas por produto', 'Desempenho da equipe']) {
      await expect(reportShortcuts.getByRole('button', { name: label, exact: true })).toHaveCount(0);
      await expect(reportsSubnav.getByRole('button', { name: label, exact: true })).toBeVisible();
    }
  }

  await reportsSubnav.getByRole('button', { name: 'Recebimentos', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Conciliação por meio de pagamento', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await reportsSubnav.getByRole('button', { name: 'Vendas por produto', exact: true }).click();
  await expect(page.getByText('Consumo não é faturamento.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Unidades', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Valor', exact: true })).toBeVisible();
  await expect(page.getByText('CMV estimado', { exact: true })).toBeVisible();
  expect(requests.filter(path => path === '/produtos/categorias')).toHaveLength(0);
  await expectNoHorizontalOverflow(page);

  await reportsSubnav.getByRole('button', { name: 'Desempenho da equipe', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Desempenho', exact: true })).toBeVisible();
  await expect(page.getByText('Valor atribuído', { exact: true })).toBeVisible();
  expect(requests.filter(path => path === '/garcons/relatorio')).toHaveLength(0);
  await expectNoHorizontalOverflow(page);
});

test('Equipe concentra convites e acessos sem funções ou consultas duplicadas', async ({ page }) => {
  const requests: string[] = [];
  page.on('request', request => requests.push(new URL(request.url()).pathname));
  await mockCashierBackend(page);
  await seedTeamSession(page);
  await page.goto('/?view=caixa');

  await expect(page.getByLabel('Buscar pessoa')).toBeVisible();
  await expect(page.getByText('Administradora E2E', { exact: true })).toBeVisible();
  await expect(page.getByText('Garçom E2E', { exact: true })).toBeVisible();
  await expect(page.getByText('Convite E2E', { exact: true })).toBeVisible();
  await expect(page.getByText('Acesso ativo', { exact: true })).toHaveCount(2);
  await expect(page.getByText('Aguardando ativação', { exact: true })).toBeVisible();
  expect(requests.filter(path => path === '/caixa/funcionarios')).toHaveLength(1);

  await page.getByRole('button', { name: 'Convites 1', exact: true }).click();
  await expect(page.getByText('Convite E2E', { exact: true })).toBeVisible();
  await expect(page.getByText('Administradora E2E', { exact: true })).toHaveCount(0);

  await page.getByRole('button', { name: 'Convidar pessoa', exact: true }).click();
  const inviteDialog = page.getByRole('dialog', { name: 'Convidar para a equipe' });
  await expect(inviteDialog).toBeVisible();
  await expect(inviteDialog.getByText('Operador de caixa', { exact: true })).toBeVisible();
  await expect(inviteDialog.getByText('Entregador', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await inviteDialog.getByRole('button', { name: 'Fechar convite' }).click();

  const teamSubnav = page.locator('.cashier-subnav');
  await expect(teamSubnav.locator('[data-navigation-id]')).toHaveCount(3);

  const visibleSidebar = page.locator('.cashier-sidebar:visible');
  if (await visibleSidebar.isVisible()) {
    await expect(visibleSidebar.getByLabel('Atalhos de Equipe')).toHaveCount(0);
    await expect(visibleSidebar.getByRole('button', { name: 'Configurações', exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(teamSubnav.getByRole('button', { name: 'Pessoas', exact: true })).toBeVisible();
    await expect(teamSubnav.getByRole('button', { name: 'Funções e acessos', exact: true })).toBeVisible();
    await expect(teamSubnav.getByRole('button', { name: 'Entregadores', exact: true })).toBeVisible();
  }

  await teamSubnav.getByRole('button', { name: 'Funções e acessos', exact: true }).click();
  await expect(page.getByLabel('Funções e acessos')).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Operador de caixa', exact: true })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Operador Caixa', exact: true })).toHaveCount(0);
  expect(requests.filter(path => path === '/relatorios/cargos-permissoes')).toHaveLength(1);
  await expectNoHorizontalOverflow(page);
});

test('estoque mantém títulos, listas e ações utilizáveis em qualquer largura', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'estoque');
    sessionStorage.setItem('koma_active_subtab', 'insumos');
  });
  await page.goto('/?view=caixa');

  // Banners now retain one accessible screen heading without consuming space.
  const stockHeading = page.getByRole('heading', { level: 1, name: 'Reposição', exact: true });
  await expect(stockHeading).toHaveCount(1);
  await expect(page.getByText('Arroz arbóreo', { exact: true })).toBeVisible();
  await expect(page.getByLabel('Buscar ingredientes')).toBeVisible();
  await expect(page.getByLabel('Filtrar ingredientes por situação')).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.getByRole('button', { name: 'Fichas técnicas', exact: true }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expectNoHorizontalOverflow(page);
  await page.getByRole('button', { name: 'Fechar fichas técnicas' }).click();

  await cashierSubnavButton(page, 'Compras').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Tudo que mudou', exact: true })).toHaveCount(1);
  await expect(page.getByLabel('Buscar no histórico de estoque')).toBeVisible();
  await expect(page.getByText(/NF-900/)).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await cashierSubnavButton(page, 'Inventário').click();
  await expect(page.getByRole('heading', { level: 1, name: 'Inventário', exact: true })).toHaveCount(1);
  await expect(page.getByRole('heading', { name: 'Nenhum inventário realizado' })).toHaveCount(0);
  await expect(page.getByText('Nenhum inventário realizado', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Novo inventário' })).toBeEnabled();
  await expectNoHorizontalOverflow(page);
});

test('títulos de Relacionamento, Visão geral e Inventário vazio identificam cada tela uma vez', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();

  const sidebar = page.locator('.cashier-sidebar:visible');
  const main = page.getByRole('main');
  for (const [area, title, helper] of [
    ['Relacionamento', 'Relacionamento', 'Quem contatar hoje'],
    ['Relatórios', 'Relatórios — Visão geral', 'Decisões em uma leitura'],
    ['Estoque & compras', 'Inventário', 'Faça a primeira conferência'],
  ]) {
    if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
    await sidebar.getByRole('button', { name: area, exact: true }).click();
    if (title === 'Inventário') await cashierSubnavButton(page, 'Inventário').click();

    await expect(main.getByRole('heading', { level: 1 })).toHaveAccessibleName(title);
    await expect(main.getByText(helper, { exact: true })).toBeVisible();
    await expect(main.getByRole('heading').first()).toHaveAccessibleName(title);
    await expect(main.getByRole('heading', { name: title, exact: true })).toHaveCount(1);
    if (area === 'Relacionamento') {
      await expect(main.getByRole('heading', { level: 2, name: helper })).toBeVisible();
    } else {
      await expect(main.getByRole('heading', { name: helper })).toHaveCount(0);
    }
  }
});
