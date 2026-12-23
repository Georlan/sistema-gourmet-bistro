import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';
test('uma faixa de categorias mantém a ordem e a grade com um único resultado', async ({page}, info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab','cardapio');
    sessionStorage.setItem('koma_active_subtab','produtos');
  });
  const categorias = Array.from({length:24}, (_,i)=>({id:`cat-${i}`,nome:`Categoria do cardápio ${i+1}`}));
  const produtos = categorias.map((c,i)=>({id:`sku-${i}`,nome:`Item de teste ${i+1}`,preco:20.5,categoria_id:c.id,ativo:true}));
  await page.route('**/produtos/catalogo', route=>route.fulfill({json:{categorias,produtos}}));
  await page.goto('/?view=caixa');
  const group = page.getByRole('group', {name:'Categorias do cardápio'});
  const list = page.getByRole('region', {name:'Lista de produtos'});
  await expect(group.getByRole('button')).toHaveCount(25);
  expect((await group.boundingBox())!.height).toBeLessThan(65);
  await expect(list.locator('article')).toHaveCount(24);
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await page.screenshot({path:info.outputPath('Catalogo-cheio.png'), animations:'disabled'});
  }
  const end = group.getByRole('button', {name:/^Categoria do cardápio 24/});
  await end.focus();
  await page.keyboard.press('Enter');
  await expect(end).toHaveAttribute('aria-pressed','true');
  await expect(list.locator('article')).toHaveCount(1);
  await expect(list.getByRole('heading',{name:'Item de teste 24',exact:true})).toBeVisible();
  expect((await list.locator('article').boundingBox())!.width).toBeLessThan(430);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('limpar os filtros recupera o catálogo sem recarregar', async ({ page }, info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  let catalogRequests = 0;
  await page.route('**/produtos/catalogo', (route) => {
    catalogRequests++;
    return route.fulfill({ json: {
      categorias: [{ id: 'lanches', nome: 'Lanches' }, { id: 'bebidas', nome: 'Bebidas' }],
      produtos: [
        { id: 'bauru', nome: 'Bauru', preco: 20, categoria_id: 'lanches', ativo: true },
        { id: 'suco', nome: 'Suco', preco: 8, categoria_id: 'bebidas', ativo: true },
      ],
    } });
  });
  await page.goto('/?view=caixa');

  const categories = page.getByRole('group', { name: 'Categorias do cardápio' });
  const list = page.getByRole('region', { name: 'Lista de produtos' });
  await expect(list.locator('article')).toHaveCount(2);
  const originalRequests = catalogRequests;
  await categories.getByRole('button', { name: /^Lanches/ }).click();

  const photoFilters = page.getByRole('button', { name: 'Fotos', exact: true });
  if (!(await photoFilters.isVisible())) {
    await page.getByRole('button', { name: 'Filtros', exact: true }).click();
  }
  await photoFilters.click();
  await page.getByRole('button', { name: /^Sem foto\s/ }).click();
  const availability = page.getByRole('group', { name: 'Filtrar por disponibilidade' });
  await availability.getByRole('button', { name: /^Pausados/ }).click();

  await page.getByRole('button', { name: 'Abrir busca de produtos', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Buscar produtos' });
  await search.fill('produto inexistente');
  await search.press('Enter');
  await expect(page.getByRole('heading', { name: 'Nenhum produto encontrado' })).toBeVisible();
  const clearFilters = page.getByRole('button', { name: 'Limpar filtros', exact: true });
  await expect(clearFilters).toBeVisible();
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await clearFilters.scrollIntoViewIfNeeded();
    await page.screenshot({ path: info.outputPath('Catalogo-sem-resultados.png'), animations: 'disabled' });
  }
  expect((await clearFilters.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  if (info.project.use.hasTouch) {
    await clearFilters.tap();
  } else {
    await clearFilters.focus();
    await page.keyboard.press('Enter');
  }

  const allCategories = categories.getByRole('button', { name: /^Todos/ });
  await expect(allCategories).toHaveAttribute('aria-pressed', 'true');
  await expect(allCategories).toBeFocused();
  await page.getByRole('button', { name: 'Abrir busca de produtos', exact: true }).click();
  await expect(search).toHaveValue('');
  await search.press('Escape');
  await expect(list.getByRole('heading', { name: 'Bauru', exact: true })).toBeVisible();
  await expect(list.getByRole('heading', { name: 'Suco', exact: true })).toBeVisible();
  await expect(clearFilters).toHaveCount(0);
  expect(catalogRequests).toBe(originalRequests);
});

test('catálogo novo orienta a cadastrar o primeiro produto', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  await page.route('**/produtos/catalogo', (route) => route.fulfill({ json: {
    categorias: [{ id: 'lanches', nome: 'Lanches' }],
    produtos: [],
  } }));
  await page.goto('/?view=caixa');
  await expect(page.getByRole('heading', { name: 'Nenhum produto cadastrado' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Novo produto', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Limpar filtros', exact: true })).toHaveCount(0);
});
