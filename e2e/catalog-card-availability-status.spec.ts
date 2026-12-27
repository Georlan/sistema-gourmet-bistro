import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { openCatalogMenuPicker, selectCatalogMenu } from './fixtures/catalogMenuPicker';

test('ativar produto do turno em edição não muda o cardápio no ar', async ({ page, context }, info) => {
  const storeId = 99001;
  const cafe = { id: 101, nome: 'Café coado', categoria_id: 10, cardapio_id: 'manha', preco: 8, ativo: true };
  const sopa = { id: 102, nome: 'Sopa da noite', categoria_id: 10, cardapio_id: 'noite', preco: 18, ativo: false };
  const categorias = [{ id: 10, nome: 'Especiais' }];
  const writes: { path: string; method: string; payload: unknown }[] = [];
  let fail = true;
  let publicResponses = 0;
  const apiOrigin = 'http://127.0.0.1:8000';

  await mockCashierBackend(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  await seedCashierSession(page, { preserveNavigationOnReload: true });
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: { ...cashierConfig, restaurante_id: storeId, operation_profile: 'generic' },
  }));
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    slug: 'disponibilidade-qa',
    cardapio_ativo_id: 'manha', cardapios_ativos_ids: ['manha'], cardapio_ativo_nome: 'Manhã',
    cardapios: [{ id: 'manha', nome: 'Manhã' }, { id: 'noite', nome: 'Noite' }],
    categorias,
    produtos: [cafe, sopa],
  } }));
  await page.route('**/produtos/**', async route => {
    const request = route.request();
    if (request.method() === 'GET') return route.fallback();
    const path = new URL(request.url()).pathname;
    const payload = request.postDataJSON();
    writes.push({ path, method: request.method(), payload });
    if (path !== '/produtos/102' || request.method() !== 'PUT') {
      return route.fulfill({ status: 409, json: { detail: 'Este cenário não publica turnos.' } });
    }
    if (fail) {
      fail = false;
      return route.fulfill({ status: 409, json: { detail: 'Não foi possível atualizar a disponibilidade.' } });
    }
    if (payload?.ativo === true) sopa.ativo = true;
    return route.fulfill({ json: sopa });
  });
  const publicPage = await context.newPage();
  await publicPage.route(`${apiOrigin}/**`, route => {
    const path = new URL(route.request().url()).pathname;
    if (route.request().method() !== 'GET') return route.fulfill({ status: 405, json: {} });
    if (path !== '/api/cardapio-digital/public') return route.fulfill({ json: {} });
    publicResponses++;
    return route.fulfill({ json: {
      restaurante: {
        id: storeId, nome: 'Bistrô QA', slug: 'disponibilidade-qa', status_override: 'Forçado Aberto',
        aceitando_pedidos: true, origem_disponibilidade: 'cash_open',
      },
      categorias,
      produtos: [cafe, sopa].filter(product => product.ativo && product.cardapio_id === 'manha'),
    } });
  });

  await page.goto('/?view=caixa');
  await selectCatalogMenu(page, /^Noite.*Não publicado/);
  const publicUrl = `/cardapio?restaurante_id=${storeId}&vitrine=editorial`;
  await publicPage.goto(publicUrl);
  await expect(publicPage.locator('#product-card-101').getByRole('heading', { name: 'Café coado', exact: true })).toBeVisible();
  expect(publicResponses).toBeGreaterThan(0);

  const list = page.getByRole('region', { name: 'Lista de produtos' });
  const control = list.getByRole('switch');
  const previousName = await control.getAttribute('aria-label');
  await expect(control).toHaveAttribute('aria-checked', 'false');
  await control.focus();
  await page.keyboard.press('Space');
  await expect(page.getByText('Não foi possível atualizar a disponibilidade.', { exact: true })).toBeVisible();
  await expect(control).toHaveAttribute('aria-checked', 'false');
  await expect(control).toBeFocused();

  await page.keyboard.press('Space');
  await expect(control).toHaveAttribute('aria-checked', 'true');
  await expect(control).toContainText('Vendendo');
  const capture = process.env.KOMA_CARD_STATUS_CAPTURE;
  if (capture) {
    await expect(page.getByText(/Produto (publicado|ativado)\./, { exact: true })).toBeVisible();
    await page.screenshot({ path: `${capture}-${info.project.name}.png`, animations: 'disabled' });
  }
  await expect.soft(page.getByText('Produto ativado.', { exact: true })).toBeVisible({ timeout: 1000 });
  await expect(control).toBeFocused();
  expect(writes).toEqual(Array(2).fill({ path: '/produtos/102', method: 'PUT', payload: { ativo: true } }));

  const menus = await openCatalogMenuPicker(page);
  await expect(menus.getByRole('button', { name: /Manhã.*Publicado/ })).toBeVisible();
  await expect(menus.getByRole('button', { name: /Noite.*Não publicado/ })).toHaveAttribute('aria-pressed', 'true');
  const beforeReload = publicResponses;
  await publicPage.reload();
  await expect(publicPage.locator('#product-card-101').getByRole('heading', { name: 'Café coado', exact: true })).toBeVisible();
  await expect(publicPage.getByRole('heading', { name: 'Sopa da noite', exact: true })).toHaveCount(0);
  expect(publicResponses).toBeGreaterThan(beforeReload);

  expect.soft(previousName).toBe('Disponibilidade de Sopa da noite');
  await expect.soft(control).toHaveAccessibleName('Disponibilidade de Sopa da noite', { timeout: 1000 });
  await publicPage.close();
});
