import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const summaryFixture = {
  hoje: { recebido: 130, pedidos: 1, ticket_medio: 130 },
  ontem: { recebido: 80, pedidos: 1, ticket_medio: 80 },
  variacao_recebido_pct: 62.5,
  corte_local: '2026-08-17T12:00:00-03:00',
  fuso: 'America/Fortaleza',
  financeiro_disponivel: true,
  ativacao: null,
  alertas: [{ id: 'estoque_minimo', quantidade: 2 }],
  mes: {
    recebido: 430,
    pedidos: 4,
    ticket_medio: 107.5,
    inicio: '2026-08-01',
    variacao_recebido_pct: 20,
    meta: { valor: 500, percentual: 86 },
    origens: [{ id: 'cardapio', valor: 330, percentual: 76.7 }],
    pagamentos: [{ id: 'pix', valor: 330, percentual: 76.7 }],
    dias: [
      { data: '2026-08-15', total: 100, quantidade_pedidos: 1 },
      { data: '2026-08-16', total: 200, quantidade_pedidos: 2 },
      { data: '2026-08-17', total: 130, quantidade_pedidos: 1 },
    ],
  },
};

function buildPanoramaFixture(url: string) {
  const params = new URL(url).searchParams;
  const inicio = params.get('data_inicio') || '2026-08-01';
  const fim = params.get('data_fim') || '2026-08-17';
  const horaInicio = params.get('hora_inicio') || '00:00';
  const horaFim = params.get('hora_fim') || '23:59';
  return {
    periodo: {
      inicio,
      fim,
      hora_inicio: horaInicio,
      hora_fim: horaFim,
      inclui_hoje: true,
      parcial_ate: '12:00',
      corte_local: '2026-08-17T12:00:00-03:00',
      fuso: 'America/Fortaleza',
    },
    comparacao: {
      inicio: '2026-07-01',
      fim: '2026-07-17',
      rotulo: '01/07 — 17/07',
      tem_base: true,
    },
    kpis: {
      valor_total: { atual: 430, anterior: 358.33, variacao_pct: 20, pedidos_atual: 4, pedidos_anterior: 3 },
      ticket_medio: { atual: 107.5, anterior: 119.44, variacao_pct: -10, pedidos_atual: 4, pedidos_anterior: 3 },
    },
    series: {
      diario: [
        { data: '2026-08-15', bruto: 100, estornos: 0, liquido: 100, pedidos: 1, parcial: false },
        { data: '2026-08-16', bruto: 200, estornos: 0, liquido: 200, pedidos: 2, parcial: false },
        { data: '2026-08-17', bruto: 130, estornos: 0, liquido: 130, pedidos: 1, parcial: true },
      ],
      diario_anterior: [
        { data: '2026-07-15', liquido: 100, pedidos: 1 },
        { data: '2026-07-16', liquido: 150, pedidos: 1 },
        { data: '2026-07-17', liquido: 108.33, pedidos: 1 },
      ],
      horario: Array.from({ length: 24 }, (_, h) => ({
        hora: `${String(h).padStart(2, '0')}h`,
        bruto: h === 12 ? 130 : 0,
        estornos: 0,
        liquido: h === 12 ? 130 : 0,
        pedidos: h === 12 ? 1 : 0,
      })),
    },
    meta: { valor: 500, realizada: 430, percentual: 86 },
    composicao: [
      { id: 'vendas_brutas', label: 'Vendas brutas', kind: 'income', atual: 430, anterior: 358.33, variacao_pct: 20 },
      { id: 'receita_liquida', label: 'Receita líquida', kind: 'income', atual: 430, anterior: 358.33, variacao_pct: 20 },
    ],
    origens: [
      { id: 'delivery', label: 'Delivery', atual: 330, anterior: 280, pedidos: 3, variacao_pct: 17.9, sparkline: [100, 120, 110] },
      { id: 'balcao', label: 'Balcão / PDV', atual: 100, anterior: 78.33, pedidos: 1, variacao_pct: 27.7, sparkline: [30, 40, 30] },
    ],
  };
}

test('Início abre o estado real sem subabas e navega para Caixa e Pedidos', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', (route) => route.fulfill({ json: summaryFixture }));
  await page.route('**/relatorios/inicio-panorama*', (route) =>
    route.fulfill({ json: buildPanoramaFixture(route.request().url()) }),
  );
  await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'mapa');
  });

  await page.goto('/?view=caixa');

  const estado = page.getByRole('region', { name: 'Estado da operação', exact: true });
  await expect(estado).toBeVisible();
  await expect(estado.getByText('Caixa', { exact: true })).toBeVisible();
  await expect(estado.getByText('Aberto', { exact: true })).toBeVisible();
  await expect(page.getByText('2 ingredientes com estoque baixo')).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Telas desta área' })).toHaveCount(0);
  await expect(page.getByText('Mapa de construção')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();

  // Navega para Pedidos pelo atalho de turno
  const shortcuts = page.getByRole('region', { name: 'Atalhos de turno', exact: true });
  await shortcuts.getByRole('button', { name: 'Pedidos', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Pedidos', exact: true, level: 2 })).toBeVisible();

  // Volta para Início e navega para Caixa clicando na linha Caixa
  await page.goto('/?view=caixa');
  const estadoAgain = page.getByRole('region', { name: 'Estado da operação', exact: true });
  await estadoAgain.getByRole('button', { name: /Caixa/ }).click();
  await expect(page.getByRole('heading', { name: /Turno|Caixa/i }).first()).toBeVisible();
});

test('plano sem relatórios avançados não exibe cifras financeiras no Início', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  let panoramaRequests = 0;
  await page.route('**/caixa/configuracoes', (route) =>
    route.fulfill({
      json: {
        ...cashierConfig,
        plano: 'essencial',
        plano_efetivo: 'essencial',
        entitlements: {
          ...cashierConfig.entitlements,
          advanced_reports: false,
        },
      },
    }),
  );
  await page.route('**/relatorios/hoje', (route) =>
    route.fulfill({
      json: {
        financeiro_disponivel: false,
        ativacao: { catalogo: false, horarios: false, pagamento: false },
        alertas: [],
      },
    }),
  );
  await page.route('**/relatorios/inicio-panorama*', (route) => {
    panoramaRequests += 1;
    return route.fulfill({ json: buildPanoramaFixture(route.request().url()) });
  });
  await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  });

  await page.goto('/?view=caixa');

  await expect(page.getByRole('region', { name: 'Estado da operação', exact: true })).toBeVisible();
  await expect(page.getByText('Valor total')).toHaveCount(0);
  await expect(page.getByText('Ticket médio')).toHaveCount(0);
  await expect(page.getByText(/R\$\s*430/)).toHaveCount(0);
  expect(panoramaRequests).toBe(0);
});

test('erro no panorama do Início não fabrica zero e permite nova tentativa', async ({ page }, info) => {
  test.skip(!['mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', (route) => route.fulfill({ json: summaryFixture }));
  let shouldFail = true;
  await page.route('**/relatorios/inicio-panorama*', (route) =>
    shouldFail
      ? route.fulfill({ status: 503, json: { detail: 'indisponível' } })
      : route.fulfill({ json: buildPanoramaFixture(route.request().url()) }),
  );
  await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  });

  const failed = page.waitForResponse((r) => r.url().includes('/relatorios/inicio-panorama') && r.status() === 503);
  await page.goto('/?view=caixa');
  await failed;
  await page.waitForLoadState('networkidle');

  const retryButton = page.locator('.koma-hoje__col--main').getByRole('button', { name: 'Tentar novamente' });
  await expect(page.getByText('Não foi possível carregar os gráficos deste período.')).toBeVisible();
  await expect(retryButton).toBeVisible();
  await expect(page.locator('.koma-hoje__col--main').getByText(/R\$\s*0,00/)).toHaveCount(0);

  shouldFail = false;
  await retryButton.click();
  await expect(page.locator('.koma-hoje__col--main .koma-hoje__kpi-value').first()).toContainText('430,00');
});

test('falha na leitura do turno oferece retentativa no estado da operação', async ({ page }, info) => {
  test.skip(!['mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', (route) => route.fulfill({ json: summaryFixture }));
  await page.route('**/relatorios/inicio-panorama*', (route) =>
    route.fulfill({ json: buildPanoramaFixture(route.request().url()) }),
  );
  let shiftFails = true;
  await page.route('**/caixa/turno/atual', (route) =>
    shiftFails
      ? route.fulfill({ status: 503, json: { detail: 'indisponível' } })
      : route.fulfill({
          json: {
            id: 501,
            status: 'aberto',
            operador_nome: 'Operador QA',
            aberto_em: '2026-08-17T08:00:00-03:00',
            valor_inicial: 100,
          },
        }),
  );
  await page.route('**/caixa/turno-atual/resumo', (route) =>
    shiftFails
      ? route.fulfill({ status: 503, json: { detail: 'indisponível' } })
      : route.fulfill({
          json: {
            turno: {
              id: 501,
              status: 'aberto',
              operador_nome: 'Operador QA',
              aberto_em: '2026-08-17T08:00:00-03:00',
              valor_inicial: 100,
            },
            resumo: {
              valor_inicial: 100,
              total_vendas_dinheiro: 0,
              total_suprimentos: 0,
              total_sangrias: 0,
              saldo_esperado_dinheiro: 100,
            },
          },
        }),
  );
  await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  });

  await page.goto('/?view=caixa');

  const estado = page.getByRole('region', { name: 'Estado da operação', exact: true });
  await expect(estado.getByRole('button', { name: 'Caixa A confirmar' })).toBeVisible();

  shiftFails = false;
  await page.locator('.koma-hoje__col--ops').getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(estado.getByText('Aberto', { exact: true })).toBeVisible();
});
