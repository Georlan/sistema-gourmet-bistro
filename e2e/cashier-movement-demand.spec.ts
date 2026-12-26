import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('cash movement history reads only on demand, reconciles on return and stays quiet while hidden', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, ws => ws.onMessage(() => {}));
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  let reads = 0;
  let reason = 'Ajuste de teste inicial';
  await page.route('**/caixa/movimentacoes', async route => {
    reads++;
    await route.fulfill({ json: [{ id: 1, turno_id: 501, usuario_id: 'caixa-e2e', usuario_nome: 'Caixa Teste', tipo: 'sangria', valor: 5, saldo_anterior: 100, saldo_posterior: 95, descricao: reason, criado_em: '2026-12-26T10:00:00Z' }] });
  });
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible();
  const emitCash = () => page.evaluate(() => window.dispatchEvent(new Event('koma_cash_updated')));
  const setHidden = (value: boolean) => page.evaluate(value => {
    Object.defineProperty(document, 'hidden', { configurable: true, value });
    document.dispatchEvent(new Event('visibilitychange'));
  }, value);
  await emitCash();
  await page.waitForTimeout(250);
  expect(reads).toBe(0);
  const sidebar = page.locator('.cashier-sidebar:visible');
  const openArea = async (name: string) => {
    if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal', exact: true }).click();
    await sidebar.getByRole('button', { name, exact: true }).click();
  };
  await openArea('Caixa');
  await expect(page.locator('.cashier-subnav').getByRole('button', { name: 'Movimentações', exact: true })).toBeVisible();
  await page.waitForTimeout(250);
  expect(reads).toBe(0);
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Movimentações', exact: true }).click();
  await expect(page.getByText(/Ajuste de teste inicial/)).toBeVisible();
  expect(reads).toBe(1);
  reason = 'Ajuste durante o turno';
  await emitCash();
  await expect(page.getByText(/Ajuste durante o turno/)).toBeVisible();
  expect(reads).toBe(2);
  await setHidden(true);
  reason = 'Ajuste durante ausência';
  await emitCash();
  await page.waitForTimeout(250);
  expect(reads).toBe(2);
  await setHidden(false);
  await expect(page.getByText(/Ajuste durante ausência/)).toBeVisible();
  expect(reads).toBe(3);
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Turno atual', exact: true }).click();
  reason = 'Ajuste fora do histórico';
  await emitCash();
  await page.waitForTimeout(250);
  expect(reads).toBe(3);
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Movimentações', exact: true }).click();
  await expect(page.getByText(/Ajuste fora do histórico/)).toBeVisible();
  expect(reads).toBe(4);
});
