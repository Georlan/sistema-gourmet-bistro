import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark', 'light'] as const) {
  test.describe(`Barra de produtos — ${theme}`, () => {
    test.beforeEach(async ({ page }) => {
      await mockCashierBackend(page);
      await seedCashierSession(page);
      await page.addInitScript((selectedTheme) => {
        sessionStorage.setItem('koma_active_tab', 'cardapio');
        sessionStorage.setItem('koma_active_subtab', 'produtos');
        localStorage.setItem('koma_theme', selectedTheme);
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
      await page.route('**/api/cardapio-digital/config?*', route => route.fulfill({ json: { id: 99001, slug: 'catalogo-qa' } }));
      await page.goto('/?view=caixa');
      await page.evaluate((selectedTheme) => {
        document.documentElement.setAttribute('data-koma-theme', selectedTheme);
      }, theme);
      await expect(page.getByRole('heading', { name: 'Sanduíche da casa', exact: true })).toBeVisible();
    });

    test('mostra busca, criação e visualização sem expor ações em lote ou status', async ({ page }, info) => {
      if (process.env.KOMA_CATALOG_TOOLBAR_EVIDENCE) {
        const phase = process.env.KOMA_CATALOG_TOOLBAR_EVIDENCE;
        await expect(page.locator('.cardapio-products-preview')).toHaveAttribute('href', /\/c\/catalogo-qa$/);
        const result = await page.getByRole('region', { name: 'Lista de produtos' }).boundingBox();
        await page.screenshot({ path: `/tmp/koma-toolbar-evidence/${phase}-${info.project.name}-${theme}.png`, animations: 'disabled' });
        console.log(`catalog-toolbar ${phase} ${info.project.name} ${theme}: primeiro produto inicia em ${result?.y}px`);
      }
      await expect(page.getByRole('button', { name: 'Abrir busca de produtos', exact: true })).toBeInViewport();
      await expect(page.getByRole('searchbox', { name: 'Buscar produtos' })).toBeHidden();
      const create = page.getByRole('button', { name: 'Novo produto', exact: true });
      await expect(create).toBeInViewport();
      expect((await create.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await expect(page.getByRole('link', { name: 'Ver cardápio' })).toBeInViewport();
      await expect(page.getByRole('button', { name: 'Filtros', exact: true })).toBeVisible();
      const more = page.getByRole('button', { name: 'Mais ações', exact: true });
      await expect(more).toBeInViewport();
      await expect(page.getByRole('button', { name: 'Selecionar produtos', exact: true })).toBeHidden();
      await expect(page.getByRole('group', { name: 'Filtrar por disponibilidade' })).toBeHidden();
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
      await expect(panel.getByRole('button', { name: 'Grade', exact: true })).toBeFocused();
      await page.keyboard.press('ArrowDown');
      await expect(panel.getByRole('button', { name: 'Lista', exact: true })).toBeFocused();
      await page.keyboard.press('Escape');
      await expect(panel).toBeHidden();
      await expect(more).toBeFocused();

      await more.press('Enter');
      await page.keyboard.press('Shift+Tab');
      await expect(panel).toBeHidden();
      await expect(more).toBeFocused();

      await more.press('Enter');
      await page.keyboard.press('End');
      await expect(importer).toBeFocused();
      await page.keyboard.press('Tab');
      await expect(panel).toBeHidden();

      await more.click();
      const search = page.getByRole('searchbox', { name: 'Buscar produtos' });
      await page.getByRole('button', { name: 'Abrir busca de produtos', exact: true }).click();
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
      expect(await beverages.evaluate(node => getComputedStyle(node, '::after').height)).toBe('2px');
    });

    test('Filtros abre por cima dos produtos e expande Fotos sem empurrar a lista', async ({ page }, info) => {
      const products = page.getByRole('region', { name: 'Lista de produtos' });
      const filters = page.getByRole('button', { name: 'Filtros', exact: true });
      const more = page.getByRole('button', { name: 'Mais ações', exact: true });
      const filterId = await filters.getAttribute('aria-controls');
      const panel = page.locator('[id=' + JSON.stringify(filterId) + ']');
      const y = (await products.boundingBox())!.y;
      await filters.press('Enter');
      await expect(panel).toBeVisible();
      expect((await products.boundingBox())!.y).toBeCloseTo(y, 1);
      const availability = panel.getByRole('group', { name: 'Filtrar por disponibilidade' });
      const groupWidth = (await availability.boundingBox())!.width;
      const panelWidth = (await panel.boundingBox())!.width;
      expect(groupWidth).toBeGreaterThanOrEqual(panelWidth - 24);
      for (const button of await availability.getByRole('button').all()) {
        expect((await button.boundingBox())!.height).toBeGreaterThanOrEqual(44);
      }
      await expect(panel.getByRole('button', { name: /^Qualquer status/ })).toBeFocused();
      await panel.getByRole('button', { name: 'Fotos', exact: true }).click();
      await expect(panel.getByRole('button', { name: /^Sem foto/ })).toBeVisible();
      expect((await products.boundingBox())!.y).toBeCloseTo(y, 1);
      const bounds = (await panel.boundingBox())!;
      const viewport = page.viewportSize()!;
      expect(bounds.x).toBeGreaterThanOrEqual(8);
      expect(bounds.x + bounds.width).toBeLessThanOrEqual(viewport.width - 8);
      expect(bounds.y + bounds.height).toBeLessThanOrEqual(viewport.height - 8);
      if (process.env.KOMA_CATALOG_POPOVER_EVIDENCE) {
        await page.screenshot({ path: `/tmp/koma-overlays-evidence/filtros-${info.project.name}-${theme}.png`, animations: 'disabled' });
      }
      await more.click();
      await expect(panel).toBeHidden();
      await expect(more).toHaveAttribute('aria-expanded', 'true');
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
    });

    test('filtros e ações abrem com teclado sem esconder contexto e fecham devolvendo foco', async ({ page }) => {
      const filters = page.getByRole('button', { name: /^Filtros/ });
      const more = page.getByRole('button', { name: 'Mais ações', exact: true });
      const status = page.getByRole('group', { name: 'Filtrar por disponibilidade' });
      await filters.press('Enter');
      await expect(status).toBeVisible();
      await status.getByRole('button', { name: /^Pausados/ }).click();
      await page.getByRole('button', { name: 'Fotos', exact: true }).click();
      await page.getByRole('button', { name: /^Sem foto\s/ }).click();
      await page.keyboard.press('Escape');
      await expect(filters).toBeFocused();
      await expect(filters).toHaveAttribute('aria-expanded', 'false');
      await expect(filters).toContainText('2');
      await expect(page.getByRole('heading', { name: 'Suco natural', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Sanduíche da casa', exact: true })).toBeHidden();

      await more.press('Enter');
      await expect(page.getByRole('button', { name: 'Nova categoria', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Importar em massa', exact: true })).toBeVisible();
      await page.getByRole('button', { name: 'Lista', exact: true }).click();
      await expect(page.getByRole('button', { name: 'Lista', exact: true })).toHaveAttribute('aria-pressed', 'true');
      await page.keyboard.press('Escape');
      await expect(more).toBeFocused();
      await expect(more).toHaveAttribute('aria-expanded', 'false');
      await expect(page.getByRole('button', { name: 'Importar em massa', exact: true })).toBeHidden();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  });
}
