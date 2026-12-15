import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('entrega valida bairros duplicados, resume regras e publica alterações sem overflow', async ({ page }) => {
  await mockCashierBackend(page);

  let savedPayload: Record<string, unknown> | null = null;
  const deliveryConfig = {
    ...cashierConfig,
    delivery_ativo: true,
    pedido_minimo: 30,
    pedido_minimo_retirada: false,
    frete_gratis_valor: 120,
    tipo_taxa_entrega: 'bairro',
    taxa_entrega_fixa: 7,
    tabela_taxas_bairros: [
      { bairro: 'Centro', taxa: 5 },
      { bairro: 'Jardins', taxa: 9 },
    ],
  };

  await page.route('**/caixa/configuracoes', async (route) => {
    if (route.request().method() === 'PUT') {
      savedPayload = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({ json: { ...deliveryConfig, ...savedPayload } });
    }
    return route.fulfill({ json: deliveryConfig });
  });

  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=online_entrega');

  await expect(page.getByRole('heading', { name: 'Entrega e taxas' })).toBeVisible();
  const summary = page.getByLabel('Resumo das regras de entrega');
  await expect(summary).toContainText('2 bairros');
  await expect(summary).toContainText('R$ 7,00');

  // Adiciona bairro duplicado e valida bloqueio com feedback claro antes do PUT
  await page.getByRole('button', { name: 'Adicionar bairro' }).click();
  const bairroInputs = page.locator('input[placeholder="Ex.: Centro"]');
  await bairroInputs.nth(2).fill('centro');
  await page.getByRole('button', { name: 'Salvar e publicar' }).click();

  await expect(page.getByText(/Bairro duplicado/i).first()).toBeVisible();
  expect(savedPayload).toBeNull();

  // Corrige para um bairro único e publica
  await bairroInputs.nth(2).fill('Meireles');
  const feeInputs = page.locator('input[placeholder="0,00"]');
  await feeInputs.nth(3).fill('11.5');

  await page.getByRole('button', { name: 'Salvar e publicar' }).click();
  await expect.poll(() => savedPayload).not.toBeNull();
  expect(savedPayload).toMatchObject({
    delivery_ativo: true,
    taxa_entrega_fixa: 7,
    tabela_taxas_bairros: [
      { bairro: 'Centro', taxa: 5 },
      { bairro: 'Jardins', taxa: 9 },
      { bairro: 'Meireles', taxa: 11.5 },
    ],
  });
  await expect(page.getByText('Configurações de entrega salvas e publicadas no cardápio.')).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});
