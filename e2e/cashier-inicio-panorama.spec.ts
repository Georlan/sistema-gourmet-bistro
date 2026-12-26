import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

if (process.env.KOMA_INICIO_VIDEO === '1') {
  test.use({ video: { mode: 'on', size: { width: 1366, height: 768 } } });
}

type ChannelId = 'delivery' | 'retirada' | 'consumo_local';

function buildEffectiveChannels(activeTypes: ChannelId[], paused: boolean) {
  const all: ChannelId[] = ['delivery', 'retirada', 'consumo_local'];
  return Object.fromEntries(
    all.map((id) => {
      const configured = activeTypes.includes(id);
      return [
        id,
        {
          configured,
          effective: configured ? (paused ? 'paused_with_store' : 'active') : 'disabled',
          available_for_configuration: true,
        },
      ];
    }),
  );
}

test('Início: clique rápido no toggle de canal sem piscada, desfazer em 1 toque e novidades sem empurrar Ver relatórios', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, (ws) => ws.onMessage(() => {}));

  let serverTypes: ChannelId[] = ['delivery', 'retirada', 'consumo_local'];
  let putCount = 0;

  await page.route('**/relatorios/hoje', (route) =>
    route.fulfill({
      json: {
        financeiro_disponivel: true,
        ativacao: null,
        alertas: [],
        corte_local: '2026-12-26T12:15:00-03:00',
        fuso: 'America/Fortaleza',
        hoje: { recebido: 420, pedidos: 9, ticket_medio: 46.67 },
        mes: {
          recebido: 3913,
          pedidos: 84,
          ticket_medio: 46.58,
          inicio: '2026-12-01',
          variacao_recebido_pct: 12.4,
          meta: { valor: 10000, percentual: 39.1 },
          dias: [
            { data: '2026-12-24', total: 400, quantidade_pedidos: 8 },
            { data: '2026-12-25', total: 530, quantidade_pedidos: 11 },
          ],
        },
      },
    }),
  );

  await page.route('**/api/online-orders/order-types', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    putCount += 1;
    const body = route.request().postDataJSON() as { tipos_pedido_ativos?: ChannelId[] };
    await new Promise((resolve) => setTimeout(resolve, 260));
    if (Array.isArray(body?.tipos_pedido_ativos)) {
      serverTypes = body.tipos_pedido_ativos;
    }
    return route.fulfill({
      json: {
        paused: false,
        counts: { active: 1 },
        level: 'normal',
        tipos_pedido_ativos: serverTypes,
        effective_channels: buildEffectiveChannels(serverTypes, false),
      },
    });
  });

  await page.route('**/api/online-orders/control', (route) =>
    route.fulfill({
      json: {
        paused: false,
        counts: { active: 1 },
        level: 'normal',
        tipos_pedido_ativos: serverTypes,
        effective_channels: buildEffectiveChannels(serverTypes, false),
      },
    }),
  );

  await page.route('**/api/caixa/conversas/unread-count', (route) =>
    route.fulfill({
      json: {
        total_unread: 6,
        active_waiting_conversations: 2,
        oldest_waiting_at: new Date(Date.now() - 19 * 60000).toISOString(),
      },
    }),
  );

  await page.route('**/caixa/turno-atual/resumo', (route) =>
    route.fulfill({
      json: {
        status: 'aberto',
        operador_nome: 'Chayenne',
        saldo_esperado_dinheiro: 240,
        tempo_aberto_minutos: 185,
        turno_esquecido: false,
        atividades_recentes: [],
      },
    }),
  );

  await page.addInitScript(() => {
    localStorage.setItem('@koma:theme', 'dark');
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  });

  await page.goto('/?view=caixa');
  const workspace = page.locator('.koma-hoje');
  await expect(workspace).toBeVisible();

  // Mês em uma linha com meta real, sem Recebido hoje / gráfico
  const monthLine = workspace.getByRole('region', { name: 'Resumo do mês' });
  await expect(monthLine).toContainText(/Dezembro: R\$\s*3\.913 de R\$\s*10\.000 · 39%/);
  await expect(workspace).not.toContainText('Recebido hoje');

  // 3 cliques rápidos em Entrega sob latência simulada (260ms): estado imediato e sem piscada
  const deliveryRow = workspace.locator('[data-channel="delivery"]');
  const deliveryBtn = deliveryRow.getByRole('button');
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'true');

  await deliveryBtn.click();
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'false');
  await deliveryBtn.click();
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'true');
  await deliveryBtn.click();
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'false');

  // Aguarda reconciliação com servidor e comprova estado final idêntico ao servidor
  await expect.poll(() => serverTypes.includes('delivery')).toBe(false);
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'false');
  await expect(deliveryRow).toContainText('Desligado');
  expect(putCount).toBeGreaterThanOrEqual(1);

  // Desfazer em 1 toque restaura Entrega
  const undoBtn = workspace.locator('.koma-hoje__undo').getByRole('button', { name: 'Desfazer' });
  await expect(undoBtn).toBeVisible();
  await undoBtn.click();
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => serverTypes.includes('delivery')).toBe(true);

  // Alternar Novidades/Sugestões e marcar como lida não empurra "Ver relatórios" para fora da tela
  await page.evaluate(() => {
    document.querySelector<HTMLElement>('.cashier-content')?.scrollTo(0, 0);
  });
  const monthBefore = await monthLine.boundingBox();
  const updates = workspace.getByRole('region', { name: 'Novidades e sugestões' });
  await updates.getByRole('button', { name: /Sugestões/i }).click();
  await expect(updates).toContainText(/Em breve|Concluída|Em análise/);
  await updates.getByRole('button', { name: /Novidades/i }).click();
  const markReadBtn = updates.getByRole('button', { name: 'Lida', exact: true }).first();
  if (await markReadBtn.count()) {
    await markReadBtn.click();
  }
  const monthAfter = await monthLine.boundingBox();
  expect(monthBefore).not.toBeNull();
  expect(monthAfter).not.toBeNull();
  expect(Math.abs((monthAfter?.y ?? 0) - (monthBefore?.y ?? 0))).toBeLessThanOrEqual(8);
  expect((monthAfter?.y ?? 0) + (monthAfter?.height ?? 0)).toBeLessThanOrEqual(768);
});

for (const scenario of ['aberta_pendencias', 'pausada_sem_pendencias'] as const) {
  test(`Início: estados visuais (${scenario})`, async ({ page }, info) => {
    test.skip(!['desktop-1366', 'mobile-390', 'mobile-360'].includes(info.project.name));
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//, (ws) => ws.onMessage(() => {}));

    const isPaused = scenario === 'pausada_sem_pendencias';
    const activeTypes: ChannelId[] = ['delivery', 'retirada', 'consumo_local'];

    await page.route('**/relatorios/hoje', (route) =>
      route.fulfill({
        json: {
          financeiro_disponivel: true,
          ativacao: null,
          alertas: [],
          corte_local: '2026-12-26T12:15:00-03:00',
          fuso: 'America/Fortaleza',
          hoje: { recebido: isPaused ? 0 : 420, pedidos: isPaused ? 0 : 9, ticket_medio: isPaused ? 0 : 46.67 },
          mes: {
            recebido: 3913,
            pedidos: 84,
            ticket_medio: 46.58,
            inicio: '2026-12-01',
            variacao_recebido_pct: null,
            meta: isPaused ? null : { valor: 10000, percentual: 39.1 },
            dias: [{ data: '2026-12-25', total: 530, quantidade_pedidos: 11 }],
          },
        },
      }),
    );

    const pendingOrder = {
      id: 'ord-v5',
      restaurante_id: 99001,
      numero_pedido: 901,
      tipo: 'Delivery',
      identificador: 'Pedido #901',
      fechada: false,
      garcom_id: 'caixa-e2e',
      valor_pago: 0,
      delivery_status: 'pendente',
      delivery_taxa: 5,
      delivery_endereco: 'Rua QA',
      delivery_forma_pagamento: 'pix',
      criado_em: new Date(Date.now() - 14 * 60000).toISOString(),
      lancamentos: [{ id: 'l-v5', origem: 'cardapio', status: 'pendente' }],
      itens: [
        {
          id: 'i-v5',
          produto_id: '101',
          produto: { nome: 'Marmita G' },
          preco_unit: 32,
          pago: false,
          status: 'preparando',
          lancamento_id: 'l-v5',
        },
      ],
    };

    await page.route('**/comandas/delivery/ativos', (route) =>
      route.fulfill({ json: isPaused ? [] : [pendingOrder] }),
    );
    await page.route('**/comandas/delivery/pendentes', (route) =>
      route.fulfill({ json: isPaused ? [] : [pendingOrder] }),
    );

    await page.route('**/api/online-orders/control', (route) =>
      route.fulfill({
        json: {
          paused: isPaused,
          pause_reason: isPaused ? 'Cozinha lotada' : null,
          paused_at: isPaused ? new Date(Date.now() - 8 * 3600000 - 28 * 60000).toISOString() : null,
          paused_by: isPaused ? 'Chayenne' : null,
          pause_until: null,
          counts: { active: isPaused ? 0 : 1 },
          level: isPaused ? 'paused' : 'normal',
          tipos_pedido_ativos: activeTypes,
          effective_channels: buildEffectiveChannels(activeTypes, isPaused),
        },
      }),
    );

    await page.route('**/api/caixa/conversas/unread-count', (route) =>
      route.fulfill({
        json: isPaused
          ? { total_unread: 0, active_waiting_conversations: 0, oldest_waiting_at: null }
          : {
              total_unread: 6,
              active_waiting_conversations: 2,
              oldest_waiting_at: new Date(Date.now() - 19 * 60000).toISOString(),
            },
      }),
    );

    await page.route('**/caixa/turno-atual/resumo', (route) =>
      route.fulfill({
        json: isPaused
          ? {
              status: 'fechado',
              operador_nome: null,
              saldo_esperado_dinheiro: 0,
              tempo_aberto_minutos: 0,
              turno_esquecido: false,
              atividades_recentes: [],
            }
          : {
              status: 'aberto',
              operador_nome: 'Chayenne',
              saldo_esperado_dinheiro: 240,
              tempo_aberto_minutos: 185,
              turno_esquecido: false,
              atividades_recentes: [],
            },
      }),
    );

    await page.addInitScript(() => {
      localStorage.setItem('@koma:theme', 'dark');
      sessionStorage.setItem('koma_active_tab', 'inicio');
      sessionStorage.setItem('koma_active_subtab', 'resumo');
    });

    await page.goto('/?view=caixa');
    const workspace = page.locator('.koma-hoje');
    await expect(workspace).toBeVisible();

    const waiting = workspace.getByRole('region', { name: 'Esperando por você' });
    if (isPaused) {
      await expect(waiting).toContainText('Nada esperando agora');
      await expect(workspace.locator('[data-channel="delivery"]')).toContainText('Pausado com a loja');
    } else {
      await expect(waiting).toContainText(/pedido aguardando aceite/i);
      await expect(waiting).toContainText(/6 mensagens não lidas/i);
    }

    const outDir = process.env.KOMA_INICIO_SCREENSHOTS;
    if (outDir) {
      await mkdir(outDir, { recursive: true });
      await page.waitForTimeout(250);
      await page.screenshot({
        path: `${outDir}/inicio-v5-${scenario}-${info.project.name}.png`,
        animations: 'disabled',
      });
    }
  });
}
