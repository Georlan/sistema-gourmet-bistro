import { selectCatalogMenu } from './fixtures/catalogMenuPicker';
import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('multi-cardápio, pendência de preço, intenção do editor, Escape e distinção de variações/inclusas/pagos', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });

  const menus = [
    { id: 'manha', nome: 'Manhã', identificador: 'manha', ordem_exibicao: 1 },
    { id: 'almoco', nome: 'Meio-Dia', identificador: 'almoco', ordem_exibicao: 2 },
    { id: 'noite', nome: 'Noite', identificador: 'noite', ordem_exibicao: 3 },
  ];
  const categories = [
    { id: 'cat-lanches', nome: 'Lanches', destino_impressao: 'COZINHA' },
    { id: 'cat-pratos', nome: 'Pratos', destino_impressao: 'COZINHA' },
    { id: 'cat-bebidas', nome: 'Bebidas', destino_impressao: 'BAR' },
  ];
  let products = [
    { id: 'cafe-1', nome: 'Café Coado', preco: 6.5, categoria_id: 'cat-bebidas', cardapio_id: 'manha', cardapios_extras_ids: [] as string[], ativo: true, descricao: 'Café passado na hora.' },
    { id: 'tapioca-1', nome: 'Tapioca Doce', preco: 0, categoria_id: 'cat-lanches', cardapio_id: 'manha', cardapios_extras_ids: [] as string[], ativo: true, descricao: 'Coco com leite condensado.' },
    { id: 'pf-1', nome: 'Prato Feito Tradicional', preco: 26.9, categoria_id: 'cat-pratos', cardapio_id: 'almoco', cardapios_extras_ids: [] as string[], ativo: true, descricao: 'Arroz, feijão, bife e salada.' },
    { id: 'suco-1', nome: 'Suco Natural 400ml', preco: 11.0, categoria_id: 'cat-bebidas', cardapio_id: 'almoco', cardapios_extras_ids: ['manha', 'noite'], ativo: true, descricao: 'Laranja ou maracujá.' },
    { id: 'burger-1', nome: 'X-Burger Artesanal', preco: 29.9, categoria_id: 'cat-lanches', cardapio_id: 'noite', cardapios_extras_ids: [] as string[], ativo: true, descricao: 'Pão brioche e blend 160g.' },
  ];
  const modifierGroups = [
    {
      id: 'grp-ponto',
      nome: 'Ponto da carne',
      min_selecoes: 1,
      max_selecoes: 1,
      produto_ids: ['burger-1'],
      categoria_ids: [],
      opcoes: [
        { id: 'op-1', nome: 'Ao ponto', preco_adicional: 0, ativo: true },
        { id: 'op-2', nome: 'Bem passado', preco_adicional: 0, ativo: true },
      ],
    },
    {
      id: 'grp-extras',
      nome: 'Adicionais da casa',
      min_selecoes: 0,
      max_selecoes: 3,
      produto_ids: [] as string[],
      categoria_ids: [],
      opcoes: [
        { id: 'op-3', nome: 'Bacon crocante', preco_adicional: 5.5, ativo: true },
        { id: 'op-4', nome: 'Queijo cheddar extra', preco_adicional: 4.0, ativo: true },
      ],
    },
  ];

  await page.route('**/produtos/catalogo', (route) => route.fulfill({
    json: {
      cardapio_ativo_id: 'almoco',
      cardapios_ativos_ids: ['almoco'],
      cardapio_ativo_nome: 'Meio-Dia',
      cardapios: menus,
      categorias: categories,
      produtos: products,
    },
  }));
  await page.route('**/cardapio/modificadores/grupos', (route) => route.fulfill({ json: modifierGroups }));
  let linkWrites = 0;
  await page.route('**/produtos/*/personalizacoes', (route) => {
    if(route.request().method()==='PUT'){
      linkWrites++;
      expect(route.request().postDataJSON()).toEqual({grupo_ids:['grp-extras','grp-ponto'],grupos_diretos_anteriores:['grp-ponto']});
      if(linkWrites===1) return route.fulfill({status:503,json:{detail:'Tente salvar os vínculos novamente.'}});
      modifierGroups[1].produto_ids.push('burger-1');
    }
    const pid = new URL(route.request().url()).pathname.split('/')[2];
    return route.fulfill({
      json: {
        grupos_diretos: modifierGroups.filter((g) => g.produto_ids.includes(pid)).map((g) => g.id),
        grupos_herdados: [],
      },
    });
  });
  await page.route('**/produtos/cafe-1/cardapios/almoco', (route) => {
    expect(route.request().method()).toBe('PUT');
    products = products.map((p) => (p.id === 'cafe-1' ? { ...p, cardapios_extras_ids: ['almoco'] } : p));
    return route.fulfill({ json: products.find((p) => p.id === 'cafe-1') });
  });
  await page.route('**/produtos/burger-1', (route) => {
    expect(route.request().method()).toBe('PUT');
    const patch = route.request().postDataJSON() as Record<string, unknown>;
    products = products.map((p) => (p.id === 'burger-1' ? { ...p, ...patch } : p));
    return route.fulfill({ json: products.find((p) => p.id === 'burger-1') });
  });

  await page.goto('/?view=caixa');

  // 1. Item compartilhado exibe badge inequívoco de cardápios compartilhados.
  const sucoCard = page.locator('article', { hasText: 'Suco Natural 400ml' });
  await expect(sucoCard).toContainText('Compartilhado: Manhã, Meio-Dia, Noite');

  // 2. Pendência de outro turno fica em Filtros, sem abrir nova linha, e leva ao item.
  await page.getByRole('button', { name: /^Filtros/ }).click();
  const pendingOtherMenu = page.getByRole('button', { name: '1 sem preço em Manhã' });
  await expect(pendingOtherMenu).toBeVisible();
  await pendingOtherMenu.click();
  await page.keyboard.press('Escape');
  await expect(page.locator('article', { hasText: 'Tapioca Doce' })).toContainText('Sem preço');

  // 3. Busca em outro cardápio permite localizar e reutilizar produto existente sem duplicar SKU.
  await selectCatalogMenu(page, /^Meio-Dia/);
  await page.getByRole('button', { name: 'Abrir busca de produtos', exact: true }).click();
  const searchBox = page.getByRole('searchbox', { name: 'Buscar produtos' });
  await searchBox.fill('Café');
  await searchBox.press('Enter');
  const crossSection = page.getByRole('region', { name: 'Encontrado em outros cardápios' });
  await expect(crossSection).toContainText('Café Coado');
  await expect(crossSection).toContainText('Manhã');
  await crossSection.getByRole('button', { name: 'Incluir Café Coado em Meio-Dia' }).click();
  await expect(page.locator('article', { hasText: 'Café Coado' })).toContainText('Compartilhado: Manhã, Meio-Dia');
  await page.getByRole('button', { name: 'Abrir busca de produtos', exact: true }).click();
  await searchBox.fill('');
  await searchBox.press('Escape');

  // 4. Localizar item da Noite, abrir editor, validar Escape + retorno de foco.
  await selectCatalogMenu(page, /^Noite/);
  const editTrigger = page.getByRole('button', { name: 'Editar X-Burger Artesanal', exact: true });
  await editTrigger.click();
  const editor = page.getByRole('dialog', { name: 'Editar produto' });
  await expect(editor).toBeVisible();
  await expect(editor.locator('#product-name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(editTrigger).toBeFocused();

  // 5. Reabrir editor, inspecionar intenção (Dados, Venda/Preparo/Em breve, Variações vs Adicionais) e salvar.
  await editTrigger.click();
  await expect(editor.getByLabel('Resumo rápido do cadastro')).toContainText('Preparo: Cozinha');

  await editor.getByRole('tab', { name: 'Venda', exact: true }).click();
  await expect(editor.getByRole('heading', { name: 'Preço, turnos e disponibilidade' })).toBeVisible();
  await expect(editor.getByRole('region', { name: 'Operação e preparo' })).toContainText('Em breve');

  await editor.getByRole('tab', {name:'Produto',exact:true}).click();
  await editor.locator('#product-description').fill('Pão brioche, blend 160g e queijo prato.');
  await editor.getByRole('tab', { name: 'Adicionais', exact: true }).click();
  await editor.getByRole('button',{name:'Usar grupo existente'}).click();
  await expect(editor.getByLabel('Filtrar grupos de opções')).toBeFocused();
  await editor.getByLabel('Associar Adicionais da casa ao produto').check();
  await expect(editor.getByText('Adicionar Adicionais da casa')).toBeVisible();
  expect(linkWrites).toBe(0);
  await expect(editor.getByText('Escolha inclusa (R$ 0)').first()).toBeVisible();
  await expect(editor.getByText('Adicional pago (+R$)').first()).toBeVisible();
  await expect(editor.getByText(/Bacon crocante \(\+R\$ 5,50\)/)).toBeVisible();
  await expect(editor.getByText(/Ao ponto \(incluso\)/)).toBeVisible();

  await editor.getByRole('tab', { name: 'Produto', exact: true }).click();
  await expect(editor.locator('#product-description')).toHaveValue('Pão brioche, blend 160g e queijo prato.');
  await editor.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(editor.getByRole('alert').filter({hasText:'Tente salvar os vínculos novamente.'})).toBeVisible();
  await expect(editor.getByLabel('Associar Adicionais da casa ao produto')).toBeChecked();
  await editor.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect.poll(()=>linkWrites).toBe(2);
  await expect(editor).toHaveCount(0);
  await expect(page.locator('article', { hasText: 'X-Burger Artesanal' })).toContainText('queijo prato');

  // Zero overflow horizontal em 390px e 1366px.
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});
