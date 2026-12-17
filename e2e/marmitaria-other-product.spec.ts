import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('Marmitaria cadastra avulso pausado no turno escolhido sem mexer nos tamanhos', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  const categories = [
    { id: 'quentinhas', nome: 'Quentinhas', destino_impressao: 'COZINHA' },
    { id: 'cuscuz', nome: 'Cuscuz', destino_impressao: 'COZINHA' },
  ];
  const menus = [
    { id: 'morning', nome: 'Manhã', identificador: 'manha', ordem_exibicao: 1 },
    { id: 'night', nome: 'Noite', identificador: 'noite', ordem_exibicao: 2 },
  ];
  const products = [{
    id: 'marmita-p', nome: 'Marmita P', categoria_id: 'quentinhas',
    preco: 10, ativo: true, marmitaria_tamanho: 'p', cardapio_id: 'morning',
  }];
  const writePaths: string[] = [];
  const productCreates: Record<string, unknown>[] = [];
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: { ...cashierConfig, operation_profile: 'marmitaria' },
  }));
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    categorias: categories, produtos: products, cardapios: menus,
    cardapio_ativo_id: 'morning', cardapios_ativos_ids: ['morning'],
  } }));
  await page.route('**/produtos/menus', route => route.fulfill({ json: {
    cardapios: menus, cardapio_ativo_id: 'morning', cardapios_ativos_ids: ['morning'],
  } }));
  await page.route('**/produtos/', route => {
    const product = route.request().postDataJSON();
    productCreates.push(product);
    products.push(product);
    return route.fulfill({ status: 201, json: product });
  });
  page.on('request', request => {
    if (!['GET', 'OPTIONS'].includes(request.method())) {
      const url = new URL(request.url());
      if (/produtos|marmitaria/.test(url.pathname)) writePaths.push(url.pathname);
    }
  });

  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: /Cardápio em edição/ }).click();
  await page.getByRole('button', { name: /^Noite/ }).click();
  await page.getByRole('button', { name: 'Novo produto', exact: true }).click();
  const choice = page.getByRole('dialog', { name: 'Novo produto' });
  await expect(choice.getByRole('button', { name: /^Marmita/ })).toBeVisible();
  await expect(choice.getByRole('button', { name: /^Sobremesa/ })).toBeVisible();
  await expect(choice.getByRole('button', { name: /^Bebida/ })).toBeVisible();
  await expect(choice.getByRole('button', { name: /^Outro produto/ })).toBeVisible({ timeout: 2500 });
  await choice.getByRole('button', { name: /^Outro produto/ }).click();
  const form = page.getByRole('dialog', { name: 'Novo produto' });
  const category = form.getByLabel('Categoria', { exact: true });
  await expect(category).toHaveValue('');
  await expect(category.locator('option[value="quentinhas"]')).toHaveCount(0);
  await expect(form.getByText('Pausado', { exact: true }).first()).toBeVisible();
  expect(productCreates).toHaveLength(0);
  await form.getByLabel('Nome do produto').fill('Cuscuz P');
  await form.getByLabel('Preço de venda').fill('850');
  await category.selectOption('cuscuz');
  await form.getByRole('button', { name: 'Criar produto', exact: true }).click();
  await expect(form).toHaveCount(0);
  expect(productCreates).toHaveLength(1);
  expect(productCreates[0]).toMatchObject({
    nome: 'Cuscuz P', preco: 8.5, categoria_id: 'cuscuz', cardapio_id: 'night', ativo: false,
  });
  expect(productCreates[0]).not.toHaveProperty('marmitaria_tamanho');
  expect(writePaths).toEqual(['/produtos/']);
  await expect(page.getByRole('heading', { name: 'Cuscuz P', exact: true })).toBeVisible();
});
