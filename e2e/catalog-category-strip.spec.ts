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
