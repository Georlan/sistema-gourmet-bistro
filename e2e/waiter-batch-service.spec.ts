import { expect, test } from '@playwright/test';
import { mockCashierBackend } from './fixtures/cashier';

test('servir um lançamento em lote envia apenas seus itens prontos e preserva a tentativa após falha', async ({ page }) => {
  await mockCashierBackend(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.addInitScript(() => {
    const user = { id: 'garcom-e2e', nome: 'Ana', role: 'garcom', restaurante_id: 99001 };
    sessionStorage.setItem('koma_active_operational_portal', 'garcom');
    sessionStorage.setItem('koma_waiter_token', 'batch-fixture');
    sessionStorage.setItem('koma_waiter_id', user.id);
    sessionStorage.setItem('koma_waiter_name', user.nome);
    sessionStorage.setItem('koma_user_role', 'garcom');
    sessionStorage.setItem('koma_operator_session_garcom', JSON.stringify({
      token: 'batch-fixture', expiresAt: Date.now() + 86_400_000, user,
    }));
  });

  const writes: unknown[] = [];
  let confirmed = false;
  const check = () => ({
    id: 'check', restaurante_id: 99001, mesa_id: 1, garcom_id: 'garcom-e2e',
    tipo: 'Consumo no Local', fechada: false, valor_pago: 0, criado_em: new Date().toISOString(),
    lancamentos: [{ id: 'launch', display_number: '27-A' }, { id: 'another', display_number: '27-B' }],
    itens: ['coffee', 'cake', 'juice', 'tea'].map((id, index) => ({
      id, lancamento_id: index === 3 ? 'another' : 'launch', produto_id: id, preco_unit: 12,
      status: index === 2 ? 'preparando' : confirmed && index < 2 ? 'entregue' : 'pronto',
      produto: { id, nome: id === 'juice' ? 'Suco' : id },
    })),
  });
  await page.route('**/comandas/detalhes/todos?**', route => route.fulfill({ json: [check()] }));
  await page.route('**/comandas/lancamentos/launch/servir', route => {
    const payload = route.request().postDataJSON();
    writes.push(payload);
    confirmed = writes.length > 1;
    return route.fulfill({
      status: confirmed ? 200 : 409,
      json: confirmed ? { served_ids: payload.item_ids } : { detail: 'Confira os itens prontos.' },
    });
  });
  await page.goto('/?view=garcom');
  await page.locator('#mesa-card-1').click();
  const button = page.getByRole('button', { name: 'Servir 2 itens prontos' });
  await button.click();
  await expect(page.getByTestId('operational-toast-error')).toContainText('Confira os itens prontos.');
  await expect(button).toBeEnabled();
  await button.click();
  await expect(page.getByText('Servido', { exact: true })).toHaveCount(2);
  await expect(page.locator('#placed-item-juice')).toContainText(/na cozinha/i);
  await expect(page.locator('#deliver-item-btn-tea')).toBeVisible();
  expect(writes).toEqual(Array(2).fill({ comanda_id: 'check', mesa_id: 1, item_ids: ['coffee', 'cake'] }));
});
