import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('Hoje e Relatórios concordam no mesmo corte mesmo com dados legados incompatíveis', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
  const cutoff = '2026-12-24T12:00:00-03:00';
  const history = Array.from({length: 23}, (_, i) => ({
    data: '2026-12-' + String(i + 1).padStart(2, '0'),
    total: 100, bruto: 100, estornos: 0, quantidade_pedidos: 5,
  }));
  await mockCashierBackend(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/relatorios/hoje', route => route.fulfill({json: {
    financeiro_disponivel: true, corte_local: cutoff, fuso: 'America/Fortaleza',
    hoje: { recebido: 50, pedidos: 2, ticket_medio: 25 },
    mes: {
      recebido: 2350, pedidos: 117, ticket_medio: 20.09, inicio: '2026-12-01',
      variacao_recebido_pct: null, meta: { valor: 3100, percentual: 75.8 },
      historico: history, dias: [...history, {data: '2026-12-24', total: 50, quantidade_pedidos: 2}],
    },
  }}));
  await page.route('**/relatorios/visao-geral?*', route => route.fulfill({json: {
    faturamento_total: 2350, vendas_brutas: 2350, total_pedidos: 117,
    ticket_medio: 20.09, estornos: 0, clientes_ativos: 50, vendas_por_dia: history,
    corte_local: cutoff, meta_historico: history, meta_quantidade_pedidos: 117,
    meta_realizada: 2350, meta_mensal: 3100,
    meta_projecao: 3035.42, meta_media_diaria_necessaria: 107.14,
  }}));
  await seedCashierSession(page);
  await page.addInitScript(theme => {
    localStorage.setItem('@koma:theme', theme);
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  }, info.project.name === 'mobile-390' ? 'light' : 'dark');
  await page.goto('/?view=caixa');
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', info.project.name === 'mobile-390' ? 'light' : 'dark');
  const month = page.getByRole('region', {name: 'O mês', exact: true});
  const goal = page.getByRole('region', {name: 'Ritmo da meta mensal'});
  await expect(goal).toBeVisible();
  await expect(goal.getByText('Projeção linear').locator('..')).toContainText(/3\.100/);
  await expect(goal.getByText('Necessário por dia', {exact:true}).locator('..')).toContainText(/R\$\s*100/);
  await expect(goal).toContainText('5 contas por dia');
  const reading = await goal.innerText();
  expect(await goal.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await month.getByRole('button', {name: /Ver relatórios/}).click();
  await expect(page.getByText('Meta do mês atual', {exact: true})).toBeVisible();
  await expect(goal).toHaveText(reading, {useInnerText: true});
  expect(await goal.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
  await page.getByText('Ver detalhamento em tabelas').click();
  await expect(page.getByRole('img', {name: /por dia, em reais/})).toHaveCount(3);
});
