import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const fixture = { hoje: { recebido: 130, pedidos: 1, ticket_medio: 130 }, ontem: { recebido: 80, pedidos: 1, ticket_medio: 80 }, variacao_recebido_pct: 62.5, corte_local: '2026-08-17T12:00:00-03:00', fuso: 'America/Fortaleza',
mes: { recebido: 430, pedidos: 4, ticket_medio: 107.5, inicio: '2026-08-01', variacao_recebido_pct: 20, meta: { valor: 500, percentual: 86 }, dias: [
  { data: '2026-08-15', total: 100, quantidade_pedidos: 1 },
  { data: '2026-08-16', total: 200, quantidade_pedidos: 2 },
  { data: '2026-08-17', total: 130, quantidade_pedidos: 1 },
] }, mes_anterior: { recebido: 358.33, pedidos: 3, ticket_medio: 119.44, fim: '2026-07-17' } };

test('Hoje abre o estado real e navega para Caixa ou Pedidos sem subabas', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', route => route.fulfill({ json: fixture }));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'mapa');
  });
  await page.goto('/?view=caixa');
  const agora = page.getByRole('region', { name: 'Agora' });
  await expect(agora.getByText('Caixa aberto', { exact: true })).toBeVisible();
  await expect(agora.getByText('Nenhum pedido aguardando aceite', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Hoje', exact: true }).getByText('Recebido hoje')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Hoje', exact: true }).getByText(/62,5%/)).toBeVisible();
  const month = page.getByRole('region', { name: 'O mês', exact: true });
  await expect(month.getByRole('button', { name: /Contas com recebimento/ })).toBeVisible();
  await month.getByRole('button', { name: /Contas com recebimento/ }).click();
  await expect(month.getByRole('heading', { name: 'Contas com recebimento por dia' })).toBeVisible();
  await month.getByRole('button', { name: '17/08: 1', exact: true }).click();
  await expect(month.getByText('17/08 ·', { exact: false })).toBeVisible();
  await month.getByRole('button', { name: /Recebido no mês/ }).click();
  await page.evaluate(() => document.querySelector('main .cashier-content')?.scrollTo(0, 0));
  await expect(page.getByRole('navigation', { name: 'Telas desta área' })).toHaveCount(0);
  await expect(page.getByText('Mapa de construção')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  if (process.env.KOMA_HOJE_SCREENSHOTS) {
    await mkdir(process.env.KOMA_HOJE_SCREENSHOTS, { recursive: true });
    await agora.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.KOMA_HOJE_SCREENSHOTS}/hoje-agora-${info.project.name}.png` });
  }
  await agora.getByRole('button', { name: 'Ver pedidos' }).click();
  await expect(page.getByRole('heading', { name: 'Vendas', exact: true })).toBeVisible();
});

test('Hoje não exibe zero antes de confirmar a fila e oferece retentativa', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', route => route.fulfill({ json: fixture }));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  let shouldFail = true;
  await page.route('**/comandas/delivery/ativos', async route => {
    if (shouldFail) {
      await new Promise(resolve => setTimeout(resolve, 700));
      await route.fulfill({ status: 503, json: { detail: 'indisponível' } });
      return;
    }
    await route.fulfill({ json: [] });
  });
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  });
  await page.goto('/?view=caixa');
  const agora = page.getByRole('region', { name: 'Agora' });
  await expect(agora.getByRole('alert')).toBeVisible();
  await expect(agora.getByText('Nenhum pedido aguardando aceite')).toHaveCount(0);
  shouldFail = false;
  await agora.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(agora.getByText('Nenhum pedido aguardando aceite')).toBeVisible();
});
