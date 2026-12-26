import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, cashierConfig } from './fixtures/cashier';

test('fichas técnicas, margem teórica vs CMV do período, cardápio diário e promoções em 360/390/1366', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));

  await mockCashierBackend(page);
  await seedCashierSession(page, { preserveNavigationOnReload: true, scopedTheme: true });
  await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));

  let acerolaHasRecipe = false;
  let putUniversalCalled = 0;
  let putLegacyCalled = 0;

  const catalog = {
    categorias: [
      { id: 'cat-pratos', nome: 'Pratos', destino_impressao: 'COZINHA' },
      { id: 'cat-bebidas', nome: 'Bebidas', destino_impressao: 'BAR' },
    ],
    produtos: [
      { id: '101', nome: 'Risoto da casa', preco: 42, categoria_id: 'cat-pratos', ativo: true },
      { id: '201', nome: 'Suco de acerola', preco: 10, categoria_id: 'cat-bebidas', ativo: true },
      { id: '202', nome: 'Suco natural', preco: 12, categoria_id: 'cat-bebidas', ativo: false },
    ],
  };

  const insumos = [
    { id: 'ins-arroz', nome: 'Arroz arbóreo', estoque_atual: 4, estoque_minimo: 5, estoque_maximo: 20, unidade_medida: 'kg', preco_medio_custo: 18 },
    { id: 'ins-acerola', nome: 'Polpa de acerola', estoque_atual: 8, estoque_minimo: 2, estoque_maximo: 20, unidade_medida: 'kg', preco_medio_custo: 15 },
  ];

  await page.route('**/produtos/catalogo', (route) => route.fulfill({ json: catalog }));
  await page.route('**/estoque/insumos', (route) => route.fulfill({ json: insumos }));
  await page.route('**/estoque/fichas-tecnicas', (route) =>
    route.fulfill({
      json: [
        { produto_id: '101', produto_nome: 'Risoto da casa', produto_ativo: true, itens: [{ insumo_id: 'ins-arroz', quantidade: 0.2, insumo: insumos[0] }] },
        {
          produto_id: '201',
          produto_nome: 'Suco de acerola',
          produto_ativo: true,
          itens: acerolaHasRecipe ? [{ insumo_id: 'ins-acerola', quantidade: 0.2, insumo: insumos[1] }] : [],
        },
      ],
    }),
  );
  await page.route('**/b8/supply/modificadores-opcoes', (route) => route.fulfill({ json: [] }));
  await page.route('**/b8/supply/sub-receitas', (route) => route.fulfill({ json: [] }));
  await page.route('**/b8/supply/fichas/produto/*', async (route) => {
    if (route.request().method() === 'PUT') {
      putUniversalCalled += 1;
      return route.fulfill({ json: { status: 'ok', componentes_count: 1 } });
    }
    return route.fulfill({ json: [] });
  });
  await page.route('**/estoque/fichas-tecnicas/*', async (route) => {
    if (route.request().method() === 'PUT') {
      putLegacyCalled += 1;
      acerolaHasRecipe = true;
      return route.fulfill({
        json: {
          produto_id: '201',
          produto_nome: 'Suco de acerola',
          produto_ativo: true,
          itens: [{ insumo_id: 'ins-acerola', quantidade: 0.2, insumo: insumos[1] }],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.route('**/relatorios/inteligencia-cardapio?*', (route) =>
    route.fulfill({
      json: {
        schema_version: 2,
        inicio: '2026-10-01',
        fim: '2026-10-30',
        inicio_anterior: '2026-09-01',
        fim_anterior: '2026-09-30',
        unidades: 30,
        resumo: {
          valor_itens: 940,
          valor_itens_anterior: 800,
          unidades_anteriores: 25,
          unidades_cobertas: acerolaHasRecipe ? 30 : 20,
          unidades_anteriores_cobertas: 20,
          cobertura_custo_pct: acerolaHasRecipe ? 100 : 66.7,
          custo_total_estimado: acerolaHasRecipe ? 102 : 72,
          contribuicao_estimada: acerolaHasRecipe ? 838 : 768,
          contribuicao_anterior_estimada: 700,
          cmv_pct_estimado: acerolaHasRecipe ? 10.9 : 8.6,
        },
        categorias: [
          { categoria_id: 'cat-pratos', nome: 'Pratos', produtos_comparaveis: 3, unidades: 20, pedidos_distintos: 20, unidades_cobertas: 20, cobertura_custo_pct: 100, contribuicao_estimada: 768, limite_popularidade_pct: 23.3, limite_margem_unitaria: 38.4, triagem_disponivel: true, cobertura_completa: true },
        ],
        produtos: [
          {
            produto_id: '101',
            nome: 'Risoto da casa',
            categoria: 'Pratos',
            categoria_id: 'cat-pratos',
            ativo: true,
            unidades: 20,
            unidades_anteriores: 18,
            variacao_pct: 11.1,
            participacao_pct: 66.7,
            valor_consumo: 840,
            preco_medio: 42,
            preco_cardapio: 42,
            custo_unitario: 3.6,
            margem_unitaria_cardapio: 38.4,
            margem_pct_cardapio: 91.4,
            sugestoes: [],
            unidades_cobertas: 20,
            valor_coberto: 840,
            custo_total_estimado: 72,
            cobertura_custo_pct: 100,
            contribuicao_estimada: 768,
            contribuicao_anterior_estimada: 691.2,
            cmv_pct_estimado: 8.6,
            margem_unitaria_observada: 38.4,
            classificacao: 'estrela',
            participacao_categoria_pct: 100,
          },
          {
            produto_id: '201',
            nome: 'Suco de acerola',
            categoria: 'Bebidas',
            categoria_id: 'cat-bebidas',
            ativo: true,
            unidades: 10,
            unidades_anteriores: 7,
            variacao_pct: 42.9,
            participacao_pct: 33.3,
            valor_consumo: 100,
            preco_medio: 10,
            preco_cardapio: 10,
            custo_unitario: acerolaHasRecipe ? 3 : null,
            margem_unitaria_cardapio: acerolaHasRecipe ? 7 : null,
            margem_pct_cardapio: acerolaHasRecipe ? 70 : null,
            sugestoes: acerolaHasRecipe ? [] : [{ tipo: 'sem_custo', titulo: 'Completar os custos', motivo: 'Ficha técnica incompleta.' }],
            unidades_cobertas: acerolaHasRecipe ? 10 : 0,
            valor_coberto: acerolaHasRecipe ? 100 : 0,
            custo_total_estimado: acerolaHasRecipe ? 30 : null,
            cobertura_custo_pct: acerolaHasRecipe ? 100 : 0,
            contribuicao_estimada: acerolaHasRecipe ? 70 : null,
            contribuicao_anterior_estimada: null,
            cmv_pct_estimado: acerolaHasRecipe ? 30 : null,
            margem_unitaria_observada: acerolaHasRecipe ? 7 : null,
            classificacao: null,
          },
        ],
        oportunidades: [],
      },
    }),
  );

  // 1. Inteligência do Cardápio + Ficha Técnica conectada
  await page.goto('/?view=caixa');
  await page.evaluate(() => {
    sessionStorage.setItem('koma_active_tab', 'relatorios');
    sessionStorage.setItem('koma_active_subtab', 'gestao_cardapio');
    sessionStorage.setItem('koma_reports_period:tenant:99001', JSON.stringify({ inicio: '2026-10-01', fim: '2026-10-30' }));
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Inteligência do Cardápio' })).toBeVisible();
  await expect(page.getByText('CMV e resultado do período').first()).toBeVisible();
  await expect(page.getByText('Margem teórica estimada pela ficha').first()).toBeVisible();

  const acerolaRow = page.locator('tr', { hasText: 'Suco de acerola' });
  await expect(acerolaRow).toContainText('Sem custo cadastrado');
  await expect(acerolaRow).not.toContainText('R$ 0,00');
  await expect(acerolaRow).not.toContainText('100%');

  await acerolaRow.getByRole('button', { name: 'Preencher ficha' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog.getByLabel('Item da ficha técnica')).toHaveValue('201');
  await expect(dialog).toContainText('Sem ficha técnica cadastrada');

  await dialog.getByRole('button', { name: /Ingrediente \/ Embalagem/i }).click();
  await dialog.locator('select').nth(1).selectOption('ins-acerola');
  await dialog.locator('input[type="number"]').fill('0.2');
  await expect(dialog).toContainText('R$ 3,00');
  await expect(dialog).toContainText('R$ 7,00 (70.0%)');

  await dialog.getByRole('button', { name: 'Salvar ficha' }).click();
  await expect(dialog).toHaveCount(0);
  expect(putUniversalCalled).toBe(1);
  expect(putLegacyCalled).toBe(1);
  await expect(page.locator('tr', { hasText: 'Suco de acerola' })).toContainText('70%');

  const reportOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  expect(reportOverflow).toBe(true);

  // 2. Promoções e ofertas (hierarquia, pausa de catálogo, validação de janela)
  await page.route('**/api/cardapio-digital/promocoes', (route) =>
    route.fulfill({
      json: {
        produtos: catalog.produtos,
        promocoes: [
          {
            id: 'promo-1',
            nome: 'Combo Risoto + Suco',
            descricao: 'Oferta especial.',
            preco: 45,
            tipo: 'combo',
            componentes: [['101'], ['201']],
            quantidades: [1, 1],
            ativo: true,
            inicio_em: '2026-12-15T14:00:00Z',
            fim_em: '2026-12-20T02:59:00Z',
            fuso_horario: 'America/Fortaleza',
            status: 'ativa',
          },
          {
            id: 'promo-2',
            nome: 'Suco natural em dobro',
            descricao: 'Item pausado.',
            preco: 12,
            tipo: 'compre_ganhe',
            brinde_nome: 'Suco natural',
            componentes: [['202']],
            quantidades: [1],
            ativo: false,
            fuso_horario: 'America/Fortaleza',
            status: 'pausada',
          },
        ],
      },
    }),
  );

  await page.evaluate(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'promocoes');
  });
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Ofertas e combos' })).toBeVisible();
  await expect(page.getByText('Produto pausado no catálogo: Suco natural')).toBeVisible();
  await expect(page.getByText('Vigência contínua (enquanto ativa)')).toBeVisible();

  await page.getByRole('button', { name: /Todas \(2\)/ }).click();
  await page.getByRole('button', { name: /Pausadas \(1\)/ }).click();
  await expect(page.getByText('Combo Risoto + Suco')).toHaveCount(0);
  await expect(page.getByText('Suco natural em dobro')).toBeVisible();

  // 3. Cardápio diário (resumo + marcação por grupo sem shift)
  await page.route('**/caixa/configuracoes', (route) =>
    route.fulfill({ json: { ...cashierConfig, operation_profile: 'marmitaria' } }),
  );
  await page.route('**/cardapio/modificadores/grupos', (route) =>
    route.fulfill({
      json: [
        {
          id: 'proteins',
          nome: 'Proteínas',
          tipo: 'opcional',
          min_selecoes: 0,
          max_selecoes: 2,
          produto_ids: [],
          opcoes: [
            { id: 'chicken', nome: 'Frango cozido', preco_adicional: 0, ativo: true },
            { id: 'beef', nome: 'Acém cozido', preco_adicional: 0, ativo: false },
          ],
        },
      ],
    }),
  );
  await page.route('**/cardapio/modificadores/categorias-hierarquia', (route) => route.fulfill({ json: [] }));
  await page.evaluate(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'complementos');
  });
  await page.reload();
  await page.getByRole('button', { name: 'Disponibilidade em lote', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'O que vamos servir?' })).toBeVisible();
  await page.getByRole('button', { name: 'Disponibilizar todas de Proteínas' }).click();
  await expect(page.getByRole('button', { name: 'Revisar alterações', exact: true })).toBeEnabled();
  const dailyOverflow = await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1);
  expect(dailyOverflow).toBe(true);
});
