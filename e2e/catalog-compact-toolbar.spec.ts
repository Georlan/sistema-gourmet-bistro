import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark', 'light'] as const) {
  test.describe(`Barra de produtos — ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await mockCashierBackend(page);
      await seedCashierSession(page, { scopedTheme: true });
      await page.addInitScript((selectedTheme) => {
        sessionStorage.setItem('koma_active_tab', 'cardapio');
        sessionStorage.setItem('koma_active_subtab', 'produtos');
        localStorage.setItem('@koma:theme:v2:caixa:99001', selectedTheme);
      }, theme);
      await page.route('**/produtos/catalogo', route => route.fulfill({
        json: {
          slug: 'catalogo-qa',
          categorias: [
            { id: 'lanches', nome: 'Lanches', destino_impressao: 'COZINHA' },
            { id: 'bebidas', nome: 'Bebidas', destino_impressao: 'BAR' },
            { id: 'sobremesas', nome: 'Sobremesas', destino_impressao: 'COZINHA' },
          ],
          produtos: [
            { id: 'lanche-qa', nome: 'Sanduíche da casa', preco: 19.5, categoria_id: 'lanches', ativo: true, descricao: 'Pão tostado, queijo e molho da casa.' },
            { id: 'bebida-qa', nome: 'Suco natural', preco: 7.5, categoria_id: 'bebidas', ativo: false, descricao: 'Copo de 300 ml.' },
            { id: 'doce-qa', nome: 'Pudim de leite', preco: 9, categoria_id: 'sobremesas', ativo: true, destaque: true, descricao: 'Fatia com calda de caramelo.' },
          ],
        },
      }));
      await page.route('**/caixa/configuracoes', route => route.fulfill({
        json: { ...cashierConfig, restaurante_id: 99001, operation_profile: 'generic' },
      }));
      await page.route(/\/api\/cardapio-digital\/config(?:\?.*)?$/, route => route.fulfill({ json: { id: 99001, slug: 'catalogo-qa' } }));
      await page.goto('/?view=caixa');
      await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
      await expect(page.getByRole('heading', { name: 'Sanduíche da casa', exact: true })).toBeVisible();
    });

    test('mostra busca permanente, criação, filtros diagnósticos e visualização sem expor ações em lote', async ({ page }, info) => {
      if (process.env.KOMA_CATALOG_TOOLBAR_EVIDENCE) {
        const phase = process.env.KOMA_CATALOG_TOOLBAR_EVIDENCE;
        await expect(page.locator('.cardapio-products-preview')).toHaveAttribute('href', /\/c\/catalogo-qa$/);
        const result = await page.getByRole('region', { name: 'Lista de produtos' }).boundingBox();
        await page.screenshot({ path: `/tmp/koma-toolbar-evidence/${phase}-${info.project.name}-${theme}.png`, animations: 'disabled' });
        console.log(`catalog-toolbar ${phase} ${info.project.name} ${theme}: primeiro produto inicia em ${result?.y}px`);
      }
      await expect(page.getByRole('searchbox', { name: 'Buscar produtos' })).toBeInViewport();
      await expect(page.getByRole('region', { name: 'Lista de produtos' }).locator('.koma-catalog-grid')).toHaveCount(1);
      await expect(page.locator('.koma-catalog-scope-bar')).not.toContainText(/caixa/i);
      const create = page.getByRole('button', { name: 'Novo produto', exact: true });
      await expect(create).toBeInViewport();
      expect((await create.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(page.getByRole('link', { name: 'Ver cardápio' })).toBeInViewport();
      const more = page.getByRole('button', { name: 'Mais ações', exact: true });
      await expect(more).toBeInViewport();
      const moreBounds = (await more.boundingBox())!;
      expect(moreBounds.width).toBeGreaterThanOrEqual(44);
      expect(moreBounds.height).toBeGreaterThanOrEqual(44);
      await expect(page.getByRole('button', { name: 'Selecionar produtos', exact: true })).toBeHidden();
      const filterTrigger = page.getByRole('button', { name: 'Filtros', exact: true });
      await expect(filterTrigger).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByLabel('Filtrar por disponibilidade')).toBeHidden();
      if (info.project.use.hasTouch) {
        await expect(page.getByRole('region', { name: 'Lista de produtos' }).locator('article').first()).toBeInViewport();
      }
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });

    test('Mais ações flutua em coluna sem deslocar o catálogo e fecha de forma previsível', async ({ page }, info) => {
      const more = page.getByRole('button', { name: 'Mais ações', exact: true });
      const products = page.getByRole('region', { name: 'Lista de produtos' });
      const menuId = await more.getAttribute('aria-controls');
      const panel = page.locator('[id=' + JSON.stringify(menuId) + ']');
      const before = (await products.boundingBox())!;
      await more.press('Enter');
      await expect(panel).toBeVisible();
      const after = (await products.boundingBox())!;
      const phase = process.env.KOMA_CATALOG_POPOVER_EVIDENCE;
      if (phase) {
        await page.screenshot({ path: '/tmp/koma-overlays-evidence/' + phase + '-' + info.project.name + '-' + theme + '.png', animations: 'disabled' });
        console.log('catalog-popover', phase, info.project.name, theme, 'delta', after.y - before.y);
      }
      expect(after.y).toBeCloseTo(before.y, 1);
      const view = await panel.boundingBox();
      const viewport = page.viewportSize()!;
      expect(view!.x).toBeGreaterThanOrEqual(8);
      expect(view!.x + view!.width).toBeLessThanOrEqual(viewport.width - 8);
      expect(view!.y + view!.height).toBeLessThanOrEqual(viewport.height - 8);
      const option = panel.getByRole('button', { name: 'Selecionar produtos', exact: true });
      const importer = panel.getByRole('button', { name: 'Importar em massa', exact: true });
      expect((await option.boundingBox())!.y + 44).toBeLessThanOrEqual((await importer.boundingBox())!.y);
      await expect(option).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(importer).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(more).toBeFocused();

      await more.press('Enter');
      await page.keyboard.press('Shift+Tab');
      await expect(panel).toBeHidden();
      await expect(more).toBeFocused();

      await more.press('Enter');
      await page.keyboard.press('End');
      await expect(panel.getByRole('button', { name: 'Exibir em lista' })).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(panel).toBeHidden();

      await more.click();
      const search = page.getByRole('searchbox', { name: 'Buscar produtos' });
      await search.click();
      await expect(panel).toBeHidden();
      await expect(search).toBeFocused();
    });

    test('guia de categorias mantém alvo de toque, contagem, distintivo de pausa e seleção', async ({ page }) => {
      const categories = page.getByRole('group', { name: 'Categorias do cardápio' });
      const all = categories.getByRole('button', { name: 'Todos os produtos: 3 itens' });
      const beverages = categories.getByRole('button', { name: 'Bebidas: 1 item, 1 pausado' });
      await expect(all).toHaveAttribute('aria-pressed', 'true');
      expect((await all.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await beverages.press('Enter');
      await expect(beverages).toHaveAttribute('aria-pressed', 'true');
      await expect(all).toHaveAttribute('aria-pressed', 'false');
      await expect(page.getByRole('heading', { name: 'Suco natural', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Sanduíche da casa', exact: true })).toBeHidden();
      await expect(beverages.locator('[title="1 pausado"]')).toBeVisible();
    });

    test('filtros diagnósticos visíveis mantêm alvo de toque e filtram por pausa e foto', async ({ page }) => {
      const filterTrigger = page.getByRole('button', { name: /^Filtros/ });
      await filterTrigger.click();
      const availability = page.getByRole('group', { name: 'Filtrar por disponibilidade' });
      const photoGroup = page.getByRole('group', { name: 'Filtrar por fotos do produto' });
      await expect(availability).toBeVisible();
      await expect(photoGroup).toBeVisible();
      for (const button of await availability.getByRole('button').all()) {
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await availability.getByRole('button', { name: /^Pausados/ }).click();
      await photoGroup.getByRole('button', { name: /^Sem foto/ }).click();
      await expect(page.getByRole('heading', { name: 'Suco natural', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Sanduíche da casa', exact: true })).toBeHidden();

      await expect(filterTrigger).toHaveAccessibleName('Filtros (2 ativos)');
      await filterTrigger.click();
      await expect(availability).toBeHidden();
      const more = page.getByRole('button', { name: 'Mais ações', exact: true });
      await more.click();
      const viewToggle = page.getByRole('group', { name: 'Modo de visualização' });
      await expect(viewToggle.getByRole('button', { name: 'Exibir em grade' })).toHaveAttribute('aria-pressed', 'true');
      await viewToggle.getByRole('button', { name: 'Exibir em lista' }).click();
      await more.click();
      await expect(viewToggle.getByRole('button', { name: 'Exibir em lista' })).toHaveAttribute('aria-pressed', 'true');
      await more.click();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  });
}
