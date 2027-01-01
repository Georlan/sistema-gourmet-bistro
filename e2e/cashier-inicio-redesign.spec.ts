import { expect, test, type Page } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { buildPanoramaMock } from './fixtures/inicio-panorama';

const productRows = [
  { produto_id: 'p1', produto_nome: 'Risoto da casa', quantidade_consumida: 86, ficha_tecnica_configurada: true },
  { produto_id: 'p2', produto_nome: 'Filé ao molho de ervas', quantidade_consumida: 54, ficha_tecnica_configurada: false },
  { produto_id: 'p3', produto_nome: 'Brownie com sorvete', quantidade_consumida: 38, ficha_tecnica_configurada: true },
];

async function prepare(page: Page, theme: 'light' | 'dark' = 'dark') {
  await page.clock.setFixedTime(new Date('2026-12-26T17:30:00Z'));
  await mockCashierBackend(page);
  await seedCashierSession(page, { scopedTheme: true });
  await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));
  await page.route('**/relatorios/hoje', (r) => r.fulfill({ json: {
    financeiro_disponivel: true, ativacao: null, alertas: [],
    corte_local: '2026-12-26T14:30:00-03:00', fuso: 'America/Fortaleza',
    hoje: { recebido: 440, pedidos: 10, ticket_medio: 44 },
    mes: { recebido: 3913, pedidos: 88, ticket_medio: 44.47, inicio: '2026-12-01', meta: null,
      dias: [{ data: '2026-12-26', total: 440, quantidade_pedidos: 10 }] },
  } }));
  await page.route('**/relatorios/inicio-panorama*', (r) => {
    const params = new URL(r.request().url()).searchParams;
    const payload = buildPanoramaMock(params.get('data_inicio')!, params.get('data_fim')!);
    payload.periodo.hora_inicio = params.get('hora_inicio')!;
    payload.periodo.hora_fim = params.get('hora_fim')!;
    return r.fulfill({ json: payload });
  });
  await page.route('**/relatorios/produtos*', (r) => r.fulfill({ json: productRows }));
  await page.route('**/comandas/delivery/pendentes', (r) => r.fulfill({ json: [] }));
  await page.route('**/comandas/delivery/ativos', (r) => r.fulfill({ json: [] }));
  await page.addInitScript((selected) => {
    localStorage.setItem('@koma:theme:v2:caixa:99001', selected);
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  }, theme);
}

for (const theme of ['light', 'dark'] as const) {
  test(`Panorama geral ocupa a área útil e mantém ações acessíveis — ${theme}`, async ({ page }, info) => {
    await prepare(page, theme);
    await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
    const workspace = page.locator('.koma-hoje--panorama');
    await expect(page.locator('.cashier-topbar h2')).toHaveText('Início');
    await expect(workspace.getByRole('heading', { name: 'Seu negócio, em perspectiva.' })).toHaveCount(0);
    await expect(workspace.getByRole('region', { name: 'Avisos e novidades' })).toHaveCount(0);
    await expect(workspace.locator('[data-kpi="pedidos"]')).toContainText('88');
    const ranking = workspace.getByRole('region', { name: 'Produtos mais vendidos' });
    await expect(ranking.getByRole('button', { name: /Risoto da casa/ })).toBeVisible();
    await expect(workspace.getByRole('region', { name: 'Próximos passos' })).toContainText('Complete os custos');
    await expect(workspace.getByRole('region', { name: 'Marketing e divulgação' })).toHaveCount(0);
    await expect(workspace.locator('.koma-hoje__period-details')).not.toHaveAttribute('open', '');
    await expect(workspace.locator('.koma-inicio__channels')).not.toHaveAttribute('open', '');
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);

    if (!info.project.name.startsWith('mobile')) {
      const coverage = await workspace.evaluate((el) => {
        const content = el.closest('.cashier-content')!.getBoundingClientRect();
        return el.getBoundingClientRect().width / content.width;
      });
      expect(coverage).toBeGreaterThan(0.92);
    }
    const out = process.env.KOMA_INICIO_SCREENSHOTS;
    if (out) {
      await mkdir(out, { recursive: true });
      await page.evaluate(() => { window.scrollTo(0, 0); document.querySelector('.cashier-content')?.scrollTo(0, 0); });
      await expect(workspace.locator('.koma-hoje__svg-chart').first()).toHaveCSS('opacity', '1');
      await page.screenshot({ path: `${out}/panorama-${theme}-${info.project.name}.png`, animations: 'disabled', fullPage: true });
    }
    if (info.project.name.startsWith('desktop')) {
      const chartWidth = await workspace.locator('.koma-hoje__chart-wrap').first().evaluate((el) => el.getBoundingClientRect().width);
      await page.getByRole('button', { name: 'Recolher menu', exact: true }).click();
      await expect.poll(() => workspace.locator('.koma-hoje__chart-wrap').first().evaluate((el) => el.getBoundingClientRect().width)).toBeGreaterThan(chartWidth);
    }
    await ranking.getByRole('button', { name: /Filé ao molho de ervas/ }).click();
    await expect(workspace.locator('.koma-inicio__opportunity-title')).toContainText('Filé ao molho de ervas');
    await workspace.locator('[data-kpi="pedidos"]').click();
    await expect(workspace.getByRole('region', { name: 'Panorama de vendas' })).toContainText('Pedidos por período');
    const point = workspace.locator('.koma-hoje__chart-point').first();
    await point.focus();
    await point.press('ArrowRight');
    await expect(workspace.locator('.koma-hoje__chart-point').nth(1)).toBeFocused();
  });
}

test('Filtros rápidos e personalizado propagam o mesmo recorte aos produtos', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await prepare(page);
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
  const workspace = page.locator('.koma-hoje--panorama');
  const filters = workspace.getByRole('group', { name: 'Filtros rápidos do panorama' });
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
  await filters.getByRole('button', { name: 'Todo o período', exact: true }).click();
  await expect(workspace.getByRole('button', { name: 'Selecionar período da Início' })).toContainText('08/06');
  await expect(filters.getByRole('button', { name: 'Todo o período', exact: true })).toHaveAttribute('aria-pressed', 'true');
  const productsToday = page.waitForRequest((r) => r.url().includes('/relatorios/produtos?') && r.url().includes('data_inicio=2026-12-26'));
  await filters.getByRole('button', { name: 'Dia', exact: true }).click();
  await productsToday;
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('440');
  await filters.getByRole('button', { name: 'Personalizar', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Período da Início' });
  await dialog.getByLabel('Data início', { exact: true }).fill('2026-12-02');
  await dialog.getByLabel('Data fim', { exact: true }).fill('2026-12-20');
  await dialog.getByLabel('Hora início', { exact: true }).fill('11:00');
  await dialog.getByRole('button', { name: 'Aplicar período' }).click();
  await expect(workspace.getByRole('region', { name: 'Produtos mais vendidos' })).toContainText('disponível para dias completos');
  await filters.getByRole('button', { name: 'Mês', exact: true }).click();
  await expect(workspace.getByRole('region', { name: 'Produtos mais vendidos' }).getByRole('button', { name: /Risoto/ })).toBeVisible();
});

test('Atualização com falha conserva dados identificados e a retentativa reconcilia', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await prepare(page);
  let fail = false;
  await page.route('**/relatorios/produtos*', (r) => fail ? r.fulfill({ status: 503 }) : r.fulfill({ json: productRows }));
  await page.route('**/relatorios/inicio-panorama*', (r) => {
    if (fail) return r.fulfill({ status: 503 });
    const p = new URL(r.request().url()).searchParams;
    return r.fulfill({ json: buildPanoramaMock(p.get('data_inicio')!, p.get('data_fim')!) });
  });
  await page.goto('/?view=caixa');
  const workspace = page.locator('.koma-hoje--panorama');
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
  await expect(workspace.getByRole('region', { name: 'Produtos mais vendidos' })).toContainText('Risoto');
  fail = true;
  await page.clock.setFixedTime(new Date('2026-12-26T17:30:02Z'));
  await page.evaluate(() => { window.dispatchEvent(new Event('koma_cash_updated')); window.dispatchEvent(new Event('koma_reports_updated')); });
  await expect(workspace.locator('.koma-inicio__stale-text')).toContainText('Dados anteriores');
  await expect(workspace.locator('.koma-inicio__stale')).toContainText('Dados anteriores');
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
  await expect(workspace.getByRole('region', { name: 'Produtos mais vendidos' })).toContainText('Risoto');
  await expect(workspace.getByRole('button', { name: 'Planejar promoção' })).toHaveCount(0);
  fail = false;
  await workspace.getByRole('button', { name: 'Tentar atualizar' }).click();
  await workspace.getByRole('region', { name: 'Produtos mais vendidos' }).getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(workspace.locator('.koma-inicio__stale-text')).toHaveCount(0);
  await expect(workspace.locator('.koma-inicio__stale')).toHaveCount(0);
});

test('Sem relatório avançado mantém configuração e não consulta produtos nem panorama', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await prepare(page);
  await page.route('**/caixa/configuracoes', (r) => r.fulfill({ json: { ...cashierConfig, plano: 'pocket', plano_efetivo: 'pocket', entitlements: { ...cashierConfig.entitlements, advanced_reports: false } } }));
  await page.route('**/relatorios/hoje', (r) => r.fulfill({ json: { financeiro_disponivel: false, ativacao: { catalogo: false, horarios: false, pagamento: false }, alertas: [] } }));
  const reads: string[] = [];
  page.on('request', (r) => { if (/\/relatorios\/(produtos|inicio-panorama)/.test(r.url())) reads.push(r.url()); });
  await page.goto('/?view=caixa');
  const workspace = page.locator('.koma-hoje--panorama');
  await expect(workspace.getByRole('button', { name: 'Cadastre seus produtos' })).toBeVisible();
  await expect(workspace.getByRole('region', { name: 'Produtos mais vendidos' })).toHaveCount(0);
  await expect(workspace.locator('[data-kpi]')).toHaveCount(0);
  expect(reads).toEqual([]);
});

test('Relatório completo recebe as datas do panorama', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await prepare(page);
  await page.goto('/?view=caixa');
  const workspace = page.locator('.koma-hoje--panorama');
  await workspace.getByRole('group', { name: 'Filtros rápidos do panorama' }).getByRole('button', { name: 'Todo o período', exact: true }).click();
  await expect(workspace.getByRole('button', { name: 'Selecionar período da Início' })).toContainText('08/06');
  const report = page.waitForRequest((r) => r.url().includes('/relatorios/visao-geral?') && r.url().includes('data_inicio=2026-06-08') && r.url().includes('data_fim=2026-12-26'));
  await workspace.getByRole('button', { name: 'Ver relatórios completos' }).click();
  await report;
});

test('Personalizar preserva rascunho e foco quando a leitura inicial termina', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await prepare(page);
  let release!: () => void;
  const pending = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/relatorios/inicio-panorama*', async (route) => {
    await pending;
    const params = new URL(route.request().url()).searchParams;
    await route.fulfill({ json: buildPanoramaMock(params.get('data_inicio')!, params.get('data_fim')!) });
  });
  await page.goto('/?view=caixa');
  const workspace = page.locator('.koma-hoje--panorama');
  await workspace.getByRole('button', { name: 'Personalizar', exact: true }).click();
  const start = page.getByRole('dialog', { name: 'Período da Início' }).getByLabel('Data início', { exact: true });
  await start.fill('2026-12-02');
  await start.focus();
  release();
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
  await expect(start).toHaveValue('2026-12-02');
  await expect(start).toBeFocused();
});

test('Movimento reduzido mantém seleção e navegação do gráfico por controles de toque', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await prepare(page);
  await page.goto('/?view=caixa');
  const workspace = page.locator('.koma-hoje--panorama');
  await workspace.locator('[data-kpi="pedidos"]').click();
  await expect(workspace.locator('.koma-hoje__svg-chart').first()).toHaveCSS('opacity', '1');
  await workspace.getByRole('button', { name: 'Ponto anterior', exact: true }).click();
  await expect(workspace.locator('.koma-hoje__chart-readout')).toContainText('25/12');
  await workspace.getByRole('button', { name: 'Próximo ponto', exact: true }).click();
  await expect(workspace.locator('.koma-hoje__chart-readout')).toContainText('26/12');
});

if (process.env.KOMA_INICIO_VIDEO === '1') {
  test('Demonstração da interação do panorama', async ({ browser }, info) => {
    test.skip(info.project.name !== 'desktop-1366');
    const context = await browser.newContext({ viewport: { width: 1366, height: 768 }, recordVideo: { dir: process.env.KOMA_INICIO_SCREENSHOTS || 'test-results', size: { width: 1366, height: 768 } } });
    const page = await context.newPage();
    await prepare(page);
    await page.goto('http://127.0.0.1:' + (process.env.KOMA_E2E_PORT || '4173') + '/?view=caixa');
    const workspace = page.locator('.koma-hoje--panorama');
    await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
    await page.waitForTimeout(700);
    for (const key of ['ticket_medio', 'pedidos', 'valor_total']) {
      await workspace.locator(`[data-kpi="${key}"]`).click();
      await page.waitForTimeout(650);
    }
    await workspace.getByRole('group', { name: 'Filtros rápidos do panorama' }).getByRole('button', { name: 'Todo o período', exact: true }).click();
    await page.waitForTimeout(700);
    await workspace.getByRole('group', { name: 'Filtros rápidos do panorama' }).getByRole('button', { name: 'Mês', exact: true }).click();
    await page.waitForTimeout(700);
    await workspace.getByRole('region', { name: 'Produtos mais vendidos' }).getByRole('button', { name: /Filé/ }).click();
    await page.waitForTimeout(600);
    await workspace.getByRole('button', { name: 'Personalizar', exact: true }).click();
    await page.waitForTimeout(700);
    await page.getByRole('dialog', { name: 'Período da Início' }).getByRole('button', { name: 'Cancelar' }).click();
    await page.waitForTimeout(600);
    await context.close();
  });
}

test('Produtos começam em paralelo, falha secundária permite operação e tenta novamente', async ({ page }, info) => {
  test.skip(info.project.name !== 'desktop-1366');
  await prepare(page);
  let release!: () => void;
  const wait = new Promise<void>((resolve) => { release = resolve; });
  await page.route('**/relatorios/inicio-panorama*', async (r) => {
    await wait;
    const p = new URL(r.request().url()).searchParams;
    await r.fulfill({ json: buildPanoramaMock(p.get('data_inicio')!, p.get('data_fim')!) });
  });
  let failed = true;
  await page.route('**/relatorios/produtos*', (r) => failed ? r.fulfill({ status: 503 }) : r.fulfill({ json: productRows }));
  const started = page.waitForRequest((r) => r.url().includes('/relatorios/produtos?'));
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-shell')).toBeVisible({ timeout: 20000 });
  await started;
  const workspace = page.locator('.koma-hoje--panorama');
  await expect(workspace.getByRole('button', { name: 'Ver pedidos', exact: true })).toBeEnabled();
  await expect(workspace.getByRole('region', { name: 'Produtos mais vendidos' })).toContainText('Não foi possível');
  failed = false;
  await workspace.getByRole('region', { name: 'Produtos mais vendidos' }).getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(workspace.getByRole('region', { name: 'Produtos mais vendidos' })).toContainText('Risoto da casa');
  release();
  await expect(workspace.locator('[data-kpi="valor_total"]')).toContainText('3.913');
});

for (const theme of ['light', 'dark'] as const) {
  test(`Atalho rápido do cardápio abre confirmação canônica e preserva o caixa — ${theme}`, async ({ page }, info) => {
    test.skip(!['mobile-390', 'desktop-1366'].includes(info.project.name));
    await prepare(page, theme);
    let paused = false;
    let mutations = 0;
    const control = () => ({
      paused, updated_at: '2026-12-26T17:30:00Z',
      pause_reason: paused ? 'Cozinha lotada' : null, pause_until: null,
      max_active_orders: null, auto_pause: false, auto_accept: true,
      counts: { analise: 0, pendente: 1, producao: 2, pronto: 0, active: 3 },
      capacity_ratio: null, level: paused ? 'paused' : 'normal',
    });
    await page.route('**/api/online-orders/control', r => r.fulfill({ json: control() }));
    await page.route('**/api/cardapio-digital/config*', r => r.fulfill({ json: {
      id: 99001, slug: 'loja-qa', nome: 'Loja QA Sintética',
      status_override: 'Automático', aceitando_pedidos: true,
      horarios_funcionamento: [{ days: 'Todos os dias', hours: '00:00 - 23:59' }], delivery_ativo: true,
    } }));
    await page.route('**/api/restaurant-features/scheduled-orders', r => r.fulfill({ json: { enabled: false } }));
    await page.route('**/api/online-orders/pause', r => {
      mutations += 1;
      const body = r.request().postDataJSON();
      expect(body.expected_paused).toBe(false);
      expect(body.reason).toBe('Cozinha lotada');
      paused = true;
      return r.fulfill({ json: control() });
    });
    await page.route('**/api/online-orders/resume', r => {
      mutations += 1;
      expect(r.request().postDataJSON().expected_paused).toBe(true);
      paused = false;
      return r.fulfill({ json: control() });
    });
    await page.goto('/?view=caixa');
    const ops = page.getByRole('region', { name: 'Estado da operação' });
    const quick = ops.getByRole('button', { name: 'Pausar cardápio', exact: true });
    await expect(quick).toBeVisible();
    expect((await quick.boundingBox())?.height).toBeGreaterThanOrEqual(44);
    const out = process.env.KOMA_INICIO_SCREENSHOTS;
    if (out) {
      await mkdir(out, { recursive: true });
      await ops.scrollIntoViewIfNeeded();
      await page.screenshot({path:`${out}/atalho-${theme}-${info.project.name}.png`,animations:'disabled'});
    }
    await quick.click();
    const dialog = page.getByRole('dialog', { name: 'Pausar cardápio online', exact: true });
    await expect(dialog).toBeVisible();
    expect(mutations).toBe(0);
    await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    expect(mutations).toBe(0);
    await page.locator('#online-menu-pause-toggle').click();
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Pausar cardápio online', exact: true }).click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByTestId('online-availability-badge')).toHaveText('Pausada');
    expect(mutations).toBe(1);
    await page.goBack();
    const resume = page.getByRole('button', { name: 'Reabrir loja', exact: true });
    await expect(resume).toBeVisible();
    await expect(quick).toHaveCount(0);
    await resume.click();
    const resumeDialog = page.getByRole('dialog', {name:'Reabrir cardápio online', exact:true});
    await expect(resumeDialog).toBeVisible();
    expect(mutations).toBe(1);
    await resumeDialog.getByRole('button',{name:'Reabrir cardápio online',exact:true}).click();
    await expect(resumeDialog).toHaveCount(0);
    await expect(page.getByTestId('online-availability-badge')).toHaveText('Aberta');
    expect(mutations).toBe(2);
  });
}
