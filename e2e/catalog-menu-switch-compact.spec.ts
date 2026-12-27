import { catalogMenuOptions, catalogMenuTrigger, openCatalogMenuPicker } from './fixtures/catalogMenuPicker';
import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark', 'light'] as const) {
  test(`seletor compacto mantém ações e pendências (${theme})`, async ({ page }, info) => {
    await mockCashierBackend(page);
    await seedCashierSession(page, { scopedTheme: true });
    await page.addInitScript((selectedTheme: string) => {
      sessionStorage.setItem('koma_active_tab', 'cardapio');
      sessionStorage.setItem('koma_active_subtab', 'produtos');
      localStorage.setItem('@koma:theme:v2:caixa:99001', selectedTheme);
    }, theme);

    await page.route('**/caixa/configuracoes', route => route.fulfill({
      json: { ...cashierConfig, restaurante_id: 99001, operation_profile: 'generic' },
    }));
    await page.route(/\/api\/cardapio-digital\/config(?:\?.*)?$/, route => route.fulfill({ json: { id: 99001, slug: 'bistro-qa' } }));
    await page.route('**/produtos/catalogo', (route) => route.fulfill({
      json: {
        slug: 'bistro-qa',
        cardapio_ativo_id: 'almoco',
        cardapios_ativos_ids: ['almoco'],
        cardapio_ativo_nome: 'Meio-Dia',
        cardapios: [
          { id: 'manha', nome: 'Manhã', identificador: 'manha', ordem_exibicao: 1 },
          { id: 'almoco', nome: 'Meio-Dia', identificador: 'almoco', ordem_exibicao: 2 },
          { id: 'noite', nome: 'Noite', identificador: 'noite', ordem_exibicao: 3 },
        ],
        categorias: [
          { id: 'cat-lanches', nome: 'Lanches', destino_impressao: 'COZINHA' },
          { id: 'cat-pratos', nome: 'Pratos', destino_impressao: 'COZINHA' },
          { id: 'cat-bebidas', nome: 'Bebidas', destino_impressao: 'BAR' },
        ],
        produtos: [
          { id: 'cafe-1', nome: 'Café Coado', preco: 6.5, categoria_id: 'cat-bebidas', cardapio_id: 'manha', ativo: true },
          { id: 'tapioca-1', nome: 'Tapioca Doce', preco: 0, categoria_id: 'cat-lanches', cardapio_id: 'manha', ativo: true },
          { id: 'cuscuz-1', nome: 'Cuscuz Recheado', preco: 0, categoria_id: 'cat-lanches', cardapio_id: 'manha', ativo: true },
          { id: 'pf-1', nome: 'Prato Feito Tradicional', preco: 26.9, preco_promocional: 22.9, destaque: true, categoria_id: 'cat-pratos', cardapio_id: 'almoco', ativo: true, descricao: 'Arroz, feijão e bife.' },
          { id: 'suco-1', nome: 'Suco Natural 400ml', preco: 11, categoria_id: 'cat-bebidas', cardapio_id: 'almoco', cardapios_extras_ids: ['manha'], ativo: true },
        ],
      },
    }));
    await page.route('**/cardapio/modificadores/grupos', (route) => route.fulfill({
      json: [
        {
          id: 'grp-ponto',
          nome: 'Ponto da carne',
          min_selecoes: 1,
          max_selecoes: 1,
          produto_ids: ['pf-1'],
          categoria_ids: [],
          opcoes: [{ id: 'op-1', nome: 'Ao ponto', preco_adicional: 0, ativo: true }],
        },
      ],
    }));
    await page.route('**/produtos/*/personalizacoes', (route) => route.fulfill({
      json: { grupos_diretos: ['grp-ponto'], grupos_herdados: [] },
    }));

    await page.goto('/?view=caixa');
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);

    const picker = catalogMenuOptions(page);
    const list = page.getByRole('region', { name: 'Lista de produtos' });
    const published = picker.getByRole('button', { name: /^Meio-Dia.*Publicado/ });
    const morning = picker.getByRole('button', { name: /^Manhã/ });
    const manage = page.getByRole('button', { name: 'Gerenciar cardápio' });
    await expect(catalogMenuTrigger(page)).toHaveAccessibleName(/Meio-Dia/, { timeout: 15_000 });
    await expect(manage).toContainText('1 cardápio no ar');
    await expect(page.getByRole('button', { name: /sem itens neste cardápio/ })).toHaveCount(0);
    await expect(page.getByRole('group', { name: 'Categorias do cardápio' }).getByRole('button', { name: /^Lanches:/ })).toHaveCount(0);
    await expect(catalogMenuTrigger(page).getByText('Trocar cardápio', { exact: true })).toBeVisible();
    if (process.env.KOMA_MENU_CAPTURE) {
      const cardRegion = page.getByRole('region', { name: 'Turnos e publicação do cardápio' });
      const first = await list.locator('article').first().boundingBox();
      const menu = await cardRegion.boundingBox();
      console.log(JSON.stringify({ project: info.project.name, theme, firstProductY: first?.y, menuHeight: menu?.height }));
      await page.screenshot({ path: `${process.env.KOMA_MENU_CAPTURE}/${info.project.name}-${theme}.png`, animations: 'disabled' });
      if (process.env.KOMA_MENU_BASELINE) return;
      if (info.project.name === 'mobile-390' && theme === 'dark') {
        const search = page.getByRole('searchbox', { name: 'Buscar produtos' });
        await search.focus();
        await expect(search).toBeFocused();
        await page.screenshot({ path: `${process.env.KOMA_MENU_CAPTURE}/busca-mobile-390-dark.png`, animations: 'disabled' });
      }
    }
    await expect(page.getByRole('link', { name: 'Ver cardápio', exact: true })).toHaveAttribute('href', /\/c\/bistro-qa(?:[?#]|$)/);
    await expect(page.getByText('Publicado agora:', { exact: true })).toHaveCount(0);
    await expect(page.getByText('Visualizando:', { exact: true })).toHaveCount(0);
    const filters = page.getByRole('button', { name: /^Filtros/ });
    await filters.click();
    await expect(page.getByRole('button', { name: /^2 sem preço/ })).toBeVisible();
    await filters.click();
    const restingY = (await list.boundingBox())?.y;
    const categories = page.getByRole('group', { name: 'Categorias do cardápio' });
    const selector = page.getByRole('region', { name: 'Turnos e publicação do cardápio' });
    const header = page.locator('.cashier-topbar');
    await expect(header.getByRole('region', { name: 'Turnos e publicação do cardápio' })).toBeVisible();
    expect(await categories.evaluate((element) => element.closest('.cashier-topbar') !== null)).toBe(false);
    const headerBox = (await header.boundingBox())!;
    const selectorBox = (await selector.boundingBox())!;
    expect(selectorBox.y).toBeGreaterThanOrEqual(headerBox.y);
    expect(selectorBox.y + selectorBox.height).toBeLessThanOrEqual(headerBox.y + headerBox.height + 1);
    await catalogMenuTrigger(page).press('Enter');
    await expect(published).toBeFocused();
    expect((await list.boundingBox())?.y).toBe(restingY);
    if (process.env.KOMA_MENU_CAPTURE) {
      await page.screenshot({ path: `${process.env.KOMA_MENU_CAPTURE}/seletor-${info.project.name}-${theme}.png`, animations: 'disabled' });
    }
    await morning.click();
    await expect(catalogMenuTrigger(page)).toHaveAccessibleName(/Manhã/);
    await openCatalogMenuPicker(page);
    await expect(morning).toHaveAttribute('aria-pressed', 'true');
    await expect(published).toHaveAttribute('aria-pressed', 'false');
    await expect(list.locator('article')).toHaveCount(4);
    await expect(morning).toHaveAccessibleName(/Não publicado/);
    await page.keyboard.press('Escape');
    const before = await list.boundingBox();
    await manage.press('Enter');
    const actions = page.getByRole('group', { name: 'Ações do cardápio' });
    await expect(page.getByRole('dialog', { name: 'Cardápios no ar' })).toBeVisible();
    await expect(actions.getByRole('checkbox', { name: /^Manhã/ })).toBeFocused();
    await expect(actions.getByRole('button', { name: 'Publicar só Manhã', exact: true })).toBeVisible();
    if (process.env.KOMA_MENU_CAPTURE) {
      await page.screenshot({ path: `${process.env.KOMA_MENU_CAPTURE}/gerenciar-${info.project.name}-${theme}.png`, animations: 'disabled' });
    }
    expect((await list.boundingBox())?.y).toBeCloseTo(before?.y ?? -1, 0);
    await page.keyboard.press('Escape');
    await expect(actions).toBeHidden();
    await expect(manage).toBeFocused();
    await filters.click();
    const zeroPrice = page.getByRole('button', { name: '2 sem preço em Manhã' });
    await expect(zeroPrice).toBeVisible();
    if (process.env.KOMA_MENU_CAPTURE && info.project.name === 'mobile-390' && theme === 'dark') {
      await zeroPrice.scrollIntoViewIfNeeded();
      await page.screenshot({ path: `${process.env.KOMA_MENU_CAPTURE}/revisar-precos-mobile-390-dark.png`, animations: 'disabled' });
    }
    await zeroPrice.click();
    await expect(list.locator('article')).toHaveCount(2);
    await expect(zeroPrice).toHaveAttribute('aria-pressed', 'true');
    await zeroPrice.click();
    await expect(list.locator('article')).toHaveCount(4);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
