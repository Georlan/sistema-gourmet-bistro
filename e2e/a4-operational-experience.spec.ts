import { expect, type Page, test, type WebSocketRoute } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { API_ORIGIN, openOperationalScenario } from './fixtures/operational';

function cashierSubnavButton(page: Page, name: string) {
  if (name === 'Novo pedido' && (page.viewportSize()?.width || 0) < 769) {
    return page.getByRole('button', { name: '+ Pedido', exact: true });
  }
  return page.locator('.cashier-subnav').getByRole('button', { name, exact: true });
}

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);
  expect(overflow).toBe(false);
}

test.describe('Frente A4 — Experiência operacional', () => {
  test.beforeEach(async ({ page }) => {
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  });

  test('tempo até a primeira ação útil no Caixa é rápido e sem overflow', async ({ page }, testInfo) => {
    const pageErrors: string[] = [];
    page.on('pageerror', err => pageErrors.push(err.message));

    await mockCashierBackend(page);
    await seedCashierSession(page);

    const startMs = Date.now();
    await page.goto('/?view=caixa');
    await expect(page.locator('.orders-board')).toBeVisible({ timeout: 10_000 });
    const firstActionBtn = cashierSubnavButton(page, 'Novo pedido');
    await expect(firstActionBtn).toBeEnabled();
    const boardReadyMs = Date.now() - startMs;

    await firstActionBtn.click();
    await expect(page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente', exact: true })).toBeVisible();
    const firstActionMs = Date.now() - startMs;

    await testInfo.attach('a4-ttfa-metrics.json', {
      body: JSON.stringify({
        project: testInfo.project.name,
        boardReadyMs,
        firstActionMs,
      }, null, 2),
      contentType: 'application/json',
    });

    expect(boardReadyMs).toBeLessThan(10_000);
    expect(firstActionMs).toBeLessThan(12_000);
    await expectNoHorizontalOverflow(page);
    expect(pageErrors).toEqual([]);
  });

  test('PDV com catálogo grande (120 produtos) busca e adiciona sem travar ou estourar tela', async ({ page }) => {
    const categories = Array.from({ length: 8 }, (_, idx) => ({
      id: `cat-a4-${idx + 1}`,
      nome: `Categoria ${idx + 1}`,
      destino_impressao: idx % 2 === 0 ? 'COZINHA' : 'BAR',
    }));
    const products = Array.from({ length: 120 }, (_, idx) => ({
      id: `prod-a4-${idx + 1}`,
      nome: `Produto Grande ${idx + 1}`,
      preco: idx + 1,
      categoria_id: categories[idx % categories.length].id,
      ativo: true,
    }));

    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.route(`${API_ORIGIN}/produtos/catalogo`, route =>
      route.fulfill({ json: { categorias: categories, produtos: products } }),
    );

    await page.goto('/?view=caixa');
    await expect(page.locator('.orders-board')).toBeVisible({ timeout: 10_000 });
    await cashierSubnavButton(page, 'Novo pedido').click();

    await expect(page.getByRole('button', { name: 'Adicionar Produto Grande 1 rapidamente', exact: true })).toBeVisible();
    const searchInput = page.locator('input[placeholder*="Buscar"]:visible').last();
    await expect(searchInput).toBeVisible();
    await searchInput.fill('Produto Grande 115');

    const targetAddBtn = page.getByRole('button', { name: 'Adicionar Produto Grande 115 rapidamente', exact: true });
    await expect(targetAddBtn).toBeVisible();
    await targetAddBtn.click();

    const cartBtn = page.getByRole('button', { name: /^Carrinho \(/ });
    if (await cartBtn.isVisible()) await cartBtn.click();
    await expect(page.locator('#pdv-submit-btn').locator('..').getByText('R$ 115,00', { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('pedidos simultâneos no Kanban renderizam sem quebra de layout', async ({ page }) => {
    const now = Date.now();
    const simultaneousTableOrders = Array.from({ length: 12 }, (_, idx) => ({
      id: `cmd-sim-${idx + 1}`,
      restaurante_id: 99001,
      mesa_id: idx + 1,
      garcom_id: 'caixa-e2e',
      garcom_nome: 'Caixa E2E',
      tipo: 'Consumo no Local',
      numero_pedido: 800 + idx,
      fechada: false,
      valor_pago: 0,
      criado_em: new Date(now - (idx + 1) * 30_000).toISOString(),
      itens: [
        {
          id: `item-sim-${idx + 1}`,
          produto_id: '101',
          produto: { nome: `Prato Simultâneo ${idx + 1}` },
          preco_unit: 32,
          observacao: '',
          cliente_nome: 'Consumo Geral',
          status: idx % 2 === 0 ? 'preparando' : 'pronto',
          pago: false,
        },
      ],
    }));

    const simultaneousDelivery = Array.from({ length: 4 }, (_, idx) => ({
      id: `del-sim-${idx + 1}`,
      numero_pedido: 900 + idx,
      tipo: 'Delivery',
      fechada: false,
      identificador: `Cliente Entrega ${idx + 1}`,
      criado_em: new Date(now - (idx + 1) * 45_000).toISOString(),
      delivery_status: idx < 2 ? 'em_preparo' : 'saiu_para_entrega',
      delivery_endereco: `Rua Teste, ${100 + idx}`,
      lancamentos: [{ id: `launch-del-${idx + 1}`, origem: 'cardapio' }],
      itens: [
        {
          id: `item-del-${idx + 1}`,
          lancamento_id: `launch-del-${idx + 1}`,
          produto_id: '101',
          produto: { nome: 'Risoto da casa' },
          status: idx < 2 ? 'preparando' : 'pronto',
          preco_unit: 42,
        },
      ],
    }));

    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.route(`${API_ORIGIN}/comandas/detalhes/todos*`, route =>
      route.fulfill({ json: simultaneousTableOrders }),
    );
    await page.route(`${API_ORIGIN}/comandas/delivery/ativos*`, route =>
      route.fulfill({ json: simultaneousDelivery }),
    );

    await page.goto('/?view=caixa');
    const board = page.locator('.orders-board');
    await expect(board).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Pedido #800').first()).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });

  test('atualização do Kanban ocorre sem recarregar a página', async ({ page }) => {
    let includeLiveOrder = false;
    let wsRoute: WebSocketRoute | undefined;
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//, socket => {
      wsRoute = socket;
      socket.onMessage(() => {});
    });

    await page.route(`${API_ORIGIN}/comandas/detalhes/todos*`, async route => {
      if (!includeLiveOrder) return route.fallback();
      await route.fulfill({
        json: [
          {
            id: 'cmd-live-991',
            restaurante_id: 99001,
            mesa_id: 3,
            garcom_id: 'caixa-e2e',
            garcom_nome: 'Caixa E2E',
            tipo: 'Consumo no Local',
            numero_pedido: 991,
            fechada: false,
            valor_pago: 0,
            criado_em: new Date().toISOString(),
            itens: [
              {
                id: 'item-live-991',
                produto_id: '101',
                produto: { nome: 'Pedido Tempo Real 991' },
                preco_unit: 42,
                observacao: '',
                cliente_nome: 'Consumo Geral',
                status: 'preparando',
                pago: false,
              },
            ],
          },
        ],
      });
    });

    await page.goto('/?view=caixa');
    await expect(page.locator('.orders-board')).toBeVisible({ timeout: 10_000 });
    await expect(page.getByText('Pedido #991')).toHaveCount(0);

    includeLiveOrder = true;
    await expect.poll(() => Boolean(wsRoute)).toBe(true);
    wsRoute!.send(JSON.stringify({ event: 'ORDER_UPDATED' }));

    await expect(page.getByText('Pedido #991').first()).toBeVisible({ timeout: 5000 });
    await expectNoHorizontalOverflow(page);
  });

  test('fechamento de mesa conclui fluxo completo sem recarregar', async ({ page }) => {
    let released = false;
    await openOperationalScenario(page, { subtab: 'mesas', statuses: ['entregue', 'entregue'] });

    await page.route(`${API_ORIGIN}/comandas/detalhes/todos?*`, async route => {
      if (released) await route.fulfill({ json: [] });
      else await route.fallback();
    });
    await page.route(`${API_ORIGIN}/mesas/`, async route => {
      if (released) {
        await route.fulfill({
          json: [
            { id: 7, nome: 'Mesa 7', capacidade: 4, status: 'livre' },
            { id: 8, nome: 'Mesa 8', capacidade: 4, status: 'livre' },
          ],
        });
      } else {
        await route.fallback();
      }
    });
    await page.route(`${API_ORIGIN}/caixa/mesas/7/pagar`, async route => {
      const body = route.request().postDataJSON();
      released = true;
      await route.fulfill({ status: 201, json: { valor: body.valor, status: 'aprovado' } });
    });

    await page.locator('article[data-table-status="occupied"]').getByRole('button', { name: /^Ver comanda/ }).click();
    await page.getByRole('dialog', { name: 'Mesa 07', exact: true }).getByRole('button', { name: 'Receber', exact: true }).click();
    await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
    await page.locator('button[type="submit"]').click();

    await expect(page.locator('.cashier-topbar__identity').getByRole('status').filter({ hasText: 'Mesa 07 fechada.' })).toBeVisible();
    await expect(page.locator('article[data-table-status="occupied"]')).toHaveCount(0);
    await expectNoHorizontalOverflow(page);
  });

  test('reconexão após falha de rede preserva operação e recupera ao tentar novamente', async ({ page }) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));

    let offline = false;
    let reads = 0;
    await page.route(`${API_ORIGIN}/comandas/delivery/ativos`, async route => {
      reads += 1;
      await route.fulfill(offline ? { status: 503, json: {} } : { json: [] });
    });

    await page.goto('/?view=caixa');
    const board = page.locator('.orders-board');
    await expect(board).toBeVisible({ timeout: 10_000 });

    offline = true;
    await page.evaluate(() => {
      window.dispatchEvent(new CustomEvent('koma_orders_updated', {
        detail: { resources: ['digital'] },
      }));
    });

    const warning = page.getByRole('alert').filter({ hasText: /Pedidos digitais desatualizados/ });
    await expect(warning).toBeVisible();
    await expect(board).toBeVisible();

    const readsAfterFailure = reads;
    offline = false;
    await warning.getByRole('button', { name: 'Tentar novamente' }).click();

    await expect(warning).toHaveCount(0);
    await expect(board).toBeVisible();
    expect(reads).toBeGreaterThan(readsAfterFailure);
    await expectNoHorizontalOverflow(page);
  });
});
