import { catalogMenuOptions, catalogMenuTrigger, openCatalogMenuPicker, selectCatalogMenu } from './fixtures/catalogMenuPicker';
import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, cashierConfig } from './fixtures/cashier';

test('editar produto exclusivo preserva o uso somente em promoções', async ({page}) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => { sessionStorage.setItem('koma_active_tab','cardapio'); sessionStorage.setItem('koma_active_subtab','produtos'); });
  const product = { id:'exclusive', nome:'Bebida do conjunto', categoria_id:'drink', preco:1, ativo:true, somente_promocao:true };
  await page.route('**/caixa/configuracoes',r=>r.fulfill({json:{...cashierConfig,operation_profile:'marmitaria'}}));
  await page.route('**/produtos/catalogo',r=>r.fulfill({json:{categorias:[{id:'drink',nome:'Bebidas'}],produtos:[product]}}));
  await page.route('**/produtos/exclusive', async r => {
    if(r.request().method()==='PUT') {
      expect(r.request().postDataJSON().somente_promocao).toBe(true);
      return r.fulfill({json:{...product,...r.request().postDataJSON()}});
    }
    return r.fulfill({json:product});
  });
  await page.goto('/?view=caixa');
  const card = page.locator('article').filter({has:page.getByRole('heading',{name:'Bebida do conjunto',exact:true})});
  await expect(card).toContainText('Só em promoções');
  await card.getByRole('button',{name:'Editar Bebida do conjunto',exact:true}).click();
  await page.getByRole('tab', { name: 'Venda', exact: true }).click();
  await expect(page.getByRole('checkbox',{name:'Vender somente em promoções'})).toBeChecked();
  const saved=page.waitForRequest(r=>r.method()==='PUT' && r.url().endsWith('/produtos/exclusive'));
  await page.getByRole('button',{name:'Salvar alterações',exact:true}).click();
  expect((await saved).postDataJSON().somente_promocao).toBe(true);
});


test('editar produto associa adicional sem alterar escolha herdada da categoria', async ({page}) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab','cardapio');
    sessionStorage.setItem('koma_active_subtab','produtos');
  });
  const groups = [
    { id:'included', nome:'Molho da casa', min_selecoes:1, max_selecoes:1, tipo:'obrigatorio',
      produto_ids:[], categoria_ids:['cat-pratos'],
      opcoes:[{id:'i1',nome:'Molho rosé',preco_adicional:0,ativo:true}] },
    { id:'paid', nome:'Adicionais', min_selecoes:0, max_selecoes:1, tipo:'opcional',
      produto_ids:[], categoria_ids:[],
      opcoes:[{id:'e1',nome:'Bacon extra',preco_adicional:2,ativo:true}] },
  ];
  let savedLinks: any;
  await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({json:groups}));
  await page.route('**/produtos/101/personalizacoes', route => {
    if (route.request().method() === 'PUT') {
      savedLinks = route.request().postDataJSON();
      return route.fulfill({json:{produto_id:'101',grupos_diretos:['paid'],grupos_herdados:['included']}});
    }
    return route.fulfill({json:{produto_id:'101',grupos_diretos:[],grupos_herdados:['included']}});
  });
  await page.route('**/produtos/101', route => route.fulfill({
    json: {id:'101',nome:'Risoto da casa',preco:42,categoria_id:'cat-pratos',
      ...route.request().postDataJSON()},
  }));
  await page.goto('/?view=caixa');
  const card = page.locator('article').filter({has:page.getByRole('heading',{name:'Risoto da casa',exact:true})});
  await card.getByRole('button',{name:'Editar Risoto da casa',exact:true}).click();
  const dialog = page.getByRole('dialog',{name:'Editar produto'});
  await dialog.getByRole('tab', { name: 'Adicionais' }).click();
  const categoryChoice = dialog.getByRole('checkbox',{name:'Associar Molho da casa ao produto'});
  const addOnChoice = dialog.getByRole('checkbox',{name:'Associar Adicionais ao produto'});
  await expect(categoryChoice).toBeChecked();
  await expect(categoryChoice).toBeDisabled();
  await expect(addOnChoice).toBeEnabled();
  await addOnChoice.check();
  await dialog.getByRole('button',{name:'Salvar alterações',exact:true}).click();
  await expect.poll(() => savedLinks).toEqual({
    grupo_ids:['paid'],
    grupos_diretos_anteriores:[],
  });
  await expect(dialog).toHaveCount(0);
});


test('cadastro único cria sabores com preços por SKU e grupos compartilhados no mobile', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({ json: [
    { id: 'molhos', nome: 'Molhos', min_selecoes: 0, max_selecoes: 2, tipo: 'opcional',
      produto_ids: [], categoria_ids: [], opcoes: [
        { id: 'molho-rose', nome: 'Molho Rosé', preco_adicional: 0, ativo: true },
      ] },
  ] }));
  let savedFamily: Record<string, any> | undefined;
  await page.route('**/produto-familias', route => {
    if (route.request().method() !== 'POST') return route.fulfill({ json: [] });
    savedFamily = route.request().postDataJSON();
    return route.fulfill({ status: 201, json: {
      id: 'family-created', grupo_ids: savedFamily?.grupo_ids || [],
      variantes: (savedFamily?.variantes || []).map((variant: any, index: number) => ({
        ...variant, produto_id: `pastel-${index + 1}`,
      })),
    } });
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Novo produto', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Novo produto' });
  await dialog.locator('#product-name').fill('Pastel Médio');
  await dialog.getByRole('tab', { name: 'Variações' }).click();
  await expect(dialog.locator('#product-name')).toBeHidden();
  await dialog.getByRole('switch', { name: 'Este produto tem sabores ou tamanhos?' }).check();
  await dialog.getByRole('textbox', { name: 'Nome da opção 1' }).fill('Carne Moída');
  await dialog.locator('#variant-price-0').fill('700');
  await dialog.getByRole('button', { name: 'Adicionar sabor' }).click();
  await dialog.getByRole('textbox', { name: 'Nome da opção 2' }).fill('Queijo');
  await dialog.locator('#variant-price-1').fill('800');
  await dialog.getByRole('tab', { name: 'Adicionais' }).click();
  const molho = dialog.getByRole('checkbox', { name: 'Associar Molhos ao produto' });
  await expect(molho).toBeVisible();
  await molho.check();
  await dialog.getByRole('button', { name: 'Criar produto', exact: true }).click();
  await expect.poll(() => savedFamily).toBeTruthy();
  expect(savedFamily?.eixo).toBe('sabor');
  expect(savedFamily?.nome).toBe('Pastel Médio');
  expect(savedFamily?.variantes.map((v: any) => [v.rotulo, v.preco])).toEqual([
    ['Carne Moída', 7], ['Queijo', 8],
  ]);
  expect(savedFamily?.grupo_ids).toEqual(['molhos']);
  await expect(dialog).toHaveCount(0);
});

test('editar variante existente abre a família e preserva IDs dos sabores', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  const products = [
    { id: 'pastel-carne', nome: 'Pastel Carne', preco: 7, categoria_id: 'cat-pratos',
      ativo: true, familia_id: 'pastel-family', variacao_rotulo: 'Carne Moída' },
    { id: 'pastel-queijo', nome: 'Pastel Queijo', preco: 8, categoria_id: 'cat-pratos',
      ativo: true, familia_id: 'pastel-family', variacao_rotulo: 'Queijo' },
  ];
  await page.route('**/produtos/catalogo', route => route.fulfill({
    json: { categorias: [{ id: 'cat-pratos', nome: 'Pratos' }], produtos: products },
  }));
  await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({ json: [] }));
  await page.route('**/produto-familias', route => route.fulfill({ json: [{
    id: 'pastel-family', nome: 'Pastel Médio', descricao: '', eixo: 'sabor',
    categoria_id: 'cat-pratos', cardapio_id: null, imagem: '',
    variantes: [
      { produto_id: 'pastel-carne', rotulo: 'Carne Moída', preco: 7, ativo: true },
      { produto_id: 'pastel-queijo', rotulo: 'Queijo', preco: 8, ativo: true },
    ],
  }] }));
  await page.route('**/produto-familias/pastel-family/personalizacoes',
    route => route.fulfill({ json: { familia_id: 'pastel-family', grupo_ids: [] } }));
  let update: Record<string, any> | undefined;
  await page.route('**/produto-familias/pastel-family', route => {
    update = route.request().postDataJSON();
    return route.fulfill({ json: {
      id: 'pastel-family', grupo_ids: [], variantes: update?.variantes || [],
    } });
  });
  await page.goto('/?view=caixa');
  const card = page.locator('article[data-family-id="pastel-family"]');
  await expect(card).toHaveCount(1);
  await expect(card.getByRole('heading', { name: 'Pastel Médio', exact: true })).toBeVisible();
  await expect(card).toContainText('Carne Moída');
  await expect(card).toContainText('Queijo');
  await expect(card).toContainText('R$ 7,00');
  await expect(card).toContainText('R$ 8,00');
  // No destructive single-SKU controls on a family card.
  await expect(card.getByRole('button', { name: 'Excluir', exact: true })).toHaveCount(0);
  await card.getByRole('button', { name: 'Editar variações de Pastel Médio' }).click();
  const dialog = page.getByRole('dialog', { name: 'Editar produto' });
  await dialog.getByRole('tab', { name: 'Variações' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Nome da opção 2' })).toHaveValue('Queijo');
  await dialog.locator('#variant-price-1').fill('900');
  await dialog.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await expect.poll(() => update).toBeTruthy();
  expect(update?.variantes.map((v: any) => [v.produto_id, v.preco])).toEqual([
    ['pastel-carne', 7], ['pastel-queijo', 9],
  ]);
  await expect(dialog).toHaveCount(0);
  // Batch mode still works with individual SKUs, not synthetic family IDs.
  if (!(await page.getByRole('button', { name: 'Selecionar produtos', exact: true }).isVisible())) {
    await page.getByRole('button', { name: 'Mais ações', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Selecionar produtos' }).click();
  await expect(page.locator('article[data-family-id="pastel-family"]')).toHaveCount(0);
  await expect(page.getByRole('checkbox', { name: 'Selecionar Pastel Carne' })).toBeVisible();
  await expect(page.getByRole('checkbox', { name: 'Selecionar Pastel Queijo' })).toBeVisible();
});


test('edição em abas preserva o rascunho sem salvar ao navegar', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({ json: [] }));
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Novo produto', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Novo produto' });
  await dialog.locator('#product-name').fill('Pastel Médio');
  await dialog.getByRole('tab', { name: 'Variações' }).click();
  await dialog.getByRole('switch', { name: 'Este produto tem sabores ou tamanhos?' }).check();
  await dialog.getByRole('textbox', { name: 'Nome da opção 1' }).fill('Carne Moída');
  await dialog.locator('#variant-price-0').fill('700');
  await dialog.getByRole('tab', { name: 'Adicionais' }).click();
  await expect(dialog.getByText('O cliente pode personalizar?')).toHaveCount(0);
  await expect(dialog.getByText(/^Vale para todas as variações\./)).toBeVisible();
  await dialog.getByRole('tab', { name: 'Produto' }).click();
  await expect(dialog.locator('#product-name')).toHaveValue('Pastel Médio');
  await dialog.getByRole('tab', { name: 'Variações' }).click();
  await expect(dialog.getByRole('textbox', { name: 'Nome da opção 1' })).toHaveValue('Carne Moída');
  await expect(dialog.getByRole('tab', { name: 'Variações' })).toHaveAttribute('aria-selected', 'true');
});


test('dono escolhe manualmente as sugestões da sacola sem alterar cadastro do produto', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  let saved: Record<string, unknown> | undefined;
  await page.route('**/api/cardapio-digital/recomendacoes-sacola', route => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: saved });
    }
    return route.fulfill({ json: { modo: 'automatico', produto_ids: [] } });
  });
  await page.goto('/?view=caixa');
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Promoções e vitrine', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Configurar recomendações da sacola' });
  await expect(settings).toBeVisible();
  await expect(settings.getByRole('radio', { name: /Automático/ })).toBeChecked();
  await settings.getByRole('radio', { name: /Escolhido por mim/ }).check();
  await settings.getByRole('checkbox', { name: 'Recomendar Risoto da casa' }).check();
  await expect(settings.getByRole('checkbox', { name: 'Recomendar Suco natural' })).toBeDisabled();
  await settings.getByRole('button', { name: 'Salvar recomendações' }).click();
  await expect.poll(() => saved).toEqual({ modo: 'manual', produto_ids: ['101'] });
  await expect(settings.getByRole('status')).toContainText('Recomendações salvas');
});

test('dono escolhe ou remove destaque no Caixa', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  let saved: Record<string, unknown> | undefined;
  await page.route('**/api/cardapio-digital/destaque', route => {
    if (route.request().method() === 'PUT') {
      saved = route.request().postDataJSON();
      return route.fulfill({ json: saved });
    }
    return route.fulfill({ json: { produto_id: null } });
  });
  await page.goto('/?view=caixa');
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Promoções e vitrine', exact: true }).click();
  const settings = page.getByRole('region', { name: 'Configurar destaque do cardápio' });
  await settings.getByLabel('Produto em destaque').selectOption('101');
  await settings.getByRole('button', { name: 'Salvar destaque' }).click();
  await expect.poll(() => saved).toEqual({ produto_id: '101' });
  await expect(settings.getByRole('status')).toContainText('Destaque salvo');
  await settings.getByLabel('Produto em destaque').selectOption('');
  await settings.getByRole('button', { name: 'Salvar destaque' }).click();
  await expect.poll(() => saved).toEqual({ produto_id: null });
});

test('Produtos mantém a busca curta e a vitrine na navegação do Cardápio', async ({ page }, testInfo) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Abrir busca de produtos', exact: true }).click();
  const search = page.getByRole('searchbox', { name: 'Buscar produtos' });
  await expect(search).toHaveAttribute('placeholder', 'Buscar produto');
  expect(await search.evaluate((field: HTMLInputElement) => {
    const style = getComputedStyle(field);
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d')!;
    context.font = `${style.fontSize} ${style.fontFamily}`;
    const available = field.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight);
    return available >= context.measureText(field.placeholder).width;
  })).toBe(true);
  await expect(page.getByRole('button', { name: 'Novo produto', exact: true })).toBeVisible();
  await expect(page.locator('#cardapio-subtab-promocoes')).toBeVisible();
  await expect(page.locator('.cardapio-products-toolbar').getByRole('button', { name: 'Promoções e vitrine', exact: true })).toHaveCount(0);
  await search.fill('Risoto');
  await expect(page.getByRole('heading', { name: 'Risoto da casa', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Limpar busca', exact: true }).click();
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await page.screenshot({ path: testInfo.outputPath('Produtos-real.png'), animations: 'disabled' });
  }
  await page.locator('#cardapio-subtab-promocoes').click();
  await expect(page.locator('#cardapio-subtab-promocoes')).toHaveClass(/is-active/);
});

test('Produtos distingue cardápio publicado e edição, com ações essenciais visíveis', async ({ page }, info) => {
  const mobile = info.project.name === 'mobile-390';
  if (mobile) await page.setViewportSize({ width: 390, height: 844 });
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    slug: 'qa-catalogo',
    cardapio_ativo_id: 'almoco',
    cardapios_ativos_ids: ['almoco'],
    cardapios: [{ id: 'manha', nome: 'Manhã' }, { id: 'almoco', nome: 'Meio-Dia' }],
    categorias: [{ id: 'cat-pratos', nome: 'Pratos' }, { id: 'cat-bebidas', nome: 'Bebidas' }],
    produtos: [
      { id: '101', nome: 'Risoto da casa', preco: 42, categoria_id: 'cat-pratos', cardapio_id: 'almoco', ativo: true },
      { id: '201', nome: 'Suco natural', preco: 12, categoria_id: 'cat-bebidas', cardapio_id: 'almoco', ativo: false },
      { id: '301', nome: 'Cuscuz', preco: 10, categoria_id: 'cat-pratos', cardapio_id: 'manha', ativo: true },
    ],
  } }));
  await page.goto('/?view=caixa');
  const toolbar = page.locator('.cardapio-products-toolbar');
  const list = page.getByRole('region', { name: 'Lista de produtos' });
  const firstProduct = list.getByRole('heading', { name: 'Risoto da casa', exact: true });
  const menus = catalogMenuOptions(page);
  const published = menus.getByRole('button', { name: /Meio-Dia.*Publicado/ });
  const morning = menus.getByRole('button', { name: /^Manhã/ });
  await expect(catalogMenuTrigger(page)).toHaveAccessibleName(/Meio-Dia/, { timeout: 15_000 });
  await expect(page.getByText('Meio-Dia está ativo', { exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: /^Gerenciar cardápio/ })).toContainText('1 no ar');
  await expect(firstProduct).toBeVisible();
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await page.screenshot({ path: info.outputPath(`Cardapios-${info.project.name}.png`), animations: 'disabled' });
  }
  await expect(toolbar.getByRole('button', { name: 'Abrir busca de produtos', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(toolbar.getByRole('button', { name: 'Novo produto', exact: true })).toBeInViewport({ ratio: 1 });
  await expect(firstProduct).toBeInViewport({ ratio: 1 });
  await expect(list.getByRole('button', { name: /Editar preço de Risoto/ })).toBeInViewport({ ratio: 1 });
  const rowActions = list.getByRole('button', { name: 'Ações de Risoto da casa', exact: true });
  const actionSize = await rowActions.boundingBox();
  expect(actionSize?.width).toBeGreaterThanOrEqual(44);
  expect(actionSize?.height).toBeGreaterThanOrEqual(44);
  await expect(list.getByRole('button', { name: 'Duplicar Risoto da casa', exact: true })).toHaveCount(0);
  await rowActions.click();
  await expect(rowActions).toHaveAttribute('aria-expanded', 'true');
  const actionGroup = list.getByRole('group', { name: 'Atalhos de Risoto da casa' });
  for (const name of [/Destacar Risoto/, /Duplicar Risoto/, /Excluir Risoto/]) {
    await expect(actionGroup.getByRole('button', { name })).toBeVisible();
  }
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await page.screenshot({ path: info.outputPath(`Acoes-produto-${info.project.name}.png`), animations: 'disabled' });
  }
  await actionGroup.getByRole('button', { name: /Destacar Risoto/ }).focus();
  await page.keyboard.press('Escape');
  await expect(rowActions).toBeFocused();
  await expect(rowActions).toHaveAttribute('aria-expanded', 'false');

  const risotoCard = list.locator('article').filter({ has: page.getByRole('heading', { name: 'Risoto da casa', exact: true }) });
  const editTarget = risotoCard.getByRole('button', { name: 'Editar Risoto da casa', exact: true });
  await expect(editTarget).toBeVisible();
  // Open from the thumbnail area, not from the price or availability controls.
  const cover = await risotoCard.getByTestId('catalog-product-thumbnail').boundingBox();
  expect(cover).not.toBeNull();
  await page.mouse.click(cover!.x + 18, cover!.y + 22);
  const productEditor = page.getByRole('dialog', { name: 'Editar produto' });
  await expect(productEditor).toBeVisible();
  await expect(productEditor.getByText('Risoto da casa', { exact: true })).toBeVisible();
  const tabs = productEditor.getByRole('tablist', { name: 'Seções do produto' });
  await expect(tabs.getByRole('tab')).toHaveText(['Produto', 'Venda', 'Variações', 'Adicionais', 'Fotos']);
  await expect(productEditor.getByRole('switch', { name: 'Produto à venda' })).toBeHidden();
  const basic = tabs.getByRole('tab', { name: 'Produto', exact: true });
  await basic.focus();
  await page.keyboard.press('ArrowRight');
  const sale = productEditor.getByRole('tabpanel', { name: 'Venda' });
  await expect(sale.getByRole('switch', { name: 'Produto à venda' })).toBeChecked();
  const saleMemberships = sale.getByRole('group', { name: 'Disponível em' });
  await expect(saleMemberships.getByRole('checkbox', { name: /Meio-Dia/ })).toBeChecked();
  await expect(saleMemberships.getByRole('checkbox', { name: /Manhã/ })).not.toBeChecked();
  await expect(sale.getByRole('checkbox', { name: 'Vender somente em promoções' })).toBeVisible();
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await page.screenshot({ path: info.outputPath(`Editor-venda-${info.project.name}.png`), animations: 'disabled' });
  }
  await expect(productEditor.getByText('Foto do produto', { exact: false })).toBeHidden();
  await productEditor.getByRole('tab', { name: 'Fotos', exact: true }).click();
  await expect(productEditor.getByRole('button', { name: 'Adicionar foto do produto', exact: true })).toBeVisible();
  if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
    await page.screenshot({ path: info.outputPath(`Editor-fotos-${info.project.name}.png`), animations: 'disabled' });
  }
  await productEditor.getByRole('button', { name: 'Fechar', exact: true }).click();
  await expect(productEditor).toHaveCount(0);

  const categories = page.getByRole('group', { name: 'Categorias do cardápio' });
  // Keep the order from the catalog snapshot, not alphabetical or by availability.
  await expect(categories.getByRole('button')).toHaveText([/^Todos/, /^Pratos/, /^Bebidas/]);
  const drinks = categories.getByRole('button', { name: /^Bebidas/ });
  await drinks.focus();
  await page.keyboard.press('Enter');
  await expect(drinks).toHaveAttribute('aria-pressed', 'true');
  await expect(list.getByRole('heading', { name: 'Suco natural' })).toBeVisible();
  await expect(firstProduct).toHaveCount(0);
  await categories.getByRole('button', { name: /^Todos/ }).click();
  await expect(firstProduct).toBeVisible();
  await openCatalogMenuPicker(page);
  await expect(published).toHaveAttribute('aria-pressed', 'true');

  await morning.click();
  await openCatalogMenuPicker(page);
  await expect(published).toHaveAttribute('aria-pressed', 'false');
  await expect(morning).toHaveAttribute('aria-pressed', 'true');
  await expect(list.getByRole('heading', { name: 'Cuscuz', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Gerenciar cardápio' }).click();
  await expect(page.getByRole('button', { name: 'Publicar só Manhã', exact: true })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Ações do cardápio' }).getByRole('checkbox', { name: /^Manhã/ })).not.toBeChecked();
  await page.getByRole('dialog', { name: 'Cardápios no ar' }).getByRole('button', { name: 'Cancelar' }).click();
  await selectCatalogMenu(page, /^Meio-Dia/);
  await expect(firstProduct).toBeVisible();
  if (!mobile) return;

  const filters = toolbar.getByRole('button', { name: /^Filtros/ });
  await expect(filters).toHaveAttribute('aria-expanded', 'false');
  await filters.click();
  const status = page.getByRole('group', { name: 'Filtrar por disponibilidade' });
  await status.getByRole('button', { name: /^Pausados/ }).click();
  await filters.click();
  await expect(filters).toHaveText(/Filtros.*1/);
  await expect(status).toBeHidden();
  await expect(list.getByRole('heading', { name: 'Suco natural', exact: true })).toBeVisible();
  await expect(firstProduct).toHaveCount(0);

  const more = toolbar.getByRole('button', { name: 'Mais ações', exact: true });
  await more.click();
  const actions = page.getByRole('group', { name: 'Ações do catálogo' });
  await expect(actions.getByRole('button', { name: 'Selecionar produtos', exact: true })).toBeVisible();
  await expect(actions.getByRole('button', { name: 'Lista', exact: true })).toBeVisible();
  await more.click();
  await expect(actions).toBeHidden();
});

test('cadastro direciona a correção para o campo e preserva o rascunho nas cinco abas', async ({page}, info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab','cardapio');
    sessionStorage.setItem('koma_active_subtab','produtos');
  });
  await page.route('**/produtos/catalogo', route => route.fulfill({json:{categorias:[{id:'lanches',nome:'Lanches'}],produtos:[]}}));
  let writes = 0;
  page.on('request', request => {
    if (['PUT','POST','PATCH','DELETE'].includes(request.method()) && /\/produtos(?:[/?]|$)/.test(request.url())) writes++;
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', {name:'Novo produto',exact:true}).click();
  const editor = page.getByRole('dialog', {name:'Novo produto'});
  const tab = (name: string) => editor.getByRole('tab', {name,exact:true});
  const save = editor.getByRole('button', {name:'Criar produto',exact:true});
  const name = editor.getByLabel('Nome do produto');
  await tab('Fotos').click();
  await save.click();
  await expect(editor.getByRole('alert')).toHaveText('Digite o nome do produto.');
  await expect(tab('Produto')).toHaveAttribute('aria-selected','true');
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('aria-invalid','true');
  await name.fill('Sanduíche da casa');
  const price = editor.getByLabel('Preço de venda');
  await price.fill('2000');
  await tab('Venda').click();
  const promo = editor.getByLabel('Preço promocional (Por R$)');
  await promo.fill('2500');
  await tab('Fotos').click();
  await save.click();
  await expect(tab('Venda')).toHaveAttribute('aria-selected','true');
  await expect(promo).toBeFocused();
  await expect(promo).toHaveAttribute('aria-invalid','true');
  await editor.getByRole('button', {name:'Remover desconto'}).click();
  await tab('Variações').click();
  await editor.getByRole('switch', {name:'Este produto tem sabores ou tamanhos?'}).check();
  await save.click();
  const variant = editor.getByRole('textbox', {name:'Nome da opção 1'});
  await expect(variant).toBeFocused();
  await expect(editor.getByRole('alert')).toHaveText('Dê um nome a esta variação.');
  await variant.fill('Frango');
  await editor.locator('#variant-price-0').fill('2000');
  for (const section of ['Produto','Venda','Variações','Adicionais','Fotos']) {
    await tab(section).click();
    await expect(editor.getByRole('tabpanel', {name:section,exact:true})).toBeVisible();
    if (process.env.KOMA_CATALOG_EVIDENCE === '1') {
      await page.screenshot({path:info.outputPath(`Cadastro-${section}-${info.project.name}.png`),animations:'disabled'});
    }
  }
  await tab('Produto').click();
  await expect(name).toHaveValue('Sanduíche da casa');
  await tab('Variações').click();
  await expect(variant).toHaveValue('Frango');
  expect(writes).toBe(0);
});
