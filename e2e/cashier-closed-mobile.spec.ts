import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('aviso de turno fechado cobre os controles dos pedidos e abre o formulário', async ({ page }) => {
  await mockCashierBackend(page);
  await page.route('**/caixa/turno/atual', route => route.fulfill({ status: 200, json: null }));
  await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({ status: 200, json: null }));
  await seedCashierSession(page);
  await page.addInitScript(() => localStorage.setItem('@koma:theme', 'light'));
  await page.goto('/?view=caixa');
  const notice = page.getByTestId('cashier-shift-blocker');
  await expect(notice).toBeVisible();
  await expect(notice.getByRole('heading', { name: 'Turno de caixa fechado' })).toBeVisible();
  const stages = page.locator('.orders-mobile-stages:visible, .orders-desktop-filters:visible');
  await expect(stages).toBeVisible();
  const onTop = await stages.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
    return Boolean(top?.closest('[data-testid="cashier-shift-blocker"]'));
  });
  expect(onTop).toBe(true);
  await expect(notice.getByRole('button', { name: 'Abrir caixa' })).toBeVisible();
  await notice.getByRole('button', { name: 'Abrir caixa' }).click();
  const openShift = page.getByRole('dialog', { name: 'Abrir caixa' });
  await expect(openShift).toBeVisible();
  await openShift.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(openShift).toHaveCount(0);
});

test('mensalidade vencida continua acessível com o turno fechado', async ({ page }) => {
  await mockCashierBackend(page);
  await page.route('**/caixa/turno/atual', route => route.fulfill({ json: null }));
  await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({ json: null }));
  await page.route('**/payments/direct-pix/billing-status', route => route.fulfill({
    json: {
      status: 'overdue',
      open_total: '79.90',
      new_sales_allowed: true,
      can_manage_billing: true,
      contract_acceptance_pending: true,
      payment_state: 'none',
    },
  }));
  await seedCashierSession(page);
  await page.goto('/?view=caixa');
  const blocker = page.getByTestId('cashier-shift-blocker');
  await expect(blocker.getByRole('heading', { name: 'Turno de caixa fechado' })).toBeVisible();

  const trigger = page.getByTestId('koma-billing-trigger');
  await trigger.click({ timeout: 3000 });
  const details = page.getByTestId('koma-billing-details');
  await expect(details.getByText('Sua fatura KÔMA venceu')).toBeVisible();
  const action = details.getByRole('button', { name: 'Revisar e aceitar contrato' });
  await expect.poll(() => action.evaluate(button => {
    const { x, y, width, height } = button.getBoundingClientRect();
    return button.contains(document.elementFromPoint(x + width / 2, y + height / 2));
  })).toBe(true);
  await trigger.press('Escape');
  await expect(trigger).toBeFocused();
  await expect(trigger).toHaveAttribute('aria-expanded', 'false');
  await trigger.click();
  await action.click();
  await expect(page.getByRole('heading', { name: 'Conta & assinatura' })).toBeVisible();
  await expect(blocker).toHaveCount(0);
});
