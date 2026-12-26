import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { buildPanoramaMock } from './fixtures/inicio-panorama';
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

test('Início com gráficos: período, métrica KPI, granularidade, privacidade e toggle sem piscada', async ({
  page,
}, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await mockCashierBackend(page);
  await seedCashierSession(page, { scopedTheme: true });
  await page.routeWebSocket(/\/ws\//, (ws) => ws.onMessage(() => {}));

  let serverTypes: ChannelId[] = ['delivery', 'retirada', 'consumo_local'];

  await page.route('**/relatorios/hoje', (route) =>
    route.fulfill({
      json: {
        financeiro_disponivel: true,
        ativacao: null,
        alertas: [],
        corte_local: '2026-12-26T14:30:00-03:00',
        fuso: 'America/Fortaleza',
        hoje: { recebido: 440, pedidos: 10, ticket_medio: 44 },
        mes: {
          recebido: 3913,
          pedidos: 88,
          ticket_medio: 44.47,
          inicio: '2026-12-01',
          variacao_recebido_pct: 13.4,
          meta: { valor: 10000, percentual: 39.1 },
          dias: [{ data: '2026-12-25', total: 530, quantidade_pedidos: 11 }],
        },
      },
    }),
  );

  await page.route('**/relatorios/inicio-panorama*', (route) => {
    const url = new URL(route.request().url());
    const ini = url.searchParams.get('data_inicio') ?? '2026-12-01';
    const fim = url.searchParams.get('data_fim') ?? '2026-12-26';
    return route.fulfill({ json: buildPanoramaMock(ini, fim) });
  });

  await page.route('**/api/online-orders/order-types', async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const body = route.request().postDataJSON() as { tipos_pedido_ativos?: ChannelId[] };
    await new Promise((r) => setTimeout(r, 220));
    if (Array.isArray(body?.tipos_pedido_ativos)) serverTypes = body.tipos_pedido_ativos;
    return route.fulfill({
      json: {
        paused: false,
        counts: { active: 0 },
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
        counts: { active: 0 },
        level: 'normal',
        tipos_pedido_ativos: serverTypes,
        effective_channels: buildEffectiveChannels(serverTypes, false),
      },
    }),
  );

  await page.route('**/api/caixa/conversas/unread-count', (route) =>
    route.fulfill({ json: { total_unread: 0, active_waiting_conversations: 0, oldest_waiting_at: null } }),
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
    localStorage.setItem('@koma:theme:v2:caixa:99001', 'dark');
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  });

  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
  const workspace = page.locator('.koma-hoje');
  await expect(workspace.getByRole('region', { name: 'Panorama de vendas' })).toBeVisible();

  // Sem pendência -> Esperando por você não renderiza (zero cartão vazio)
  await expect(workspace.getByRole('region', { name: 'Esperando por você' })).toHaveCount(0);

  // Período padrão "Este mês" + comparação única + Hoje parcial
  await expect(workspace.getByRole('button', {name: 'Mês', exact: true})).toHaveAttribute('aria-pressed', 'true');
  await expect(workspace).toContainText('01/11 — 26/11');
  await expect(workspace).toContainText('Hoje parcial até 14:30');
  await expect(workspace).toContainText('39,1% da meta de');

  const details = workspace.locator('.koma-hoje__period-details');
  await expect(details).not.toHaveAttribute('open', '');
  await details.locator('summary').click();

  // Composição: Descontos caindo (-33,3%) fica verde (positive), Estornos sobre base zero mostra "Sem base"
  const discountsRow = workspace.locator('tr', { hasText: 'Descontos' });
  await expect(discountsRow.locator('.koma-hoje__delta--positive')).toContainText('-33,3%');
  const refundsRow = workspace.locator('tr', { hasText: 'Estornos' });
  await expect(refundsRow).toContainText('Sem base');

  // Trocar métrica clicando no KPI Ticket médio
  const ticketKpi = workspace.locator('[data-kpi="ticket_medio"]');
  await ticketKpi.click();
  await expect(ticketKpi).toHaveAttribute('aria-pressed', 'true');
  await expect(workspace).toContainText('Ticket médio por período');

  // Trocar granularidade: Hora mostra "Agregado por hora do período", Mensal desabilitado em 1 mês
  await workspace.getByRole('button', { name: 'Hora', exact: true }).click();
  await expect(workspace).toContainText('Por hora · período inteiro');
  await expect(workspace.getByRole('group', {name: /por período, 24 pontos/})).toBeVisible();
  await expect(workspace.getByRole('button', { name: 'Mensal', exact: true })).toBeDisabled();
  await workspace.getByRole('button', { name: 'Semanal', exact: true }).click();
  await expect(workspace.getByRole('group', {name: /por período, 4 pontos/})).toBeVisible();
  await workspace.getByRole('button', { name: 'Auto', exact: true }).click();

  // Modal de período: Cancelar não aplica nada; aplicar "Hoje" muda para 24 pontos por hora
  await workspace.getByRole('button', { name: 'Selecionar período da Início' }).click();
  const dialog = page.getByRole('dialog', { name: 'Período da Início' });
  await dialog.getByRole('button', { name: 'Ontem', exact: true }).click();
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(workspace.getByRole('button', {name: 'Mês', exact: true})).toHaveAttribute('aria-pressed', 'true');

  await workspace.getByRole('button', { name: 'Selecionar período da Início' }).click();
  await dialog.getByRole('button', { name: 'Hoje', exact: true }).click();
  await dialog.getByRole('button', { name: 'Aplicar período' }).click();
  await expect(workspace).toContainText('25/12/2026');
  await expect(workspace.getByRole('group', {name: /por período, 24 pontos/})).toBeVisible();
  await expect(workspace).not.toContainText('da meta de');

  // Voltar para Este mês
  await workspace.getByRole('button', { name: 'Selecionar período da Início' }).click();
  await dialog.getByRole('button', { name: 'Este mês', exact: true }).click();
  await dialog.getByRole('button', { name: 'Aplicar período' }).click();
  await expect(workspace).toContainText('01/11 — 26/11');

  // Olho de privacidade: pede confirmação antes de ocultar, mascara R$ •••••, revela sem senha
  await workspace.getByRole('button', { name: 'Ocultar valores' }).click();
  const privDialog = page.getByRole('dialog', { name: 'Ocultar valores na tela?' });
  await expect(privDialog).toContainText('nenhuma senha será exigida');
  await privDialog.getByRole('button', { name: 'Ocultar valores' }).click();
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('R$ •••••');

  const outDir = process.env.KOMA_INICIO_SCREENSHOTS;
  if (outDir) {
    await mkdir(outDir, { recursive: true });
    await page.screenshot({ path: `${outDir}/inicio-graficos-privacidade-desktop-1366.png`, animations: 'disabled' });
  }

  await workspace.getByRole('button', { name: 'Mostrar valores' }).click();
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');

  // 3 cliques rápidos em Entrega sem piscada + estado final igual ao servidor + Desfazer
  await workspace.getByText('Gerenciar canais', {exact: true}).click();
  const deliveryBtn = workspace.locator('[data-channel="delivery"] button');
  await deliveryBtn.click();
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'false');
  await deliveryBtn.click();
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'true');
  await deliveryBtn.click();
  await expect(deliveryBtn).toHaveAttribute('aria-pressed', 'false');
  await expect.poll(() => serverTypes.includes('delivery')).toBe(false);
  await workspace.locator('.koma-hoje__undo').getByRole('button', { name: 'Desfazer' }).click();
  await expect.poll(() => serverTypes.includes('delivery')).toBe(true);
});

for (const scenario of ['aberta_pendencias', 'pausada_sem_pendencias'] as const) {
  test(`Início com gráficos: estados visuais (${scenario})`, async ({ page }, info) => {
    test.skip(!['desktop-1366', 'mobile-390', 'mobile-360'].includes(info.project.name));
    await mockCashierBackend(page);
    await seedCashierSession(page, { scopedTheme: true });
    await page.routeWebSocket(/\/ws\//, (ws) => ws.onMessage(() => {}));

    const isPaused = scenario === 'pausada_sem_pendencias';
    const activeTypes: ChannelId[] = ['delivery', 'retirada', 'consumo_local'];

    await page.route('**/relatorios/hoje', (route) =>
      route.fulfill({
        json: {
          financeiro_disponivel: true,
          ativacao: null,
          alertas: [],
          corte_local: '2026-12-26T14:30:00-03:00',
          fuso: 'America/Fortaleza',
          hoje: { recebido: 440, pedidos: 10, ticket_medio: 44 },
          mes: {
            recebido: 3913,
            pedidos: 88,
            ticket_medio: 44.47,
            inicio: '2026-12-01',
            variacao_recebido_pct: 13.4,
            meta: { valor: 10000, percentual: 39.1 },
            dias: [{ data: '2026-12-25', total: 530, quantidade_pedidos: 11 }],
          },
        },
      }),
    );

    await page.route('**/relatorios/inicio-panorama*', (route) => {
      const url = new URL(route.request().url());
      return route.fulfill({
        json: buildPanoramaMock(
          url.searchParams.get('data_inicio') ?? '2026-12-01',
          url.searchParams.get('data_fim') ?? '2026-12-26',
        ),
      });
    });

    const pendingOrder = {
      id: 'ord-g1',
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
      lancamentos: [{ id: 'l-g1', origem: 'cardapio', status: 'pendente' }],
      itens: [
        { id: 'i-g1', produto_id: '101', produto: { nome: 'Marmita G' }, preco_unit: 32, pago: false, status: 'preparando', lancamento_id: 'l-g1' },
      ],
    };

    await page.route('**/comandas/delivery/ativos', (r) => r.fulfill({ json: isPaused ? [] : [pendingOrder] }));
    await page.route('**/comandas/delivery/pendentes', (r) => r.fulfill({ json: isPaused ? [] : [pendingOrder] }));
    await page.route('**/api/online-orders/control', (r) =>
      r.fulfill({
        json: {
          paused: isPaused,
          pause_reason: isPaused ? 'Cozinha lotada' : null,
          paused_at: isPaused ? new Date(Date.now() - 8 * 3600000).toISOString() : null,
          paused_by: isPaused ? 'Chayenne' : null,
          pause_until: null,
          counts: { active: isPaused ? 0 : 1 },
          level: isPaused ? 'paused' : 'normal',
          tipos_pedido_ativos: activeTypes,
          effective_channels: buildEffectiveChannels(activeTypes, isPaused),
        },
      }),
    );
    await page.route('**/api/caixa/conversas/unread-count', (r) =>
      r.fulfill({
        json: isPaused
          ? { total_unread: 0, active_waiting_conversations: 0, oldest_waiting_at: null }
          : { total_unread: 6, active_waiting_conversations: 2, oldest_waiting_at: new Date(Date.now() - 18 * 60000).toISOString() },
      }),
    );
    await page.route('**/caixa/turno-atual/resumo', (r) =>
      r.fulfill({
        json: isPaused
          ? { status: 'fechado', operador_nome: null, saldo_esperado_dinheiro: 0, tempo_aberto_minutos: 0, turno_esquecido: false, atividades_recentes: [] }
          : { status: 'aberto', operador_nome: 'Chayenne', saldo_esperado_dinheiro: 240, tempo_aberto_minutos: 185, turno_esquecido: false, atividades_recentes: [] },
      }),
    );

    await page.addInitScript(() => {
      localStorage.setItem('@koma:theme:v2:caixa:99001', 'dark');
      sessionStorage.setItem('koma_active_tab', 'inicio');
      sessionStorage.setItem('koma_active_subtab', 'resumo');
    });

    await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    const workspace = page.locator('.koma-hoje');
    await expect(workspace.getByRole('region', { name: 'Panorama de vendas' })).toBeVisible();

    await workspace.getByText('Gerenciar canais', {exact: true}).click();
    if (isPaused) {
      await expect(workspace.getByRole('region', { name: 'Esperando por você' })).toHaveCount(0);
      await expect(workspace.locator('[data-channel="delivery"]')).toContainText('Pausado com a loja');
      await expect(workspace.locator('[data-channel="delivery"] button')).toHaveCount(0);
    } else {
      await expect(workspace.getByRole('region', { name: 'Esperando por você' })).toContainText(/pedido aguardando aceite/i);
    }

    const outDir = process.env.KOMA_INICIO_SCREENSHOTS;
    if (outDir) {
      await mkdir(outDir, { recursive: true });
      await page.waitForTimeout(250);
      await page.screenshot({
        path: `${outDir}/inicio-graficos-${scenario}-${info.project.name}.png`,
        animations: 'disabled',
      });
    }
  });
}

// A consulta legada é um resumo parcial e não pode fabricar o novo panorama.
test('Início não apresenta zeros falsos se o panorama financeiro falhar', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page, { scopedTheme: true });
  await page.routeWebSocket(/\/ws\//, (ws) => ws.onMessage(() => {}));
  await page.route('**/relatorios/hoje', (r) => r.fulfill({ json: {
    financeiro_disponivel: true, alertas: [], corte_local: '2026-12-26T14:30:00-03:00', fuso: 'America/Fortaleza',
    hoje: { recebido: 440, pedidos: 10, ticket_medio: 44 },
    mes: { recebido: 3913, pedidos: 88, ticket_medio: 44.47, inicio: '2026-12-01',
      variacao_recebido_pct: 13.4, meta: null, dias: [{ data: '2026-12-25', total: 530, quantidade_pedidos: 11 }] },
  } }));
  let recover = false;
  await page.route('**/relatorios/inicio-panorama*', (r) => {
    if (!recover) return r.fulfill({ status: 503, body: 'QA indisponível' });
    const u = new URL(r.request().url());
    return r.fulfill({ json: buildPanoramaMock(u.searchParams.get('data_inicio')!, u.searchParams.get('data_fim')!) });
  });
  await page.addInitScript(() => { sessionStorage.setItem('koma_active_tab', 'inicio'); sessionStorage.setItem('koma_active_subtab', 'resumo'); });
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
  const workspace = page.locator('.koma-hoje');
  await expect(workspace.getByText('Não foi possível carregar os gráficos deste período.')).toBeVisible({timeout: 6000});
  await expect(workspace.locator('[data-kpi="valor_total"]')).toHaveCount(0);
  const retry = workspace.getByRole('button', { name: 'Tentar novamente' });
  await expect(retry).toBeVisible();
  recover = true;
  await retry.click();
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
  await expect(workspace.getByText('Não foi possível carregar os gráficos deste período.')).toHaveCount(0);
});

test('Início não rotula dados do mês como Hoje enquanto busca o novo período', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page, { scopedTheme: true });
  await page.routeWebSocket(/\/ws\//, (ws) => ws.onMessage(() => {}));
  await page.route('**/relatorios/hoje', (r) => r.fulfill({ json: {
    financeiro_disponivel: true, alertas: [], corte_local: '2026-12-26T14:30:00-03:00', fuso: 'America/Fortaleza',
    hoje: { recebido: 440, pedidos: 10, ticket_medio: 44 },
    mes: { recebido: 3913, pedidos: 88, ticket_medio: 44.47, inicio: '2026-12-01', meta: null, dias: [{ data: '2026-12-25', total: 530, quantidade_pedidos: 11 }] },
  } }));
  let releaseToday!: () => void;
  const holdToday = new Promise<void>(resolve => { releaseToday = resolve; });
  await page.route('**/relatorios/inicio-panorama*', async (r) => {
    const u = new URL(r.request().url());
    const a = u.searchParams.get('data_inicio')!, b = u.searchParams.get('data_fim')!;
    if (a === '2026-12-26' && b === a) await holdToday;
    return r.fulfill({ json: buildPanoramaMock(a, b) });
  });
  await page.addInitScript(() => { sessionStorage.setItem('koma_active_tab', 'inicio'); sessionStorage.setItem('koma_active_subtab', 'resumo'); });
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
  const workspace = page.locator('.koma-hoje');
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
  await workspace.getByRole('button', { name: 'Selecionar período da Início' }).click();
  const dialog = page.getByRole('dialog', { name: 'Período da Início' });
  await dialog.getByRole('button', { name: 'Hoje', exact: true }).click();
  const started = page.waitForRequest(r => r.url().includes('/relatorios/inicio-panorama') && r.url().includes('data_inicio=2026-12-26'));
  await dialog.getByRole('button', { name: 'Aplicar período' }).click();
  await started;
  try {
    // É permitido reservar espaço ou manter a leitura velha claramente rotulada,
    // mas não mostrar o valor do mês como se fosse o de hoje.
    const visibleText = await workspace.innerText();
    const currentPeriod = workspace.getByRole('button', { name: 'Selecionar período da Início' });
    const periodText = await currentPeriod.count() ? await currentPeriod.innerText() : '';
    expect(!(periodText.includes('Hoje') && visibleText.includes('3.913'))).toBe(true);
  } finally {
    releaseToday();
  }
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('440');
});

test('Início reconcilia panorama financeiro após atualização de pagamento no mesmo dia', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page, { scopedTheme: true });
  await page.routeWebSocket(/\/ws\//, (ws) => ws.onMessage(() => {}));
  let received = 3913;
  await page.route('**/relatorios/hoje', (r) => r.fulfill({ json: {
    financeiro_disponivel: true, alertas: [], corte_local: '2026-12-26T14:30:00-03:00', fuso: 'America/Fortaleza',
    hoje: { recebido: 440, pedidos: 10, ticket_medio: 44 },
    mes: { recebido: received, pedidos: 88, ticket_medio: received / 88, inicio: '2026-12-01',
      variacao_recebido_pct: null, meta: null, dias: [{ data: '2026-12-26', total: received, quantidade_pedidos: 88 }] },
  } }));
  await page.route('**/relatorios/inicio-panorama*', (r) => {
    const u = new URL(r.request().url());
    const panorama = buildPanoramaMock(u.searchParams.get('data_inicio')!, u.searchParams.get('data_fim')!);
    panorama.kpis.valor_total.atual = received;
    return r.fulfill({ json: panorama });
  });
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  });
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
  const workspace = page.locator('.koma-hoje');
  await expect(workspace.getByRole('button', {name: 'Selecionar período da Início'})).toContainText('26/12');
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
  // Mesmo corte local: uma nova leitura autoritativa pode descobrir valores novos.
  received = 4000;
  const summary = page.waitForResponse(r => r.url().endsWith('/relatorios/hoje') && r.ok());
  await page.evaluate(() => window.dispatchEvent(new Event('koma_cash_updated')));
  await summary;
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('4.000', { timeout: 5000 });
});

test('Início inicia módulo do panorama junto do resumo, conserva operação disponível e não fabrica KPIs', async ({ page }, info) => {
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await seedCashierSession(page, { scopedTheme: true });
  await page.routeWebSocket(/\/ws\//, (ws) => ws.onMessage(() => {}));

  let releaseSummary!: () => void;
  let releaseModule!: () => void;
  let releasePanorama!: () => void;
  const summaryGate = new Promise<void>(resolve => { releaseSummary = resolve; });
  const moduleGate = new Promise<void>(resolve => { releaseModule = resolve; });
  const panoramaGate = new Promise<void>(resolve => { releasePanorama = resolve; });
  let summaryStarted = false;
  let moduleStarted = false;
  let panoramaStarted = false;

  await page.route('**/relatorios/hoje', async route => {
    summaryStarted = true;
    await summaryGate;
    await route.fulfill({ json: {
      financeiro_disponivel: true, alertas: [{ id: 'estoque_minimo', quantidade: 3 }], corte_local: '2026-12-26T14:30:00-03:00', fuso: 'America/Fortaleza',
      hoje: { recebido: 440, pedidos: 10, ticket_medio: 44 },
      mes: { recebido: 3913, pedidos: 88, ticket_medio: 44.47, inicio: '2026-12-01', meta: null, dias: [] },
    } });
  });
  await page.route(/\/(?:src\/components\/caixa\/hoje\/CashierHojeAnalytics\.tsx|assets\/CashierHojeAnalytics-[^/]+\.js)(?:\?.*)?$/, async route => {
    moduleStarted = true;
    await moduleGate;
    await route.continue();
  });
  await page.route('**/relatorios/inicio-panorama*', async route => {
    panoramaStarted = true;
    await panoramaGate;
    const params = new URL(route.request().url()).searchParams;
    await route.fulfill({ json: buildPanoramaMock(params.get('data_inicio')!, params.get('data_fim')!) });
  });

  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
  });
  try {
    await page.goto('/?view=caixa', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => summaryStarted && moduleStarted && panoramaStarted).toBeTruthy();
    const workspace = page.locator('.koma-hoje');
    // Operação é independente da leitura de relatórios. Os KPIs pertencem ao
    // panorama atual (#2046), não ao resumo legado: jamais devem simular zero.
    await expect(workspace.getByRole('region', { name: 'Estado da operação', exact: true })).toBeVisible();
    await expect(workspace.locator('.koma-hoje__col--main [aria-busy="true"]')).toBeVisible();
    await expect(workspace.locator('[data-kpi="valor_total"]')).toHaveCount(0);
    releaseSummary();
    // A leitura operacional liberada aparece mesmo enquanto o módulo e o panorama estão pendentes.
    await expect(workspace.getByRole('region', { name: 'Esperando por você' })).toContainText('3 ingredientes em estoque crítico');
    await expect(workspace.locator('[data-kpi="valor_total"]')).toHaveCount(0);
    await expect(workspace.getByRole('region', { name: 'Estado da operação', exact: true })).toBeVisible();
    releaseModule();
    await expect.poll(() => panoramaStarted).toBeTruthy();
    await expect(workspace.getByRole('region', { name: 'Carregando painel de vendas' })).toBeVisible();
    await expect(workspace.locator('[data-kpi="valor_total"]')).toHaveCount(0);
    releasePanorama();
    await expect(workspace.getByRole('region', { name: 'Panorama de vendas' })).toBeVisible();
    await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
    await expect(workspace.getByRole('region', { name: 'Carregando painel de vendas' })).toHaveCount(0);
  } finally {
    releaseSummary();
    releaseModule();
    releasePanorama();
  }
});
