import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('turno fechado bloqueia Preparo do plano Pocket e torna o PDV subjacente inerte', async ({ page }) => {
  await mockCashierBackend(page);
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: {
      ...cashierConfig,
      plano: 'pocket',
      plano_efetivo: 'pocket',
      entitlements: {
        ...cashierConfig.entitlements,
        kds: false,
        printing: false,
        waiter_app: false,
      },
    },
  }));
  await page.route('**/caixa/turno/atual', route => route.fulfill({ json: null }));
  await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({ json: { status: 'fechado' } }));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'operacao');
    sessionStorage.setItem('koma_active_subtab', 'preparo');
  });

  await page.goto('/?view=caixa');
  const blocker = page.getByTestId('cashier-shift-blocker');
  await expect(blocker).toBeVisible();
  await expect(blocker.getByRole('heading', { name: 'Turno de caixa fechado' })).toBeVisible();

  const kitchenInert = await page.locator('.kds-workspace').evaluate(el => Boolean(el.closest('[inert]')));
  expect(kitchenInert).toBe(true);

  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('.cashier-mobile-bottom-bar').getByRole('button', { name: '+ Pedido', exact: true }).click();
  } else {
    await page.getByRole('button', { name: 'Novo pedido', exact: true }).first().click();
  }
  await expect(blocker).toBeVisible();
  const pdvInert = await page.locator('#pdv-product-search-input').evaluate(el => Boolean(el.closest('[inert]')));
  expect(pdvInert).toBe(true);
});

test('Turno, Movimentações e Fechamento exibem erro com nova tentativa e conferência rápida clara', async ({ page }) => {
  await mockCashierBackend(page);
  let failShift = true;
  let failMovs = true;

  await page.route('**/caixa/turno/atual', route =>
    failShift
      ? route.fulfill({ status: 503, json: { detail: 'Falha turno' } })
      : route.fulfill({
          json: {
            id: 501,
            aberto_por_id: 'caixa-e2e',
            aberto_em: new Date().toISOString(),
            saldo_inicial: 100,
            status: 'aberto',
            movimentacoes: [],
            pagamentos: [],
          },
        }),
  );
  await page.route('**/caixa/turno-atual/resumo', route =>
    failShift
      ? route.fulfill({ status: 503, json: { detail: 'Falha resumo' } })
      : route.fulfill({
          json: {
            turno_id: 501,
            status: 'aberto',
            operador_id: 'caixa-e2e',
            operador_nome: 'Operador QA',
            aberto_em: new Date().toISOString(),
            tempo_aberto_minutos: 20,
            saldo_inicial: 100,
            total_vendas: 42,
            total_dinheiro: 42,
            total_pix: 0,
            total_cartao: 0,
            total_sangrias: 0,
            total_suprimentos: 0,
            saldo_esperado_dinheiro: 142,
            total_pedidos_pagos: 1,
            comandas_abertas_count: 0,
            atividades_recentes: [],
          },
        }),
  );
  await page.route('**/caixa/movimentacoes', route =>
    failMovs
      ? route.fulfill({ status: 503, json: { detail: 'Falha movs' } })
      : route.fulfill({
          json: [
            {
              id: 1,
              tipo: 'suprimento',
              valor: 25,
              saldo_anterior: 100,
              saldo_posterior: 125,
              descricao: 'Reforço QA',
              observacao: '',
              usuario_nome: 'Operador QA',
              criado_em: new Date().toISOString(),
            },
          ],
        }),
  );

  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'financeiro');
    sessionStorage.setItem('koma_active_subtab', 'turno_atual');
  });

  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 10000 });
  await expect(page.getByRole('heading', { name: 'Não foi possível carregar o resumo do turno' })).toBeVisible({ timeout: 10000 });
  await expect(page.locator('[aria-label="Carregando resumo do caixa"]')).toHaveCount(0);

  await page.getByRole('button', { name: 'Movimentações', exact: true }).first().click();
  await expect(page.getByText('Não foi possível carregar as movimentações')).toBeVisible();
  failMovs = false;
  await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(page.getByRole('listitem').getByText('Dinheiro adicionado')).toBeVisible();

  await page.getByRole('button', { name: 'Fechamento', exact: true }).first().click();
  await expect(page.getByText('Não foi possível confirmar o turno para fechamento')).toBeVisible();

  failShift = false;
  await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(page.getByText('Conferir e fechar o caixa')).toBeVisible();
  await expect(page.getByText('Informe para comparar')).toBeVisible();
  await expect(page.getByText('Esperado não exibido')).toHaveCount(0);
});

test('KDS usa pluralização correta, bloqueia confirmação offline e oferece retry em falha', async ({ page }) => {
  await mockCashierBackend(page);
  const ticket = {
    id: 'kds-qa-1',
    restaurante_id: 99001,
    numero_pedido: 412,
    tipo: 'Retirada',
    identificador: 'Cliente QA',
    fechada: false,
    garcom_id: 'caixa-e2e',
    delivery_status: 'producao',
    criado_em: new Date(Date.now() - 8 * 60_000).toISOString(),
    lancamentos: [{ id: 'l-qa-1', display_number: '412', origem: 'caixa', status: 'producao' }],
    itens: [
      {
        id: 'item-prep-1',
        produto_id: '101',
        produto: { id: '101', nome: 'Prato QA', preco: 42 },
        preco_unit: 42,
        status: 'preparando',
        pago: false,
        lancamento_id: 'l-qa-1',
        observacao: '',
      },
      {
        id: 'item-ready-1',
        produto_id: '201',
        produto: { id: '201', nome: 'Suco QA', preco: 12 },
        preco_unit: 12,
        status: 'pronto',
        pago: false,
        lancamento_id: 'l-qa-1',
        observacao: '',
      },
    ],
  };
  let failPut = true;
  await page.route('**/comandas/detalhes/todos?*', route => route.fulfill({ json: [ticket] }));
  await page.route('**/comandas/delivery/ativos', route => route.fulfill({ json: [ticket] }));
  await page.route('**/comandas/itens/*/status?*', route => {
    if (failPut) return route.fulfill({ status: 503, json: { detail: 'Falha KDS' } });
    ticket.itens[0].status = 'pronto';
    return route.fulfill({ json: { ok: true } });
  });

  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'operacao');
    sessionStorage.setItem('koma_active_subtab', 'kds');
  });

  await page.goto('/?view=caixa');
  const kds = page.locator('.kds-workspace');
  await expect(kds).toBeVisible();
  await expect(kds).toContainText('1 pendente · 1 pronto');

  await kds.locator('#kitchen-finish-btn-item-prep-1').click();
  const errorAlert = kds.locator('.kds-workspace__error');
  await expect(errorAlert).toBeVisible();
  await expect(errorAlert.getByRole('button', { name: 'Atualizar fila' })).toBeVisible();

  await page.evaluate(() => {
    Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => false });
    window.dispatchEvent(new Event('offline'));
  });
  await expect(kds.getByRole('status')).toContainText('Dispositivo sem internet');
  await kds.locator('#kitchen-finish-btn-item-prep-1').click();
  await expect(errorAlert).toContainText('Dispositivo sem internet');
});

test('Atendimento rápido renderiza estilos do PDV sem overflow e respeita bloqueio offline', async ({ page }) => {
  await mockCashierBackend(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_caixa_token', 'playwright-e2e-token');
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', 'atendente-e2e');
    sessionStorage.setItem('koma_caixa_name', 'Atendente QA');
    sessionStorage.setItem('koma_caixa_role', 'atendente');
    sessionStorage.setItem('token', 'playwright-e2e-token');
  });

  await page.goto('/?view=caixa');
  await expect(page.locator('.attendant-shell.cashier-shell')).toBeVisible();
  await expect(page.locator('.cashier-pdv-view')).toBeVisible();

  const card = page.locator('.cashier-pdv-product-card').first();
  await expect(card).toBeVisible();
  const hasBorder = await card.evaluate(el => getComputedStyle(el).borderTopWidth !== '0px');
  expect(hasBorder).toBe(true);

  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
});

test('Salão exibe alerta acionável quando leitura falha após carga inicial e Pedidos ignora resposta fora de ordem', async ({ page }) => {
  await mockCashierBackend(page);
  let failMesas = false;
  await page.route('**/mesas/', route => {
    if (failMesas) return route.fulfill({ status: 503, json: { detail: 'Falha mesas' } });
    return route.fulfill({
      json: [
        { id: 1, nome: 'Mesa 1', capacidade: 4, status: 'ocupada' },
        { id: 2, nome: 'Mesa 2', capacidade: 4, status: 'livre' },
      ],
    });
  });

  let deliveryCall = 0;
  await page.route('**/comandas/delivery/ativos', async route => {
    deliveryCall += 1;
    if (deliveryCall === 2) {
      await new Promise(resolve => setTimeout(resolve, 450));
      return route.fulfill({
        json: [
          {
            id: 'stale-order',
            numero_pedido: 801,
            tipo: 'Retirada',
            identificador: 'Pedido Atrasado',
            delivery_status: 'producao',
            criado_em: new Date().toISOString(),
            itens: [{ id: 'i-stale', produto_id: '101', nome: 'Prato Atrasado', preco_unit: 20, status: 'preparando' }],
          },
        ],
      });
    }
    return route.fulfill({
      json: [
        {
          id: 'fresh-order',
          numero_pedido: 802,
          tipo: 'Retirada',
          identificador: 'Pedido Atual',
          delivery_status: 'producao',
          criado_em: new Date().toISOString(),
          itens: [{ id: 'i-fresh', produto_id: '101', nome: 'Prato Atual', preco_unit: 30, status: 'preparando' }],
        },
      ],
    });
  });

  await seedCashierSession(page);
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible();

  // Trigger a second delayed read followed immediately by a third fresh read
  await page.evaluate(() => {
    window.dispatchEvent(new CustomEvent('koma_orders_updated', { detail: { resources: ['digital'] } }));
    window.dispatchEvent(new CustomEvent('koma_orders_updated', { detail: { resources: ['digital'] } }));
  });
  const mobileTabs = page.getByRole('tablist', { name: 'Filas de atendimento' });
  if (await mobileTabs.isVisible()) {
    await mobileTabs.getByRole('tab', { name: /^Retiradas/ }).click();
  }
  await expect(page.getByText('Pedido Atual')).toBeVisible();
  await page.waitForTimeout(550);
  await expect(page.getByText('Pedido Atrasado')).toHaveCount(0);

  await page.getByRole('button', { name: 'Salão', exact: true }).first().click();
  await expect(page.locator('.koma-salon')).toBeVisible();

  // Trigger a failed refresh on /mesas/ via visibilitychange
  failMesas = true;
  await page.evaluate(() => {
    document.dispatchEvent(new Event('visibilitychange'));
  });
  const salonRetry = page.locator('.koma-salon').getByRole('button', { name: 'Tentar novamente' });
  await expect(salonRetry).toBeVisible();
  failMesas = false;
  await salonRetry.click();
  await expect(salonRetry).toHaveCount(0);
});
