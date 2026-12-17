import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const categoryNames = ['Bolos', 'Cuscuz', 'Tapiocas', 'Pastéis', 'Sanduíches', 'Caldos', 'Paneladas', 'Bebidas quentes', 'Sucos', 'Acompanhamentos', 'Massas', 'Quentinhas', 'Sobremesas'];

for (const theme of ['dark','light'] as const) {
  test(`barra enxuta mantém botões, busca e ações acessíveis — ${theme}`, async ({ page }, info) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.addInitScript((mode) => {
      sessionStorage.setItem('koma_active_tab', 'cardapio');
      sessionStorage.setItem('koma_active_subtab', 'produtos');
      localStorage.setItem('koma_theme', mode);
    }, theme);
    await page.route('**/caixa/configuracoes', r => r.fulfill({ json: { ...cashierConfig, restaurante_id: 99001, operation_profile: 'generic' } }));
    await page.route('**/api/cardapio-digital/config?*', r => r.fulfill({ json: { id: 99001, slug: 'catalogo-qa' } }));
    await page.route('**/produtos/catalogo', r => r.fulfill({
      json: {
        slug: 'catalogo-qa',
        categorias: categoryNames.map((nome, i) => ({ id: `cat-${i}`, nome })),
        produtos: Array.from({ length: 24 }, (_, i) => ({
          id: `sku-${i}`, nome: `${categoryNames[i % categoryNames.length]} ${i + 1}`,
          categoria_id: `cat-${i % categoryNames.length}`, ativo: i % 5 !== 0, preco: 8 + i,
        })),
      }
    }));

    await page.goto('/?view=caixa');
    await page.evaluate((mode) => document.documentElement.setAttribute('data-koma-theme', mode), theme);
    const rail = page.getByRole('group', { name: 'Categorias do cardápio' });
    const products = page.getByRole('region', { name: 'Lista de produtos' });
    const create = page.getByRole('button', { name: 'Novo produto', exact: true });
    await expect(products.locator('article')).toHaveCount(24);

    const baseline = (await products.boundingBox())!.y;
    const railBounds = (await rail.boundingBox())!;
    const createBounds = (await create.boundingBox())!;
    const phase = process.env.KOMA_TOOLBAR_LUPA_EVIDENCE;
    if (phase) {
      await page.screenshot({ path: `/tmp/koma-toolbar-lupa-evidence/${phase}-${info.project.name}-${theme}.png`, animations: 'disabled' });
      console.log('toolbar-lupa', phase, info.project.name, theme, 'categorias', railBounds.y, 'criar', createBounds.y, 'produtos', baseline);
    }
    const searchToggle = page.getByRole('button', { name: 'Abrir busca de produtos', exact: true });
    const input = page.getByRole('searchbox', { name: 'Buscar produtos' });
    await expect(searchToggle).toBeInViewport();
    await expect(input).toBeHidden();
    await expect(page.getByRole('link', { name: 'Ver cardápio' })).toBeInViewport();
    const searchBounds = (await searchToggle.boundingBox())!;
    expect(searchBounds.height).toBeGreaterThanOrEqual(44);
    expect(searchBounds.width).toBeGreaterThanOrEqual(44);
    expect(Math.abs(searchBounds.y - createBounds.y)).toBeLessThan(1);
    const burgers = rail.getByRole('button', { name: /^Bolos:/ });
    const styles = await burgers.evaluate(node => ({ border: getComputedStyle(node).borderTopColor, bg: getComputedStyle(node).backgroundColor, h: node.getBoundingClientRect().height }));
    expect(styles.border).not.toBe('rgba(0, 0, 0, 0)');
    expect(styles.bg).not.toBe('rgba(0, 0, 0, 0)');
    expect(styles.h).toBeGreaterThanOrEqual(44);
    expect(await rail.evaluate(node => node.scrollWidth > node.clientWidth)).toBe(true);
    if ((page.viewportSize()?.width ?? 0) >= 1366) expect(Math.abs(railBounds.y - createBounds.y)).toBeLessThan(8);

    await searchToggle.press('Enter');
    await expect(input).toBeFocused();
    expect((await products.boundingBox())!.y).toBeCloseTo(baseline, 1);
    if (phase === 'depois') {
      await page.screenshot({ path: `/tmp/koma-toolbar-lupa-evidence/busca-${info.project.name}-${theme}.png`, animations: 'disabled' });
    }
    await input.fill('Sucos');
    await input.press('Enter');
    await expect(input).toBeHidden();
    await expect(products.locator('article')).toHaveCount(2);
    await expect(searchToggle).toHaveAttribute('data-search-active', 'true');
    await expect(searchToggle).toBeFocused();
    await searchToggle.press('Enter');
    await expect(input).toHaveValue('Sucos');
    await page.getByRole('button', { name: 'Limpar busca', exact: true }).click();
    await expect(input).toBeFocused();
    await expect(products.locator('article')).toHaveCount(24);
    await input.press('Escape');
    await expect(searchToggle).toBeFocused();
    const last = rail.getByRole('button', { name: /^Sobremesas:/ });
    await last.press('Enter');
    await expect(last).toHaveAttribute('aria-pressed', 'true');
    await expect(last).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
