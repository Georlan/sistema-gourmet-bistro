import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark', 'light'] as const) {
  test(`turnos publicado vs visualizando, filtro acionável sem preço e editor (${theme})`, async ({ page }, info) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.addInitScript((selectedTheme: string) => {
      sessionStorage.setItem('koma_active_tab', 'cardapio');
      sessionStorage.setItem('koma_active_subtab', 'produtos');
      localStorage.setItem('koma_theme', selectedTheme);
    }, theme);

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
    await page.evaluate((selectedTheme) => {
      document.documentElement.setAttribute('data-koma-theme', selectedTheme);
    }, theme);

    const turnSection = page.getByRole('region', { name: 'Turnos e publicação do cardápio' });
    await expect(turnSection).toBeVisible({ timeout: 15_000 });
    await expect(turnSection).toContainText('Publicado agora:Meio-Dia');
    await expect(turnSection).toContainText('Visualizando:Meio-Dia· No ar');
    const publishedPill = turnSection.getByTestId('published-turn-pill');
    const viewingPill = turnSection.getByTestId('viewing-turn-pill');
    for (const pill of [publishedPill, viewingPill]) {
      expect(await pill.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }

    // Sem região/banner concorrente de pendências de preço
    await expect(page.getByRole('region', { name: 'Pendências de preço' })).toHaveCount(0);

    // 1. Alterna para Manhã (não publicado) e valida separação inequívoca vs Meio-Dia publicado
    const menuButtons = page.getByRole('group', { name: 'Cardápio em edição' });
    await menuButtons.getByRole('button', { name: /^Manhã/ }).click();
    await expect(turnSection).toContainText('Publicado agora:Meio-Dia');
    await expect(turnSection).toContainText('Visualizando:Manhã· Não publicado');
    expect(await viewingPill.evaluate((el) => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const viewingBox = await viewingPill.boundingBox();
    const viewportWidth = page.viewportSize()?.width ?? 360;
    expect(viewingBox && viewingBox.x >= 0 && viewingBox.x + viewingBox.width <= viewportWidth).toBe(true);
    await expect(menuButtons.getByRole('button', { name: /Manhã.*Visualizando/ })).toHaveAttribute('aria-pressed', 'true');
    await expect(menuButtons.getByRole('button', { name: /Meio-Dia.*Publicado/ })).toHaveAttribute('aria-pressed', 'false');

    // 2. Chip-filtro "2 sem preço em Manhã" atua com 1 toque
    const list = page.getByRole('region', { name: 'Lista de produtos' });
    await expect(list.locator('article')).toHaveCount(4);
    const zeroPriceFilter = page.getByRole('button', { name: '2 sem preço em Manhã' }).first();
    await expect(zeroPriceFilter).toBeVisible();
    await zeroPriceFilter.click();
    await expect(zeroPriceFilter).toHaveAttribute('aria-pressed', 'true');
    await expect(list.locator('article')).toHaveCount(2);
    await expect(list.getByRole('heading', { name: 'Tapioca Doce', exact: true })).toBeVisible();
    await expect(list.getByRole('heading', { name: 'Cuscuz Recheado', exact: true })).toBeVisible();
    await zeroPriceFilter.click();
    await expect(list.locator('article')).toHaveCount(4);

    // 3. Editor de produto no mobile (1ª dobra) e desktop (comparativo + footer sem sobreposição)
    await menuButtons.getByRole('button', { name: /^Meio-Dia/ }).click();
    await page.getByRole('button', { name: 'Editar Prato Feito Tradicional', exact: true }).click();
    const editor = page.getByRole('dialog', { name: 'Editar produto' });
    await expect(editor).toBeVisible();
    await expect(editor.getByLabel('Nome do produto')).toBeInViewport({ ratio: 1 });
    await expect(editor.getByLabel('Preço de venda')).toBeInViewport({ ratio: 1 });
    await expect(editor.getByLabel('Categoria', { exact: true })).toBeInViewport({ ratio: 1 });
    await expect(editor.getByLabel('Descrição para o cliente')).toBeInViewport({ ratio: 0.5 });

    const isDesktop = !info.project.use.isMobile && (page.viewportSize()?.width ?? 0) >= 1024;
    const compareAside = editor.getByRole('complementary', { name: 'Comparativo do produto' });
    if (isDesktop) {
      await expect(compareAside).toBeVisible();
      await expect(compareAside).toContainText('Visível agora');
      await expect(compareAside).toContainText('-15%');
      await editor.getByRole('tab', { name: 'Venda', exact: true }).click();
      const saveButton = editor.getByRole('button', { name: 'Salvar alterações', exact: true });
      const opRegion = editor.getByRole('region', { name: 'Operação e preparo' });
      await opRegion.scrollIntoViewIfNeeded();
      await expect(opRegion).toBeVisible();
      const saveBox = await saveButton.boundingBox();
      const opBox = await opRegion.boundingBox();
      expect(saveBox && opBox && opBox.y + opBox.height <= saveBox.y + 2).toBe(true);
    } else {
      await expect(compareAside).toBeHidden();
    }

    await page.keyboard.press('Escape');
    await expect(editor).toHaveCount(0);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });
}
