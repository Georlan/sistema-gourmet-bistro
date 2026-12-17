import { expect, test, type Page } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function openFromProduct(page: Page) {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  const categories = [{ id: 'bebidas-qa', nome: 'Bebidas', destino_impressao: 'BAR' }];
  const product = { id: 'suco-qa', nome: 'Suco de acerola', preco: 8, ativo: true, categoria_id: 'bebidas-qa' };
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, operation_profile: 'generic' } }));
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: { produtos: [product], categorias: categories, cardapios: [] } }));
  let attempts = 0;
  await page.route('**/produtos/categorias', route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: categories });
    attempts += 1;
    if (attempts === 1) return route.fulfill({ status: 503, json: { detail: 'Não foi possível criar agora. Tente novamente.' } });
    const category = route.request().postDataJSON();
    categories.push(category);
    return route.fulfill({ status: 201, json: category });
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Editar Suco de acerola', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Editar produto', exact: true });
  await editor.getByLabel('Descrição para o cliente').fill('Suco com gelo');
  const trigger = editor.getByRole('button', { name: 'Criar nova categoria', exact: true });
  await trigger.click();
  const category = page.getByRole('dialog', { name: 'Nova categoria', exact: true });
  await expect(category.getByRole('textbox', { name: 'Nome da categoria' })).toBeFocused();
  return { editor, trigger, category, attempts: () => attempts };
}

test('criar categoria cabe em tela curta e permite corrigir erro sem perder o produto', async ({ page }, info) => {
  if (info.project.name.startsWith('mobile')) await page.setViewportSize({ width: 360, height: 480 });
  const { editor, category, attempts } = await openFromProduct(page);
  const submit = category.getByRole('button', { name: 'Criar categoria', exact: true });
  const bounds = await submit.boundingBox();
  console.log('category-submit-bottom', bounds && Math.round(bounds.y + bounds.height), 'viewport', page.viewportSize()?.height);
  const captures = process.env.KOMA_FIRST_USE_CAPTURE;
  if (captures) await page.screenshot({ path: captures + '-' + info.project.name + '.png', animations: 'disabled' });
  await expect(submit).toBeInViewport({ ratio: 1 });
  const name = category.getByRole('textbox', { name: 'Nome da categoria' });
  await name.fill('Bebidas geladas');
  await category.getByRole('button', { name: /Não imprimir/ }).click();
  await expect(category.getByRole('button', { name: /Não imprimir/ })).toHaveAttribute('aria-pressed', 'true');
  await submit.click();
  await expect(category.getByRole('alert')).toContainText('Tente novamente');
  await expect(name).toHaveValue('Bebidas geladas');
  await submit.click();
  await expect(category).toHaveCount(0);
  await expect(editor.getByLabel('Categoria', { exact: true })).toHaveValue('bebidas_geladas');
  await expect(editor.getByLabel('Descrição para o cliente')).toHaveValue('Suco com gelo');
  expect(attempts()).toBe(2);
});

test('Esc fecha só Nova categoria e devolve o foco ao editor', async ({ page }) => {
  const { editor, category, trigger, attempts } = await openFromProduct(page);
  await category.getByRole('textbox', { name: 'Nome da categoria' }).fill('Rascunho de categoria');
  await page.keyboard.press('Escape');
  await expect(category).toHaveCount(0);
  await expect(editor).toBeVisible();
  await expect(trigger).toBeFocused();
  await expect(editor.getByLabel('Descrição para o cliente')).toHaveValue('Suco com gelo');
  expect(attempts()).toBe(0);
});
