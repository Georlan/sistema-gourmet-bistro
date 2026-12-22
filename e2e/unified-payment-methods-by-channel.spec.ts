import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('Recebimento centralizes payment methods by channel and syncs read-only summary in Atendimento', async ({ page }) => {
  await mockCashierBackend(page);

  let persistedMethods: string[] = ['Pix', 'Dinheiro', 'cartao_debito', 'DÉBITO'];
  let putCalls = 0;

  // Override /api/cardapio-digital/config with stateful persistence for this test
  await page.route('**/api/cardapio-digital/config*', async (route) => {
    const method = route.request().method();
    if (method === 'PUT') {
      putCalls += 1;
      const payload = route.request().postDataJSON() as { formas_pagamento_aceitas?: string[] };
      if (Array.isArray(payload?.formas_pagamento_aceitas)) {
        persistedMethods = payload.formas_pagamento_aceitas;
      }
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 99001,
          nome: 'Restaurante E2E',
          slug: 'restaurante-e2e',
          formas_pagamento_aceitas: persistedMethods,
          pagamento_online_ativo: true,
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 99001,
        nome: 'Restaurante E2E',
        slug: 'restaurante-e2e',
        formas_pagamento_aceitas: persistedMethods,
        pagamento_online_ativo: true,
      }),
    });
  });

  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=online_pagamentos');

  // 1. Subtab is renamed to Recebimento (horizontal subnav + desktop sidebar when visible)
  const subnav = page.getByRole('navigation', { name: 'Telas desta área' });
  await expect(subnav.getByRole('button', { name: 'Recebimento', exact: true })).toHaveAttribute('aria-current', 'page');

  // 2. Redundant header banner and duplicate "Ver cardápio" button are removed from Recebimento
  await expect(page.getByRole('heading', { name: 'Recebimento', exact: true })).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Ver cardápio' })).toHaveCount(0);

  // 3. Explicit channel scope: Cardápio online + Balcão e mesa + Recebimento online
  await expect(page.getByRole('heading', { level: 3, name: 'Cardápio online', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: 'Balcão e mesa', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { level: 3, name: 'Recebimento online', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Gerenciar integração' })).toBeVisible();

  // 4. Edit payment methods in single source of truth and save
  const debitoCheckbox = page.getByLabel(/Débito/);
  await expect(debitoCheckbox).toBeChecked();
  await debitoCheckbox.uncheck();
  const creditoCheckbox = page.getByLabel(/Crédito/);
  await expect(creditoCheckbox).not.toBeChecked();
  await creditoCheckbox.check();
  await page.getByRole('button', { name: 'Salvar e publicar' }).click();
  await expect(page.getByText('Formas de pagamento publicadas.')).toBeVisible();
  expect(putCalls).toBe(1);
  expect(persistedMethods).toEqual(['Pix', 'Dinheiro', 'Cartão de crédito']);

  // 5. Navigate to Configurações -> Atendimento and verify read-only summary reflects immediately
  await page.goto('/?view=caixa&go=config_atendimento');
  const summarySection = page.getByRole('region', { name: 'Formas de pagamento por canal' });
  await expect(summarySection).toBeVisible();
  await expect(summarySection.locator('input[type="checkbox"]')).toHaveCount(0);
  await expect(summarySection.getByLabel('Formas de pagamento no cardápio online')).toContainText('Crédito');
  await expect(summarySection.getByLabel('Formas de pagamento no balcão e mesa')).toContainText('Dinheiro');

  // 6. Direct link navigates back to Cardápio online -> Recebimento
  await summarySection.getByRole('button', { name: 'Gerenciar em Recebimento' }).click();
  await expect(subnav.getByRole('button', { name: 'Recebimento', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { level: 3, name: 'Cardápio online', exact: true })).toBeVisible();
});

test('Atendimento summary hides Pix from active online checkout when pagamento_online_ativo is false', async ({ page }) => {
  await mockCashierBackend(page);

  await page.route('**/api/cardapio-digital/config*', async (route) => {
    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        id: 99001,
        nome: 'Restaurante E2E',
        slug: 'restaurante-e2e',
        formas_pagamento_aceitas: ['Pix'],
        pagamento_online_ativo: false,
      }),
    });
  });

  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_atendimento');

  const summarySection = page.getByRole('region', { name: 'Formas de pagamento por canal' });
  await expect(summarySection).toBeVisible();
  await expect(summarySection.getByLabel('Formas de pagamento no cardápio online')).toHaveCount(0);
  await expect(summarySection.getByText('Nenhuma forma ativa no checkout online')).toBeVisible();
  await expect(summarySection.getByText(/Pix está marcado, mas exige ativar o recebimento online em Integrações/)).toBeVisible();
});
