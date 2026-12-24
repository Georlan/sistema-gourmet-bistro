import { BrowserContext, expect, Page, test } from '@playwright/test';
import { showStage } from './fixtures/operational';

const API_ORIGIN = 'http://127.0.0.1:8000';
const now = new Date().toISOString();

const cashierConfig = {
  taxa_servico_ativa: true,
  taxa_servico_padrao: 10,
  unificar_vias_delivery: false,
  perm_garcom_delivery: true,
  perm_garcom_editar: true,
  perm_garcom_taxas: true,
  perm_garcom_cancelar: true,
  perm_garcom_status: true,
  perm_garcom_abrir_vazia: true,
  perm_garcom_print: true,
  perm_garcom_fechar: true,
  perm_garcom_desconto: true,
  perm_garcom_acrescimo: true,
  perm_garcom_pessoas: true,
  perm_garcom_transferir_mesa: true,
  perm_garcom_transferir_item: true,
  perm_garcom_chamar: true,
  perm_garcom_ociosas: true,
};

function makeOrder(
  id: string,
  numero: number,
  tipo: 'Retirada' | 'Delivery',
  itemValue: number,
  extra: Record<string, unknown> = {},
) {
  return {
    id,
    restaurante_id: 99001,
    mesa_id: null,
    garcom_id: 'caixa-e2e',
    tipo,
    identificador: tipo === 'Retirada' ? 'Ana Retirada' : 'Bruno Delivery',
    numero_pedido: numero,
    fechada: false,
    valor_pago: 0,
    criado_em: now,
    delivery_status: 'pendente',
    impressao_primeira_via_falhou: false,
    delivery_telefone: tipo === 'Retirada' ? '85999990001' : '85999990002',
    delivery_endereco: tipo === 'Delivery' ? 'Rua das Flores, 123' : null,
    delivery_taxa: tipo === 'Delivery' ? 5 : 0,
    delivery_forma_pagamento: 'dinheiro',
    delivery_troco_para: 100,
    motoboy_id: null,
    lancamentos: [{ id: `launch-${id}`, origem: 'cardapio', timestamp: now }],
    itens: [{
      id: `item-${id}`,
      produto_id: tipo === 'Retirada' ? '101' : '102',
      preco_unit: itemValue,
      observacao: '',
      cliente_nome: tipo === 'Retirada' ? 'Ana Retirada' : 'Bruno Delivery',
      status: 'preparando',
      pago: false,
      produto: {
        id: tipo === 'Retirada' ? '101' : '102',
        nome: tipo === 'Retirada' ? 'Pizza Retirada' : 'Pizza Delivery',
        preco: itemValue,
        ativo: true,
      },
    }],
    ...extra,
  };
}

async function seedCashierSession(page: Page, subTab = 'retiradas') {
  await page.addInitScript((initialSubTab) => {
    sessionStorage.setItem('koma_caixa_token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', 'caixa-e2e');
    sessionStorage.setItem('koma_caixa_name', 'Caixa E2E');
    sessionStorage.setItem('koma_caixa_role', 'caixa');
    localStorage.setItem('token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_tab', 'operacao');
    sessionStorage.setItem('koma_active_subtab', initialSubTab);
  }, subTab);
}

async function expectNoHorizontalOverflow(page: Page) {
  const sizes = await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(sizes.documentWidth).toBeLessThanOrEqual(sizes.viewport + 1);
  expect(sizes.bodyWidth).toBeLessThanOrEqual(sizes.viewport + 1);
}

async function mockFulfillmentBackend(
  page: Page,
  initial: { pickupStatus?: string; deliveryStatus?: string; pickupPrintFailure?: boolean; serviceModes?: string[] } = {},
) {
  let pickup = makeOrder('pickup-workspace-e2e', 5001, 'Retirada', 48, {
    delivery_status: initial.pickupStatus || 'pendente',
  });
  let delivery = makeOrder('delivery-workspace-e2e', 5002, 'Delivery', 55, {
    delivery_status: initial.deliveryStatus || 'pendente',
  });
  let acceptCalls = 0;
  let recoveryCalls = 0;
  let dispatchCalls = 0;
  let assignmentCalls = 0;
  let reassignmentCalls = 0;
  let conversionCalls = 0;
  let failActiveReads = false;

  const activeOrders = () => [pickup, delivery].filter((order) =>
    !order.fechada && !['finalizado', 'recusado'].includes(String(order.delivery_status)),
  );

  await page.route(`${API_ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;

    if (pathname === '/api/online-orders/control') {
      await route.fulfill({ json: { auto_accept: false } });
      return;
    }

    if (pathname === '/comandas/delivery/pendentes') {
      await route.fulfill({ json: activeOrders().filter(order => order.delivery_status === 'pendente') });
      return;
    }

    if (pathname === '/comandas/delivery/ativos') {
      if (failActiveReads) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'offline' }) });
        return;
      }
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(activeOrders()) });
      return;
    }

    if (pathname === '/comandas/detalhes/todos') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(activeOrders()) });
      return;
    }

    if (pathname === '/comandas/delivery/retiradas/concluidas-recentes') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname === '/comandas/delivery/entregas/concluidas-recentes') {
      const completed = makeOrder('delivery-completed-e2e', 4999, 'Delivery', 40, {
        fechada: true,
        fechado_em: now,
        delivery_status: 'finalizado',
        valor_pago: 45,
        motoboy_id: 7,
        identificador: 'Cliente Entregue',
      });
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([completed]) });
      return;
    }

    if (pathname.endsWith('/modalidade/opcoes')) {
      await route.fulfill({ json: { options: delivery.motoboy_id ? [] : ['pickup'], address_snapshot: null } });
      return;
    }
    if (pathname.endsWith('/modalidade/previa')) {
      await route.fulfill({ json: { token: 'workspace-preview', previous_fee: 5, delivery_fee: 0, previous_total: 60, total: 55 } });
      return;
    }
    if ((pathname.endsWith('/delivery/converter-retirada') || pathname.endsWith('/modalidade')) && request.method() === 'POST') {
      conversionCalls += 1;
      const body = request.postDataJSON() as { motivo?: string };
      if (!String(body.motivo || '').trim()) {
        await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ detail: 'Motivo obrigatório' }) });
        return;
      }
      delivery = {
        ...delivery,
        tipo: 'Retirada',
        delivery_taxa: 0,
        motoboy_id: null,
      };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(delivery) });
      return;
    }

    if (pathname.endsWith('/delivery/status') && request.method() === 'PUT') {
      const id = pathname.split('/')[2];
      const next = url.searchParams.get('status_novo') || 'pendente';
      if (next === 'aceito' || (next === 'producao' && (id === pickup.id ? pickup.delivery_status : delivery.delivery_status) !== 'aceito')) acceptCalls += 1;
      if (id === pickup.id) pickup = { ...pickup, delivery_status: next,
        impressao_primeira_via_falhou: next === 'aceito' && Boolean(initial.pickupPrintFailure) };
      if (id === delivery.id) delivery = { ...delivery, delivery_status: next };
      const updated = id === pickup.id ? pickup : delivery;
      await new Promise(resolve => setTimeout(resolve, 80));
      await route.fulfill({
        status: 200,
        json: {
          ...updated,
          impressao_primeira_via_falhou: id === pickup.id && next === 'aceito'
            && Boolean(initial.pickupPrintFailure),
        },
      });
      return;
    }

    if (pathname.endsWith('/imprimir-recibo') && request.method() === 'POST') {
      expect(url.searchParams.get('recuperar_primeira_via')).toBe('true');
      recoveryCalls += 1;
      pickup = { ...pickup, impressao_primeira_via_falhou: false };
      await route.fulfill({ json: { status: 'success', job_ids: ['original-first-print'] } });
      return;
    }

    if (pathname.endsWith('/delivery/entregador/reassign') && request.method() === 'POST') {
      reassignmentCalls += 1;
      const body = request.postDataJSON() as { motoboy_id?: number | null; motivo?: string };
      if (!body.motoboy_id || !String(body.motivo || '').trim()) {
        await route.fulfill({ status: 422, contentType: 'application/json', body: JSON.stringify({ detail: 'Motivo obrigatório' }) });
        return;
      }
      delivery = { ...delivery, delivery_status: 'transito', motoboy_id: body.motoboy_id };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(delivery) });
      return;
    }

    if (pathname.endsWith('/delivery/entregador') && request.method() === 'PUT') {
      assignmentCalls += 1;
      const body = request.postDataJSON() as { motoboy_id?: number | null };
      delivery = { ...delivery, motoboy_id: body.motoboy_id ?? null };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(delivery) });
      return;
    }

    if (pathname.endsWith('/delivery/despachar') && request.method() === 'POST') {
      dispatchCalls += 1;
      const body = request.postDataJSON() as { motoboy_id?: number | null };
      delivery = { ...delivery, delivery_status: 'transito', motoboy_id: body.motoboy_id ?? 7 };
      await new Promise(resolve => setTimeout(resolve, 80));
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(delivery) });
      return;
    }

    if (pathname === '/comandas/motoboys/lista') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { id: 7, nome: 'Pedro Entregador', telefone: '85999990007', ativo: true },
          { id: 8, nome: 'Lia Entregas', telefone: '85999990008', ativo: true },
        ]),
      });
      return;
    }

    if (pathname === '/mesas/') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname === '/produtos/catalogo') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          categorias: [{ id: 'cat-pizza', nome: 'Pizzas', destino_impressao: 'COZINHA' }],
          produtos: [
            { id: '101', nome: 'Pizza Retirada', preco: 48, categoria_id: 'cat-pizza', ativo: true },
            { id: '102', nome: 'Pizza Delivery', preco: 55, categoria_id: 'cat-pizza', ativo: true },
          ],
        }),
      });
      return;
    }

    if (pathname === '/caixa/configuracoes') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...cashierConfig, tipos_pedido_ativos: initial.serviceModes,
        ...(initial.pickupPrintFailure ? { plano: 'pro', entitlements: { printing: true } } : {}) }) });
      return;
    }

    if (pathname === '/caixa/turno/atual') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 501,
          aberto_por_id: 'caixa-e2e',
          aberto_em: now,
          saldo_inicial: 100,
          status: 'aberto',
          movimentacoes: [],
          pagamentos: [],
        }),
      });
      return;
    }

    if (pathname === '/caixa/turno-atual/resumo') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          turno_id: 501,
          status: 'aberto',
          operador_id: 'caixa-e2e',
          operador_nome: 'Caixa E2E',
          aberto_em: now,
          tempo_aberto_minutos: 5,
          saldo_inicial: 100,
          total_vendas: 0,
          total_dinheiro: 0,
          total_pix: 0,
          total_cartao: 0,
          total_sangrias: 0,
          total_suprimentos: 0,
          saldo_esperado_dinheiro: 100,
          total_pedidos_pagos: 0,
          atividades_recentes: [],
        }),
      });
      return;
    }

    if (
      pathname === '/caixa/pagamentos/pendentes'
      || pathname === '/auth/usuarios'
      || pathname === '/chat/caixa/conversas'
    ) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname === '/auth/smartpos/caixa/operacao') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  return {
    getAcceptCalls: () => acceptCalls,
    getRecoveryCalls: () => recoveryCalls,
    getDispatchCalls: () => dispatchCalls,
    getAssignmentCalls: () => assignmentCalls,
    getReassignmentCalls: () => reassignmentCalls,
    getConversionCalls: () => conversionCalls,
    setFailActiveReads: (value: boolean) => { failActiveReads = value; },
  };
}

async function openFulfillmentWorkspace(page: Page, name: 'retiradas' | 'entregas') {
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  await page.getByRole('button', { name: 'Buscar tela ou função' }).click();
  const search = page.getByRole('combobox', { name: 'Pesquisar funções do KÔMA' });
  await search.fill(name);
  await page.getByRole('option').filter({ hasText: new RegExp(name, 'i') }).first().click();
}

test('redimensionar Pedidos mantém uma única barra e a fila selecionada', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1366', 'Redimensionamento contínuo no desktop');
  await seedCashierSession(page, 'pedidos');
  await mockFulfillmentBackend(page);
  await page.setViewportSize({ width: 1920, height: 900 });
  await page.goto('/?view=caixa');
  const toolbar = page.locator('.orders-toolbar');
  const filters = toolbar.getByRole('group', { name: 'Filtrar pedidos por atendimento' });
  const tabs = toolbar.getByRole('tablist', { name: 'Filas de atendimento' });
  await filters.getByRole('button', { name: /^Entregas/ }).click();
  for (const [width, font] of [
    [1185, 'padrao'], [1024, 'padrao'], [769, 'padrao'], [768, 'padrao'],
    [430, 'grande'], [390, 'gigante'], [360, 'padrao'], [320, 'gigante'],
    [1366, 'gigante'], [1920, 'padrao'],
  ] as const) {
    await page.evaluate(size => {
      localStorage.setItem('koma_font_size', size);
      window.dispatchEvent(new Event('koma_font_size_changed'));
    }, font);
    await expect(page.locator('html')).toHaveAttribute('data-koma-text-size', font);
    await page.setViewportSize({ width, height: 900 });
    await expect(toolbar.locator('.orders-lane-filters:visible')).toHaveCount(1);
    if (width >= 1024) {
      await expect.poll(() => toolbar.evaluate(bar => {
        const controls = bar.querySelectorAll<HTMLElement>('.orders-lane-filters, .orders-search, .orders-toolbar__actions');
        const centers = Array.from(controls).filter(el => el.offsetWidth).map(el => {
          const rect = el.getBoundingClientRect();
          return rect.top + rect.height / 2;
        });
        return centers.length === 3 && Math.max(...centers) - Math.min(...centers) < 2;
      })).toBe(true);
    }
    await expect.poll(() => toolbar.locator('.orders-filter-button:visible').evaluateAll(buttons =>
      buttons.every(button => button.scrollWidth <= button.clientWidth + 1))).toBe(true);
    await expect(page.locator('.orders-column:visible')).toHaveCount(1);
    await expect(page.locator('.orders-column--delivery')).toBeVisible();
    if (await tabs.isVisible()) {
      await expect(tabs.getByRole('tab', { selected: true })).toHaveAccessibleName(/^Entregas/);
    } else {
      await expect(filters.getByRole('button', { pressed: true })).toHaveAccessibleName(/^Entregas/);
    }
  }
  await filters.getByRole('button', { name: 'Todos' }).click();
  await expect(page.locator('.orders-column:visible')).toHaveCount(3);
});

test('filtros atuam dentro de Pedidos e preservam a busca', async ({ page }) => {
  await seedCashierSession(page, 'pedidos');
  await mockFulfillmentBackend(page);
  await page.goto('/?view=caixa');
  const board = page.locator('.orders-board');
  const top = page.locator('.cashier-subnav');
  const search = page.getByRole('searchbox', { name: 'Buscar pedidos' });
  const mobileFilters = page.getByRole('tablist', { name: 'Filas de atendimento' });
  await expect(board).toBeVisible();
  const toolbar = page.locator('.orders-toolbar');
  const newOrders = toolbar.getByRole('button', { name: /Novos pedidos/ });
  await expect(newOrders).toBeVisible();
  const toolbarBounds = await toolbar.boundingBox();
  const buttonBounds = await newOrders.boundingBox();
  expect(toolbarBounds!.x + toolbarBounds!.width - buttonBounds!.x - buttonBounds!.width).toBeLessThan(22);
  const actions = toolbar.locator('.orders-toolbar__actions');
  await expect(actions.locator('.orders-auto-accept + .orders-new-orders')).toBeVisible();
  await expect(toolbar.locator('summary[aria-label="Mais opções de pedidos"]')).toHaveCount(0);
  await expect(toolbar.getByText(/retiradas? prontas?/i)).toHaveCount(0);
  if (await mobileFilters.isVisible()) {
    const tabs = mobileFilters.getByRole('tab');
    await expect(tabs).toHaveCount(3);
    for (const label of ['Mesas', 'Retiradas', 'Entregas']) {
      await expect(tabs.getByText(label, { exact: true })).toBeVisible();
    }
    const boxes = await tabs.evaluateAll(elements => elements.map(tab => {
      const { width, height, top } = tab.getBoundingClientRect();
      return { width, height, top };
    }));
    for (const box of boxes) {
      expect(box.height).toBeGreaterThanOrEqual(44);
      expect(box.height).toBeLessThanOrEqual(52);
      expect(box.width).toBeCloseTo(boxes[0].width, 0);
      expect(box.top).toBeCloseTo(boxes[0].top, 0);
    }
    await expect(search).toBeVisible();
    const searchBox = (await search.boundingBox())!;
    const centerDifference = Math.abs(searchBox.y + searchBox.height / 2 - (boxes[0].top + boxes[0].height / 2));
    if (centerDifference > 2) {
      expect(searchBox.y).toBeGreaterThanOrEqual(boxes[0].top + boxes[0].height);
      expect(searchBox.y - boxes[0].top - boxes[0].height).toBeLessThanOrEqual(6);
    }
    await search.click();
    await expect(search).toBeFocused();
  } else {
    const filterMarks = toolbar.locator('.orders-desktop-filters svg use');
    await expect(filterMarks).toHaveCount(4);
    await expect.poll(() => filterMarks.evaluateAll(marks => marks.every(mark =>
      (mark as SVGUseElement).getBBox().width > 0))).toBe(true);
  }
  await search.fill('Bruno');
  const desktopFilters = page.getByRole('group', { name: 'Filtrar pedidos por atendimento' });
  const filter = async (name: string) => {
    if (await mobileFilters.isVisible()) await mobileFilters.getByRole('tab', { name: new RegExp(`^${name}`) }).click();
    else await desktopFilters.getByRole('button', { name: new RegExp(`^${name}`) }).click();
  };
  await filter('Entregas');
  await expect(board.getByRole('region', { name: 'Entregas', exact: true })).toBeVisible();
  await expect(board.locator('.orders-column--digital')).toBeHidden();
  await filter('Retiradas');
  await expect(board.getByRole('region', { name: 'Retiradas', exact: true })).toBeVisible();
  await expect(board.locator('.orders-column--delivery')).toBeHidden();
  await expect(search).toHaveValue('Bruno');
  await expect(top.getByRole('button', { name: 'Pedidos', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.locator('#cashier-deliveries-workspace, #cashier-pickups-workspace')).toHaveCount(0);
});

test('Retirada continua aceita e avisa se a via de produção não entrou na fila', async ({ page }) => {
  await seedCashierSession(page);
  const state = await mockFulfillmentBackend(page, { pickupPrintFailure: true });
  await page.goto('/?view=caixa');
  const pickups = page.locator('#cashier-pickups-workspace');
  await pickups.getByRole('button', { name: 'Aceitar pedido' }).click();
  await expect.poll(state.getAcceptCalls).toBe(1);
  await expect(pickups).toContainText('Aceito · aguardando preparo');
  await expect(page.getByText(/A via de produção não entrou na fila/)).toBeVisible();
  await expect(page.getByText(/Use a recuperação no cartão, sem aceitar de novo/)).toBeVisible();
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  await page.getByRole('button', { name: 'Buscar tela ou função' }).click();
  await page.getByRole('combobox', { name: 'Pesquisar funções do KÔMA' }).fill('pedidos');
  await page.getByRole('option').filter({ hasText: /^Pedidos/ }).first().click();
  await showStage(page, 'Retiradas');
  const card = page.locator('.orders-card--digital').filter({ hasText: 'Ana Retirada' });
  await expect(card).toContainText('Via de produção não enfileirada');
  await card.getByRole('button', { name: 'Recuperar via de produção' }).click();
  await expect.poll(state.getRecoveryCalls).toBe(1);
  await expect(card).not.toContainText('Via de produção não enfileirada');
  expect(state.getAcceptCalls()).toBe(1);
});

test('Retiradas e Entregas permitem completar o trabalho normal sem voltar ao Kanban', async ({ page }) => {
  await seedCashierSession(page);
  const state = await mockFulfillmentBackend(page);
  await page.goto('/?view=caixa');
  await openFulfillmentWorkspace(page, 'retiradas');

  const pickups = page.locator('#cashier-pickups-workspace');
  await expect(pickups).toBeVisible();
  await expect(pickups).toContainText('Aguardando aceite');
  await expect(pickups).toContainText(/A cobrar R\$\s*48,00/);
  await expect(pickups).toContainText('Dinheiro');
  await expect(pickups).toContainText(/Troco para R\$\s*100,00/);
  await expect(pickups.getByRole('button', { name: 'Recusar' })).toBeVisible();

  const acceptPickup = pickups.getByRole('button', { name: 'Aceitar pedido' });
  await acceptPickup.evaluate((element) => {
    (element as HTMLButtonElement).click();
    (element as HTMLButtonElement).click();
  });
  await expect.poll(state.getAcceptCalls).toBe(1);
  await expect(pickups).toContainText('Aceito · aguardando preparo');

  await pickups.getByRole('button', { name: 'Pronto para retirada' }).click();
  await expect(pickups).toContainText('Pronto para retirada');
  const pickupCheckout = pickups.getByRole('button', { name: 'Receber pagamento' });
  await expect(pickupCheckout).toBeVisible();
  await pickupCheckout.click();
  await expect(page.getByRole('button', { name: 'Dinheiro', exact: true })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('dialog', { name: 'Receber pagamento' })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Receber pagamento' }).getByRole('heading', { name: 'Pedido #5001', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.reload();
  await openFulfillmentWorkspace(page, 'entregas');

  const deliveries = page.locator('#cashier-deliveries-workspace');
  await expect(deliveries).toBeVisible();
  await expect(deliveries).toContainText('Aguardando aceite');
  await expect(deliveries).toContainText(/A cobrar R\$\s*60,00/);
  await expect(deliveries.getByRole('button', { name: 'Recusar' })).toBeVisible();

  const acceptDelivery = deliveries.getByRole('button', { name: 'Aceitar pedido' });
  await acceptDelivery.evaluate((element) => {
    (element as HTMLButtonElement).click();
    (element as HTMLButtonElement).click();
  });
  await expect.poll(state.getAcceptCalls).toBe(2);
  await expect(deliveries).toContainText('Aceito · aguardando preparo');

  await expect(deliveries.getByRole('combobox', { name: /Entregador do pedido 5002/i })).toHaveCount(0);
  await deliveries.getByRole('button', { name: 'Marcar como pronto' }).click();
  await expect(deliveries).toContainText('Pronto');
  const courierSelect = deliveries.getByRole('combobox', { name: /Entregador do pedido 5002/i });
  await courierSelect.selectOption('7');
  await expect.poll(state.getAssignmentCalls).toBe(1);

  const dispatch = deliveries.getByRole('button', { name: 'Despachar pedido' });
  await dispatch.evaluate((element) => {
    (element as HTMLButtonElement).click();
    (element as HTMLButtonElement).click();
  });
  await expect.poll(state.getDispatchCalls).toBe(1);
  await expect(deliveries).toContainText('Em rota');
  await expect(deliveries).toContainText('Pedro Entregador');
  await deliveries.locator('summary').filter({ hasText: 'Entregas concluídas hoje' }).click();
  await expect(deliveries).toContainText('Pedido #4999');

  state.setFailActiveReads(true);
  await page.evaluate(() => window.dispatchEvent(new Event('koma_orders_updated')));
  await expect(deliveries).toContainText('Mostrando o último estado conhecido');
  await expect(deliveries).toContainText('Em rota');
  state.setFailActiveReads(false);

  const deliveryCheckout = deliveries.getByRole('button', { name: 'Receber pagamento' });
  await expect(deliveryCheckout).toBeVisible();
  await deliveryCheckout.click();
  await expect(page.getByRole('dialog', { name: 'Receber pagamento' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});


test('Pedidos permite atribuir entregador no card e despachar sem abrir detalhes', async ({ page }) => {
  await seedCashierSession(page, 'pedidos');
  const state = await mockFulfillmentBackend(page, {
    pickupStatus: 'finalizado',
    deliveryStatus: 'producao',
  });
  await page.goto('/?view=caixa');

  await page.locator('.orders-mobile-stages__button').filter({ hasText: 'Entregas' }).evaluate((element) => {
    (element as HTMLButtonElement).click();
  });
  const productionCard = page.locator('.orders-card--digital').filter({ hasText: 'Bruno Delivery' });
  await expect(productionCard).toBeVisible();

  await expect(productionCard.getByRole('combobox', { name: /Entregador do pedido 5002/i })).toHaveCount(0);
  await productionCard.getByRole('button', { name: /Marcar como pronto/i }).click();
  await showStage(page, 'Entregas');
  const readyCard = page.locator('.orders-card--closing').filter({ hasText: 'Bruno Delivery' });
  await expect(readyCard).toBeVisible();
  await expect(readyCard).toContainText('Pronto para sair');
  const readyCourierSelect = readyCard.getByRole('combobox', { name: /Entregador do pedido 5002/i });
  await readyCourierSelect.selectOption('7');
  await expect.poll(state.getAssignmentCalls).toBe(1);
  await expect(readyCourierSelect).toHaveValue('7');
  const dispatch = readyCard.getByRole('button', { name: 'Despachar pedido' });
  await expect(dispatch).toBeEnabled();
  await dispatch.click();
  await expect.poll(state.getDispatchCalls).toBe(1);
  await page.locator('.orders-mobile-stages__button').filter({ hasText: 'Entregas' }).evaluate((element) => {
    (element as HTMLButtonElement).click();
  });
  const inRouteCard = page.locator('.orders-card--closing').filter({ hasText: 'Bruno Delivery' });
  await expect(inRouteCard).toContainText('Em rota');
  await expect(inRouteCard).toContainText('Pedro Entregador');
  await expect(inRouteCard.getByRole('combobox', { name: /Entregador do pedido 5002/i })).toHaveCount(0);

  await expect(inRouteCard.getByRole('button', { name: 'Trocar entregador' })).toHaveCount(0);
  await openFulfillmentWorkspace(page, 'entregas');
  const deliveryWorkspace = page.locator('#cashier-deliveries-workspace');
  await deliveryWorkspace.getByRole('button', { name: 'Trocar entregador' }).click();
  const reassignmentDialog = page.getByRole('dialog', { name: 'Trocar entregador' });
  await expect(reassignmentDialog).toBeVisible();
  await expect(reassignmentDialog).toContainText('Pedro Entregador');
  await reassignmentDialog.getByRole('combobox', { name: 'Novo entregador' }).selectOption('8');
  await reassignmentDialog.getByRole('textbox', { name: 'Motivo da troca de entregador' }).fill('Entregador selecionado por engano');
  await reassignmentDialog.getByRole('button', { name: 'Confirmar troca' }).click();
  await expect.poll(state.getReassignmentCalls).toBe(1);
  await expect(reassignmentDialog).toBeHidden();
  await expect(deliveryWorkspace).toContainText('Lia Entregas');
  await expect(deliveryWorkspace).toContainText('Em rota');
  await expectNoHorizontalOverflow(page);
});


test('delivery alterado para retirada sai de Entregas e aparece em Retiradas sem refresh', async ({ page }) => {
  await seedCashierSession(page, 'entregadores');
  const state = await mockFulfillmentBackend(page, {
    pickupStatus: 'finalizado',
    deliveryStatus: 'producao',
  });
  await page.goto('/?view=caixa');

  const deliveries = page.locator('#cashier-deliveries-workspace');
  await expect(deliveries).toBeVisible();
  await expect(deliveries).toContainText('Bruno Delivery');

  await deliveries.getByRole('button', { name: 'Alterar para retirada' }).click();
  const dialog = page.getByRole('dialog', { name: 'Alterar tipo do pedido' });
  await expect(dialog).toBeVisible();
  await dialog.getByRole('textbox', { name: 'Motivo da alteração', exact: true })
    .fill('Cliente avisou que passará para buscar');
  await dialog.getByRole('button', { name: 'Calcular e revisar' }).click();
  await expect(dialog.getByRole('status')).toContainText('R$ 55,00');
  expect(state.getConversionCalls()).toBe(0);
  await dialog.getByRole('button', { name: 'Confirmar alteração' }).click();

  await expect.poll(state.getConversionCalls).toBe(1);
  await expect(dialog).toBeHidden();
  await expect(deliveries).not.toContainText('Bruno Delivery');

  await openFulfillmentWorkspace(page, 'retiradas');
  const pickups = page.locator('#cashier-pickups-workspace');
  await expect(pickups).toBeVisible();
  await expect(pickups).toContainText('Bruno Delivery');
  await expect(pickups).toContainText('Em preparo');

  await pickups.getByRole('button', { name: 'Pronto para retirada' }).click();
  await expect(pickups).toContainText('Pronto para retirada');
  await pickups.getByRole('button', { name: 'Receber pagamento' }).click();
  await expect(page.getByRole('dialog', { name: 'Receber pagamento' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});


async function mockThreeTerminalFulfillmentBackend(context: BrowserContext) {
  let delivery = makeOrder('delivery-multiterminal-e2e', 5100, 'Delivery', 55, {
    delivery_status: 'producao',
    identificador: 'Cliente Multi Terminal',
    delivery_telefone: '85999995100',
    motoboy_id: null,
  });

  const fanoutOrdersUpdated = async () => {
    await Promise.all(context.pages().map(async (terminal) => {
      if (!terminal.url().includes('?view=caixa')) return;
      await terminal.evaluate(() => window.dispatchEvent(new Event('koma_orders_updated'))).catch(() => {});
    }));
  };

  await context.route(`${API_ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;

    if (pathname === '/comandas/delivery/pendentes') {
      await route.fulfill({ json: [] });
      return;
    }

    if (pathname === '/comandas/delivery/ativos' || pathname === '/comandas/detalhes/todos') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([delivery]) });
      return;
    }

    if (
      pathname === '/comandas/delivery/retiradas/concluidas-recentes'
      || pathname === '/comandas/delivery/entregas/concluidas-recentes'
    ) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname.endsWith('/delivery/entregador') && request.method() === 'PUT') {
      const body = request.postDataJSON() as { motoboy_id?: number | null };
      delivery = { ...delivery, motoboy_id: body.motoboy_id ?? null };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(delivery) });
      await fanoutOrdersUpdated();
      return;
    }

    if (pathname.endsWith('/delivery/status') && request.method() === 'PUT') {
      delivery = { ...delivery, delivery_status: url.searchParams.get('status_novo') || delivery.delivery_status };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(delivery) });
      await fanoutOrdersUpdated();
      return;
    }

    if (pathname.endsWith('/delivery/despachar') && request.method() === 'POST') {
      const body = request.postDataJSON() as { motoboy_id?: number | null };
      delivery = {
        ...delivery,
        delivery_status: 'transito',
        motoboy_id: body.motoboy_id ?? delivery.motoboy_id,
      };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(delivery) });
      await fanoutOrdersUpdated();
      return;
    }

    if (pathname.includes('/comandas/itens/') && pathname.endsWith('/status') && request.method() === 'PUT') {
      const itemId = pathname.split('/')[3];
      const nextStatus = url.searchParams.get('status') || 'preparando';
      delivery = {
        ...delivery,
        itens: delivery.itens.map((item: any) =>
          String(item.id) === itemId ? { ...item, status: nextStatus } : item
        ),
      };
      if (url.searchParams.get('avancar_pedido') === 'true' && nextStatus === 'pronto' && delivery.itens.every((item: any) => item.status === 'pronto' || item.status === 'cancelado')) {
        delivery = { ...delivery, delivery_status: 'pronto' };
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(delivery.itens.find((item: any) => String(item.id) === itemId) || {}),
      });
      await fanoutOrdersUpdated();
      return;
    }

    if (pathname === '/comandas/motoboys/lista') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([{ id: 7, nome: 'Pedro Entregador', telefone: '85999990007', ativo: true }]),
      });
      return;
    }

    if (pathname === '/mesas/') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname === '/produtos/catalogo') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          categorias: [{ id: 'cat-pizza', nome: 'Pizzas', destino_impressao: 'COZINHA' }],
          produtos: [{ id: '102', nome: 'Pizza Delivery', preco: 55, categoria_id: 'cat-pizza', ativo: true }],
        }),
      });
      return;
    }

    if (pathname === '/caixa/configuracoes') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...cashierConfig,
          plano: 'pro',
          plano_efetivo: 'pro',
          entitlements: { printing: true, kds: true },
        }),
      });
      return;
    }

    if (pathname === '/caixa/turno/atual') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 501,
          aberto_por_id: 'caixa-e2e',
          aberto_em: now,
          saldo_inicial: 100,
          status: 'aberto',
          movimentacoes: [],
          pagamentos: [],
        }),
      });
      return;
    }

    if (pathname === '/caixa/turno-atual/resumo') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          turno_id: 501,
          status: 'aberto',
          operador_id: 'caixa-e2e',
          operador_nome: 'Caixa E2E',
          aberto_em: now,
          tempo_aberto_minutos: 5,
          saldo_inicial: 100,
          total_vendas: 0,
          total_dinheiro: 0,
          total_pix: 0,
          total_cartao: 0,
          total_sangrias: 0,
          total_suprimentos: 0,
          saldo_esperado_dinheiro: 100,
          total_pedidos_pagos: 0,
          atividades_recentes: [],
        }),
      });
      return;
    }

    if (
      pathname === '/caixa/pagamentos/pendentes'
      || pathname === '/auth/usuarios'
      || pathname === '/chat/caixa/conversas'
    ) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname === '/auth/smartpos/caixa/operacao') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

test('Pedidos, Cozinha e Entregas convergem entre três terminais sem refresh manual', async ({ context }) => {
  await mockThreeTerminalFulfillmentBackend(context);

  const ordersPage = await context.newPage();
  const kitchenPage = await context.newPage();
  const deliveriesPage = await context.newPage();

  await seedCashierSession(ordersPage, 'pedidos');
  await seedCashierSession(kitchenPage, 'kds');
  await seedCashierSession(deliveriesPage, 'entregadores');

  await Promise.all([
    ordersPage.goto('/?view=caixa'),
    kitchenPage.goto('/?view=caixa'),
    deliveriesPage.goto('/?view=caixa'),
  ]);

  await ordersPage.locator('.orders-mobile-stages__button').filter({ hasText: 'Entregas' }).evaluate((element) => {
    (element as HTMLButtonElement).click();
  });

  const ordersCard = ordersPage.locator('.orders-card--digital').filter({ hasText: 'Cliente Multi Terminal' });
  const deliveries = deliveriesPage.locator('#cashier-deliveries-workspace');

  await expect(ordersCard).toBeVisible();
  await expect(deliveries).toContainText('Cliente Multi Terminal');
  await expect(kitchenPage.getByRole('button', { name: /Marcar como pronto: Pizza Delivery/i })).toBeVisible();

  await expect(deliveries.getByRole('combobox', { name: /Entregador do pedido 5100/i })).toHaveCount(0);
  await expect(ordersCard.getByRole('combobox')).toHaveCount(0);
  await kitchenPage.getByRole('button', { name: /Marcar como pronto: Pizza Delivery/i }).click();
  await expect(deliveries).toContainText('Pronto');
  const deliveryCourier = deliveries.getByRole('combobox', { name: /Entregador do pedido 5100/i });
  await deliveryCourier.selectOption('7');
  await expect(deliveries.getByRole('button', { name: 'Despachar pedido' })).toBeEnabled();

  await deliveries.getByRole('button', { name: 'Despachar pedido' }).click();
  await ordersPage.locator('.orders-mobile-stages__button').filter({ hasText: 'Entregas' }).evaluate((element) => {
    (element as HTMLButtonElement).click();
  });

  const routeCard = ordersPage.locator('.orders-card--closing').filter({ hasText: 'Cliente Multi Terminal' });
  await expect(routeCard).toContainText('Em rota');
  await expect(routeCard).toContainText('Pedro Entregador');
  await expect(deliveries).toContainText('Em rota');
  await expectNoHorizontalOverflow(ordersPage);
  await expectNoHorizontalOverflow(kitchenPage);
  await expectNoHorizontalOverflow(deliveriesPage);
});

async function mockTwoTerminalPickupBackend(context: BrowserContext) {
  let pickup = makeOrder('pickup-normal-e2e', 5200, 'Retirada', 40, {
    delivery_status: 'pendente',
    identificador: 'Cliente Retirada E2E',
    delivery_telefone: '85999995200',
    fechada: false,
    pago: true,
    itens: [{
      id: 'item-pickup-5200',
      produto_id: '101',
      preco_unit: 40,
      observacao: '',
      cliente_nome: 'Cliente Retirada E2E',
      status: 'preparando',
      pago: true,
      produto: { nome: 'Hambúrguer Retirada' },
    }],
  });

  const fanoutOrdersUpdated = async () => {
    await Promise.all(context.pages().map(async (terminal) => {
      if (!terminal.url().includes('?view=caixa')) return;
      await terminal.evaluate(() => window.dispatchEvent(new Event('koma_orders_updated'))).catch(() => {});
    }));
  };

  await context.route(`${API_ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;

    if (pathname === '/comandas/delivery/pendentes') {
      await route.fulfill({ json: !pickup.fechada && pickup.delivery_status === 'pendente' ? [pickup] : [] });
      return;
    }

    if (pathname === '/comandas/delivery/ativos' || pathname === '/comandas/detalhes/todos') {
      const activeList = pickup.fechada ? [] : [pickup];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(activeList) });
      return;
    }

    if (pathname === '/comandas/delivery/retiradas/concluidas-recentes') {
      const recent = pickup.fechada ? [{ ...pickup, fechado_em: now, valor_pago: 40 }] : [];
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(recent) });
      return;
    }

    if (pathname === '/comandas/delivery/entregas/concluidas-recentes') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname.endsWith('/delivery/status') && request.method() === 'PUT') {
      const nextStatus = url.searchParams.get('status_novo') || pickup.delivery_status;
      pickup = { ...pickup, delivery_status: nextStatus };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pickup) });
      await fanoutOrdersUpdated();
      return;
    }

    if (pathname.endsWith('/fechar') && request.method() === 'PUT') {
      pickup = { ...pickup, fechada: true, delivery_status: 'finalizado' };
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(pickup) });
      await fanoutOrdersUpdated();
      return;
    }

    if (pathname === '/mesas/') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname === '/produtos/catalogo') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          categorias: [{ id: 'cat-burgers', nome: 'Burgers', destino_impressao: 'COZINHA' }],
          produtos: [{ id: '101', nome: 'Hambúrguer Retirada', preco: 40, categoria_id: 'cat-burgers', ativo: true }],
        }),
      });
      return;
    }

    if (pathname === '/caixa/configuracoes') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...cashierConfig,
          plano: 'pro',
          plano_efetivo: 'pro',
          entitlements: { printing: true, kds: true },
        }),
      });
      return;
    }

    if (pathname === '/caixa/turno/atual') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 501,
          aberto_por_id: 'caixa-e2e',
          aberto_em: now,
          saldo_inicial: 100,
          status: 'aberto',
          movimentacoes: [],
          pagamentos: [],
        }),
      });
      return;
    }

    if (pathname === '/caixa/turno-atual/resumo') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          turno_id: 501,
          status: 'aberto',
          operador_id: 'caixa-e2e',
          operador_nome: 'Caixa E2E',
          aberto_em: now,
          tempo_aberto_minutos: 5,
          saldo_inicial: 100,
          total_vendas: 0,
          total_dinheiro: 0,
          total_pix: 0,
          total_cartao: 0,
          total_sangrias: 0,
          total_suprimentos: 0,
          saldo_esperado_dinheiro: 100,
          total_pedidos_pagos: 0,
          atividades_recentes: [],
        }),
      });
      return;
    }

    if (
      pathname === '/caixa/pagamentos/pendentes'
      || pathname === '/auth/usuarios'
      || pathname === '/chat/caixa/conversas'
      || pathname === '/comandas/motoboys/lista'
    ) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }

    if (pathname === '/auth/smartpos/caixa/operacao') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
      return;
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });
}

test('Pedidos e Retiradas convergem em tempo real para um pedido de retirada normal sem refresh manual', async ({ context }) => {
  await mockTwoTerminalPickupBackend(context);

  const ordersPage = await context.newPage();
  const pickupsPage = await context.newPage();

  await seedCashierSession(ordersPage, 'pedidos');
  await seedCashierSession(pickupsPage, 'retiradas');

  await Promise.all([
    ordersPage.goto('/?view=caixa'),
    pickupsPage.goto('/?view=caixa'),
  ]);

  const pickups = pickupsPage.locator('#cashier-pickups-workspace');
  await expect(pickups).toContainText('Cliente Retirada E2E');
  await expect(pickups).toContainText('Aguardando aceite');
  await expect(ordersPage.getByRole('button', { name: /Novos pedidos/i })).toBeVisible();

  await pickups.getByRole('button', { name: 'Aceitar pedido' }).click();
  await expect(pickups).toContainText('Aceito · aguardando preparo');

  const ordersBalcaoTab = ordersPage.locator('.orders-mobile-stages__button').filter({ hasText: 'Retiradas' });
  await ordersBalcaoTab.waitFor({ state: 'attached' });
  await ordersBalcaoTab.evaluate((element) => { (element as HTMLButtonElement).click(); });

  const ordersCard = ordersPage.locator('.orders-card--digital').filter({ hasText: 'Cliente Retirada E2E' });
  await expect(ordersCard).toBeVisible();
  await expect(ordersCard).toContainText(/Aceito · aguardando preparo/i);

  await ordersCard.getByRole('button', { name: /Pronto para retirada/i }).click();
  await expect(pickups).toContainText('Pronto para retirada');

  await pickups.getByRole('button', { name: 'Confirmar retirada' }).click();
  await expect(pickups.getByText('Nenhuma retirada pronta aguardando cliente.')).toBeVisible();
  await expect(ordersCard).toHaveCount(0);
});

test('sessão recupera estado atualizado de pedidos após reconexão de WebSocket sem refresh manual', async ({ page }) => {
  let delivery = makeOrder('delivery-reconnect-e2e', 5300, 'Delivery', 60, {
    delivery_status: 'producao',
    identificador: 'Cliente Reconexao',
    delivery_telefone: '85999995300',
    motoboy_id: null,
  });

  await page.route(`${API_ORIGIN}/**`, async route => {
    const request = route.request();
    const url = new URL(request.url());
    const { pathname } = url;

    if (pathname === '/comandas/delivery/pendentes') {
      await route.fulfill({ json: [] });
      return;
    }

    if (pathname === '/comandas/delivery/ativos' || pathname === '/comandas/detalhes/todos') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify([delivery]) });
      return;
    }
    if (
      pathname === '/comandas/delivery/retiradas/concluidas-recentes'
      || pathname === '/comandas/delivery/entregas/concluidas-recentes'
      || pathname === '/comandas/motoboys/lista'
      || pathname === '/mesas/'
      || pathname === '/caixa/pagamentos/pendentes'
      || pathname === '/auth/usuarios'
      || pathname === '/chat/caixa/conversas'
    ) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }
    if (pathname === '/caixa/configuracoes') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(cashierConfig) });
      return;
    }
    if (pathname === '/caixa/turno/atual' || pathname === '/caixa/turno-atual/resumo') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ turno_id: 501, status: 'aberto', saldo_inicial: 100, aberto_em: now }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: '{}' });
  });

  await seedCashierSession(page, 'pedidos');
  await page.goto('/?view=caixa');

  const balcaoTab = page.locator('.orders-mobile-stages__button').filter({ hasText: 'Entregas' });
  await balcaoTab.waitFor({ state: 'attached' });
  await balcaoTab.evaluate((element) => { (element as HTMLButtonElement).click(); });

  const ordersCard = page.locator('.orders-card--digital').filter({ hasText: 'Cliente Reconexao' });
  await expect(ordersCard).toBeVisible();
  await expect(ordersCard.getByRole('button', { name: 'Marcar como pronto' })).toBeVisible();

  // Enquanto a sessão fica sem conexão com o WebSocket, o backend avança para "pronto"
  delivery = { ...delivery, delivery_status: 'pronto' };

  // Ao reconectar, o evento koma_orders_updated disparado na reconexão refaz a busca autoritativa
  await page.evaluate(() => window.dispatchEvent(new Event('koma_orders_updated')));

  await showStage(page, 'Entregas');
  const readyCard = page.locator('.orders-card--closing').filter({ hasText: 'Cliente Reconexao' });
  await expect(readyCard).toBeVisible();
  await expect(readyCard).toContainText(/Pronto para sair/i);
  await expect(readyCard.getByRole('button', { name: 'Despachar pedido' })).toBeDisabled();
  await expect(page.locator('.orders-card--digital').filter({ hasText: 'Cliente Reconexao' })).toHaveCount(0);
});


test('cancelar retirada pronta usa lifecycle canônico e remove o pedido sem cobrar', async ({ page }) => {
  await seedCashierSession(page, 'pedidos');
  await mockFulfillmentBackend(page, { pickupStatus: 'pronto' });
  await page.route(`${API_ORIGIN}/api/online-orders/orders/pickup-workspace-e2e/reject`, route =>
    route.fulfill({ status: 409, contentType: 'application/json',
      body: JSON.stringify({ detail: { message: 'O pedido já mudou de status.', current_status: 'ready' } }) }));
  const writes: { path: string; method: string; reason?: string }[] = [];
  page.on('request', request => {
    if (!['PUT', 'POST'].includes(request.method())) return;
    const url = new URL(request.url());
    if (!url.pathname.includes('pickup-workspace-e2e')) return;
    writes.push({ path: url.pathname + url.search, method: request.method(),
      reason: request.postDataJSON()?.reason });
  });
  await page.goto('/?view=caixa');
  await showStage(page, 'Retiradas');
  const card = page.locator('.orders-card--closing').filter({ hasText: 'Ana Retirada' });
  await expect(card).toBeVisible();
  await card.click();
  await page.locator('.orders-detail-modal').getByText('Mais opções', { exact: true }).click();
  await page.locator('.orders-detail-modal').getByRole('button', { name: 'Cancelar pedido', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Cancelar este pedido?' });
  await dialog.getByPlaceholder('Ex.: pedido lançado por engano').fill('Cliente desistiu da retirada');
  await dialog.getByRole('button', { name: 'Cancelar pedido', exact: true }).click();
  await expect(page.getByText('Pedido cancelado e removido da operação ativa.', { exact: true })).toBeVisible();
  await expect(card).toHaveCount(0);
  expect(writes).toEqual([{
    path: '/comandas/pickup-workspace-e2e/delivery/status?status_novo=recusado',
    method: 'PUT', reason: 'Cliente desistiu da retirada',
  }]);
});

test('Entregas mantém o despacho no detalhe e exige seleção de entregador', async ({ page }) => {
  await seedCashierSession(page, 'entregas');
  const state = await mockFulfillmentBackend(page, { deliveryStatus: 'pronto' });
  await page.goto('/?view=caixa');
  const deliveries = page.locator('#cashier-deliveries-workspace');
  await deliveries.getByRole('button', { name: 'Ver pedido', exact: true }).click();
  const dialog = page.locator('.orders-detail-modal');
  const dispatch = dialog.getByRole('button', { name: 'Despachar pedido', exact: true });
  await expect(dispatch).toBeDisabled();
  await dialog.getByRole('combobox', { name: /Entregador do pedido/ }).selectOption('7');
  await expect(dispatch).toBeEnabled();
  await dispatch.click();
  await expect.poll(state.getDispatchCalls).toBe(1);
  await expect(dialog).toHaveCount(0);
  await expect(deliveries).toContainText('Em rota');
});


const mobileLaneCases = [
  { name: 'fonte gigante + Pix', width: 320, modes: ['consumo_local', 'retirada', 'delivery'], lanes: ['Mesas', 'Retiradas', 'Entregas'], pix: true, largeText: true },
  { name: 'completa + Pix', width: 320, modes: ['consumo_local', 'retirada', 'delivery'], lanes: ['Mesas', 'Retiradas', 'Entregas'], pix: true },
  { name: 'sem mesas', width: 360, modes: ['retirada', 'delivery'], lanes: ['Retiradas', 'Entregas'] },
  { name: 'sem entregas', width: 360, modes: ['consumo_local', 'retirada'], lanes: ['Mesas', 'Retiradas'] },
  { name: 'somente retirada + Pix', width: 320, modes: ['retirada'], lanes: ['Retiradas'], pix: true },
  { name: 'somente entrega', width: 390, modes: ['delivery'], lanes: ['Entregas'] },
  { name: 'somente mesas', width: 430, modes: ['consumo_local'], lanes: ['Mesas'] },
  { name: 'completa', width: 430, modes: ['consumo_local', 'retirada', 'delivery'], lanes: ['Mesas', 'Retiradas', 'Entregas'] },
  { name: 'entrega pendente de outro turno', width: 390, modes: ['retirada'], lanes: ['Retiradas', 'Entregas'], outstandingDelivery: true },
];
for (const layout of mobileLaneCases) {
  test(`Pedidos adapta botões: ${layout.name}`, async ({ page }, info) => {
    await page.setViewportSize({ width: layout.width, height: 844 });
    await page.addInitScript(({ theme, largeText }) => {
      localStorage.setItem('@koma:theme', theme);
      if (largeText) localStorage.setItem('koma_font_size', 'gigante');
    }, { theme: info.project.name === 'desktop-1366' ? 'light' : 'dark', largeText: layout.largeText });

    await seedCashierSession(page, 'pedidos');
    await mockFulfillmentBackend(page, {
      serviceModes: layout.modes,
      pickupStatus: layout.modes.includes('retirada') ? 'producao' : 'finalizado',
      deliveryStatus: layout.modes.includes('delivery') || layout.outstandingDelivery ? 'pronto' : 'finalizado',
    });
    await page.route('**/api/online-orders/control', route => route.fulfill({ json: {
      auto_accept: false, paused: false, max_active_orders: 30, counts: { active: 2, pendente: 0 },
    } }));
    if (layout.pix) {
      await page.route('**/payments/direct-pix/pending', route => route.fulfill({ json: [
        { id: 'pix-toolbar', order_number: '5001', customer: 'Cliente QA', amount: '48.00' },
      ] }));
    }
    await page.goto('/?view=caixa');
    const toolbar = page.locator('.orders-toolbar');
    const tabs = toolbar.getByRole('tab');
    await expect(tabs).toHaveText(layout.lanes.map(lane => new RegExp(lane)));
    await expect(toolbar.getByText(/sem entregador/i)).toHaveCount(0);
    await expect(toolbar.getByRole('checkbox', { name: /Aceitar pedidos/ })).not.toBeChecked();
    const acceptance = toolbar.locator('.orders-auto-accept');
    const inbox = toolbar.getByRole('button', { name: /Novos pedidos/ });
    const pix = toolbar.getByRole('button', { name: /Conferir Pix/ });
    const search = toolbar.getByRole('searchbox', { name: 'Buscar pedidos' });
    const controls = [...await tabs.all(), search, acceptance, inbox, ...(layout.pix ? [pix] : [])];
    for (const control of controls) await expect(control).toBeVisible();
    await expect.poll(async () => {
      const boxes = await Promise.all(controls.map(node => node.boundingBox()));
      if (boxes.some(box => !box)) return false;
      const points = boxes.filter(box => box !== null);
      return points.every((a, i) => a.x >= 0 && a.x + a.width <= layout.width && a.height >= 43
        && points.slice(i + 1).every(b => !(a.x + a.width > b.x + 1 && b.x + b.width > a.x + 1 && a.y + a.height > b.y + 1 && b.y + b.height > a.y + 1)));
    }).toBe(true);
    await expect(toolbar.locator('.orders-mobile-stages')).not.toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
    for (const tab of await tabs.all()) {
      await expect(tab).toHaveCSS('border-top-color', 'rgba(0, 0, 0, 0)');
      await tab.click();
      await expect(tab).toHaveAttribute('aria-selected', 'true');
    }
    expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(105);
    if (layout.lanes.length === 1 || (layout.lanes.length === 2 && !layout.pix)) {
      expect((await toolbar.boundingBox())!.height).toBeLessThanOrEqual(54);
    }
    await page.screenshot({ path: info.outputPath('filas.png'), animations: 'disabled' });
    await search.fill('Bruno');
    await expect(search).toHaveValue('Bruno');
    await expectNoHorizontalOverflow(page);
    await toolbar.getByRole('button', { name: 'Limpar busca' }).click();
    await inbox.click();
    await expect(page.getByRole('dialog', { name: 'Novos pedidos', exact: true })).toBeVisible();
    if (layout.lanes.includes('Entregas')) {
      await page.getByRole('dialog', { name: 'Novos pedidos', exact: true }).getByRole('button', { name: /Fechar/ }).click();
      await showStage(page, 'Entregas');
      await expect(page.getByRole('combobox', { name: /Entregador do pedido 5002/i })).toBeVisible();
    }
  });
}
