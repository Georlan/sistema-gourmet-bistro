import { test, expect } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, cashierConfig } from './fixtures/cashier';

test('catalog search, alphabetical daily choices, add and remove preserve a failed edit', async ({ page }, info) => {
  test.skip(!['desktop-1366', 'mobile-390', 'mobile-360'].includes(info.project.name));
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, operation_profile: 'marmitaria' } }));
  const groups = [
    { id: 'proteins', nome: 'Proteínas', tipo: 'opcional', min_selecoes: 0, max_selecoes: 2, produto_ids: [], opcoes: [
      { id: 'chicken', nome: 'Frango cozido', preco_adicional: 0, ativo: true },
      { id: 'beef', nome: 'Acém cozido', preco_adicional: 0, ativo: false },
      { id: 'rib', nome: 'Costela cozida', preco_adicional: 0, ativo: false },
    ] },
    { id: 'extras', nome: 'Adicionais pagos', grupo_origem_id: 'proteins', tipo: 'opcional', min_selecoes: 0, max_selecoes: 20, produto_ids: [], opcoes: [{ id: 'rib-extra', opcao_origem_id: 'rib', nome: 'Costela cozida adicional', preco_adicional: 7, ativo: false }] },
  ] as any[];
  let writes = 0;
  let createdGroups = 0;
  await page.route(/\/cardapio\/modificadores\/grupos(?:\/criacao-confirmada)?$/, route => {
    if (route.request().method() === 'POST') {
      const payload = route.request().postDataJSON();
      expect(payload.nome).toBe('Molhos');
      expect(payload.opcoes.map((option: any) => option.nome)).toEqual(['Molho caseiro']);
      createdGroups++;
      const group = { ...payload, id: 'sauces', opcoes: payload.opcoes.map((option: any) => ({ ...option, id: 'sauce' })) };
      groups.push(group);
      return route.fulfill({ status: 201, json: group });
    }
    return route.fulfill({ json: groups });
  });
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
  await page.route('**/cardapio/modificadores/grupos/proteins', route => {
    writes++;
    const payload = route.request().postDataJSON();
    if (writes === 1) {
      expect(Object.fromEntries(payload.opcoes_originais.map((option: any) => [option.id, option]))).toEqual({
        chicken: { id: 'chicken', nome: 'Frango cozido', preco_adicional: 0, ativo: true },
        beef: { id: 'beef', nome: 'Acém cozido', preco_adicional: 0, ativo: false },
        rib: { id: 'rib', nome: 'Costela cozida', preco_adicional: 0, ativo: false },
      });
    }
    expect(payload.opcoes.map((option: any) => option.nome)).toEqual(writes === 3 ? ['Peixe cozido', 'Acém cozido', 'Frango cozido', 'Porco cozido'] : ['Porco cozido', 'Acém cozido', 'Frango cozido']);
    expect(payload.opcoes.find((option: any) => option.nome === 'Acém cozido').id).toBe('beef');
    if (writes === 1) return route.fulfill({ status: 503, json: { detail: 'Falha temporária no cadastro.' } });
    groups[0].opcoes = payload.opcoes.map((option: any) => ({ ...option, id: option.id || (option.nome === 'Porco cozido' ? 'new-pork' : 'new-fish') }));
    groups[1].opcoes = [{ id: 'pork-extra', opcao_origem_id: 'new-pork', nome: 'Porco cozido adicional', preco_adicional: 5, ativo: true }];
    return route.fulfill({ json: groups[0] });
  });
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'complementos');
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Disponibilidade em lote', exact: true }).click();
  const proteins = page.getByRole('region', { name: 'Opções de Proteínas' });
  await expect(proteins).toBeVisible();
  expect(await proteins.getByRole('checkbox').evaluateAll(nodes => nodes.map(node => node.getAttribute('aria-label')))).toEqual(['Acém cozido — Proteínas', 'Costela cozida — Proteínas', 'Frango cozido — Proteínas']);
  await page.getByRole('navigation',{name:'Filtrar por grupo'}).getByRole('button',{name:/^Proteínas/}).click();
  await page.getByLabel('Buscar opção do cardápio diário').fill('acem');
  await expect(proteins.getByRole('checkbox')).toHaveCount(1);
  await page.getByRole('dialog', { name: 'Disponibilidade em lote' }).getByRole('button', { name: 'Fechar', exact: true }).click();
  const proteinGroup = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Proteínas', exact: true }) });
  await proteinGroup.getByRole('button', {name:'Vincular produtos'}).click();
  await expect(page.getByRole('dialog',{name:'Atribuir a produtos'})).toBeVisible();
  await page.getByRole('dialog',{name:'Atribuir a produtos'}).getByRole('button',{name:'Cancelar'}).click();
  await expect(proteinGroup.getByRole('button',{name:'Vincular produtos'})).toBeFocused();
  await proteinGroup.getByTitle('Editar', { exact: true }).click();
  await expect(page.getByPlaceholder('Nome da opção (ex: Bacon Crocante)')).toHaveCount(3);
  expect(await page.locator('#complement-group-form').evaluate(el=>el.scrollWidth-el.clientWidth)).toBeLessThanOrEqual(1);
  await expect(page.getByLabel('Sincronizar adicionais com')).not.toBeVisible();
  await page.getByLabel('Nome da nova opção').fill(' acem cozido ');
  await page.getByRole('button', { name: 'Adicionar à lista', exact: true }).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Essa opção já está na lista' })).toBeVisible();
  expect(writes).toBe(0);
  await page.getByLabel('Nome da nova opção').fill('');
  if (process.env.KOMA_ADD_SCREENSHOTS) {
    await page.locator('#complement-group-form').evaluate(form => { form.scrollTop = 0; });
    await page.screenshot({ path: `${process.env.KOMA_ADD_SCREENSHOTS}/complementos-novo-cadastro-${info.project.name}.png`, fullPage: true });
  }
  await page.getByLabel('Buscar opção neste grupo').fill('costela');
  const costela = page.getByPlaceholder('Nome da opção (ex: Bacon Crocante)');
  await expect(costela).toHaveCount(1);
  await expect(costela).toHaveValue('Costela cozida');
  await page.getByRole('button', { name: 'Remover opção', exact: true }).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Confirmar',exact:true}).click();
  expect(writes).toBe(0);
  await page.getByLabel('Nome da nova opção').fill('Porco cozido');
  await page.getByLabel('Nome da nova opção').press('Enter');
  await expect(page.getByLabel('Nome da nova opção')).toHaveValue('');
  expect(writes).toBe(0);
  await page.getByRole('button', { name: 'Atualizar Grupo', exact: true }).click();
  await expect(page.getByText('Falha temporária no cadastro.', { exact: true })).toBeVisible();
  await expect(page.getByPlaceholder('Nome da opção (ex: Bacon Crocante)').first()).toHaveValue('Porco cozido');
  await page.getByRole('button', { name: 'Atualizar Grupo', exact: true }).click();
  await page.getByRole('button', { name: 'Disponibilidade em lote', exact: true }).click();
  await expect(proteins.getByRole('checkbox', { name: 'Porco cozido — Proteínas' })).toBeVisible();
  await expect(page.getByRole('article', { name: 'Costela cozida adicional — Adicionais pagos' })).toHaveCount(0);
  expect(writes).toBe(2);
  await page.getByRole('dialog', { name: 'Disponibilidade em lote' }).getByRole('button', { name: 'Fechar', exact: true }).click();
  await proteinGroup.getByTitle('Editar', { exact: true }).click();
  await page.getByLabel('Nome da nova opção').fill('Peixe cozido');
  await page.getByRole('button', { name: 'Atualizar Grupo', exact: true }).click();
  await proteinGroup.getByRole('button', { name: 'Opções (4)' }).click();
  await expect(proteinGroup.getByText('Peixe cozido', { exact: true })).toBeVisible();
  expect(writes).toBe(3);
  await page.getByRole('button', { name: 'Novo Grupo', exact: true }).click();
  await page.getByLabel('Nome da nova opção').fill('Rascunho');
  await page.getByRole('button', { name: 'Cancelar', exact: true }).click();
  expect(createdGroups).toBe(0);
  await page.getByRole('button', { name: 'Novo Grupo', exact: true }).click();
  await expect(page.getByLabel('Nome da nova opção')).toHaveValue('');
  await page.getByPlaceholder('Ex: Queijos e Cremosos, Molhos, Ponto da Carne').fill('Molhos');
  await page.getByLabel('Nome da nova opção').fill('Molho caseiro');
  await page.getByRole('button', { name: 'Criar Grupo', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Molhos', exact: true })).toBeVisible();
  expect(createdGroups).toBe(1);
  if (process.env.KOMA_DAILY_SCREENSHOTS) {
    // Representative menu size from the reference screenshots; synthetic data only.
    const proteinNames = ['Acém cozido', 'Bisteca', 'Calabresa acebolada', 'Costela cozida', 'Costela suína cozida', 'Coxa e sobrecoxa assada', 'Fígado acebolado', 'Fígado de boi', 'Filé de frango acebolado', 'Filé de frango ao molho branco', 'Frango cozido', 'Linguiça', 'Ovo frito', 'Peixe cozido', 'Picadinho suíno cozido', 'Porco cozido', 'Porco trinchado', 'Suíno trinchado'];
    groups[0].opcoes = proteinNames.map((nome, index) => ({ id: `demo-protein-${index}`, nome, preco_adicional: 0, ativo: index % 3 !== 0 }));
    groups[1].opcoes = groups[0].opcoes.map((option: any) => ({ ...option, id: `${option.id}-extra`, opcao_origem_id: option.id, nome: `${option.nome} adicional`, preco_adicional: option.nome === 'Ovo frito' ? 2 : 5 }));
    groups.splice(2);
    groups.push({ id: 'sides', nome: 'Guarnições', tipo: 'opcional', min_selecoes: 0, max_selecoes: 20, produto_ids: [], opcoes: ['Arroz à grega', 'Arroz colorido', 'Arroz de leite', 'Arroz refogado', 'Baião', 'Cuscuz', 'Cuscuz temperado', 'Farofa', 'Feijão de corda', 'Feijoada', 'Macarrão', 'Purê'].map((nome, index) => ({ id: `side-${index}`, nome, ativo: index % 3 !== 0, preco_adicional: 0 })) });
    groups.push({ id: 'salads', nome: 'Saladas', tipo: 'opcional', min_selecoes: 0, max_selecoes: 20, produto_ids: [], opcoes: ['Batata doce', 'Salada tropical', 'Salada verde', 'Verdura de maionese', 'Vinagrete'].map((nome, index) => ({ id: `salad-${index}`, nome, ativo: index > 0, preco_adicional: 0 })) });
    await page.reload();
  await page.getByRole('button', { name: 'Disponibilidade em lote', exact: true }).click();
    await expect(page.getByRole('checkbox')).toHaveCount(35);
    await expect(page.getByRole('article')).toHaveCount(18);
    const boxes = await page.getByRole('checkbox').evaluateAll(nodes=>nodes.slice(0,2).map(n=>({x:n.getBoundingClientRect().x,y:n.getBoundingClientRect().y})));
    expect(boxes[1].x).toBeGreaterThan(boxes[0].x);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(await page.evaluate(()=>innerWidth));
    await page.screenshot({ path: `${process.env.KOMA_DAILY_SCREENSHOTS}/complementos-compactos-${info.project.name}.png`, fullPage: false });
    await page.getByRole('dialog', { name: 'Disponibilidade em lote' }).getByRole('button', { name: 'Fechar', exact: true }).click();
    await page.screenshot({ path: `${process.env.KOMA_DAILY_SCREENSHOTS}/complementos-grupos-${info.project.name}.png`, fullPage: false });
  }
});


test('marmitaria permite cadastrar sabor obrigatório vinculado somente à bebida', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, operation_profile: 'marmitaria' } }));
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: { categorias: [{ id: 'drinks', nome: 'Bebidas' }], produtos: [{ id: 'drink', nome: 'Pitchulinha', preco: 1, ativo: true, somente_promocao: true, categoria_id: 'drinks' }] } }));
  const groups: any[] = [];
  await page.route(/\/cardapio\/modificadores\/grupos(?:\/criacao-confirmada)?$/, route => {
    if (route.request().method() === 'POST') {
      const payload = route.request().postDataJSON();
      expect(payload).toMatchObject({ nome: 'Sabor da Pitchulinha', tipo: 'obrigatorio', min_selecoes: 1, max_selecoes: 1, produto_ids: ['drink'], categoria_ids: [], grupo_origem_id: null });
      expect(payload.opcoes.map((o: any) => o.nome).sort()).toEqual(['Guaraná', 'Laranja', 'Pepsi']);
      expect(payload.opcoes.every((o: any) => o.preco_adicional === 0 && o.ativo)).toBe(true);
      groups.push({ ...payload, id: 'flavors' });
      return route.fulfill({ status: 201, json: groups[0] });
    }
    return route.fulfill({ json: groups });
  });
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
  await page.addInitScript(() => { sessionStorage.setItem('koma_active_tab', 'cardapio'); sessionStorage.setItem('koma_active_subtab', 'complementos'); });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Novo Grupo', exact: true }).click();
  await expect(page.getByLabel('Mínimo de seleções do grupo')).not.toBeVisible();
  await page.getByRole('button', { name: 'Limites de seleção' }).click();
  await page.getByPlaceholder('Ex: Queijos e Cremosos, Molhos, Ponto da Carne').fill('Sabor da Pitchulinha');
  await page.getByLabel('Tipo de seleção do grupo').selectOption('obrigatorio');
  await page.getByLabel('Mínimo de seleções do grupo').fill('1');
  await page.getByLabel('Máximo de seleções do grupo').fill('1');
  await page.getByText('Vincular produtos (0)',{exact:true}).click();
  await page.getByRole('button', { name: 'Pitchulinha', exact: true }).click();
  for (const flavor of ['Pepsi', 'Guaraná', 'Laranja']) {
    await page.getByLabel('Nome da nova opção').fill(flavor);
    await page.getByRole('button', { name: 'Adicionar à lista', exact: true }).click();
  }
  await page.getByRole('button', { name: 'Criar Grupo', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Sabor da Pitchulinha', exact: true })).toBeVisible();
  expect(groups).toHaveLength(1);
});

test('o dono diferencia escolhas incluídas de adicionais pagos sem mexer em regras avançadas', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'complementos');
  });
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: { ...cashierConfig, operation_profile: 'generic' },
  }));
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
  const groups: any[] = [];
  const saved: any[] = [];
  await page.route(/\/cardapio\/modificadores\/grupos(?:\/criacao-confirmada)?$/, route => {
    if (route.request().method() === 'POST') {
      const payload = route.request().postDataJSON();
      saved.push(payload);
      const created = { ...payload, id: `group-${saved.length}`, opcoes: payload.opcoes.map((item: any, i: number) => ({ ...item, id: `option-${saved.length}-${i}` })) };
      groups.push(created);
      return route.fulfill({ status: 201, json: created });
    }
    return route.fulfill({ json: groups });
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Novo Grupo', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Novo Grupo de Complementos' });
  await expect(dialog.getByLabel('Mínimo de seleções do grupo')).not.toBeVisible();
  await dialog.getByLabel('Nome do Grupo').fill('Ponto da carne');
  await dialog.getByRole('button', { name: 'Obrigatória · escolha uma' }).click();
  await dialog.getByLabel('Nome da opção 1').fill('Mal passado');
  await dialog.getByRole('button', { name: 'Criar Grupo' }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).toMatchObject({
    tipo: 'obrigatorio',
    min_selecoes: 1,
    max_selecoes: 1,
    validar_limites_no_pedido: true,
    opcoes: [{ nome: 'Mal passado', preco_adicional: 0, ativo: true }],
  });
  await expect(page.getByText('Escolhas incluídas no preço · Seleção obrigatória', { exact: true })).toBeVisible();

  await page.getByRole('button', { name: 'Novo Grupo', exact: true }).click();
  await dialog.getByLabel('Nome do Grupo').fill('Extras do hambúrguer');
  await dialog.getByLabel('Nome da opção 1').fill('Bacon extra');
  await dialog.locator('input[step="0.01"]').first().fill('2');
  await dialog.getByRole('button', { name: 'Criar Grupo' }).click();
  await expect.poll(() => saved.length).toBe(2);
  expect(saved[1]).toMatchObject({
    tipo: 'opcional',
    min_selecoes: 0,
    max_selecoes: 1,
    opcoes: [{ nome: 'Bacon extra', preco_adicional: 2, ativo: true }],
  });
  await expect(page.getByText('Adicionais pagos · Seleção opcional', { exact: true })).toBeVisible();
});

test('busca sem resultado não confunde com catálogo vazio e pode ser limpa', async ({ page }, info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'complementos');
  });
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, operation_profile: 'generic' } }));
  const groups = [{ id: 'sauces', nome: 'Molhos', tipo: 'opcional', min_selecoes: 0, max_selecoes: 2, produto_ids: [], opcoes: [
    { id: 'bbq', nome: 'Barbecue', preco_adicional: 0, ativo: true },
  ] }];
  let writes = 0;
  await page.route(/\/cardapio\/modificadores\/grupos(?:\/criacao-confirmada)?$/, route => {
    if (route.request().method() !== 'GET') writes++;
    return route.fulfill({ json: groups });
  });
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
  await page.goto('/?view=caixa');
  const search = page.getByRole('searchbox', { name: 'Buscar grupo ou opção' });
  const group = page.getByRole('heading', { name: 'Molhos', exact: true });
  await expect(group).toBeVisible();
  await search.fill('Barbecue');
  await expect(group).toBeVisible();
  await search.fill('sem correspondência');
  await expect(page.getByText('Nenhum resultado', { exact: true })).toBeVisible();
  await expect(page.getByText('Nenhum grupo cadastrado', { exact: true })).toHaveCount(0);
  if (process.env.KOMA_ADD_SCREENSHOTS) {
    await page.screenshot({ path: info.outputPath('Complementos-busca.png'), animations: 'disabled' });
  }
  await page.getByRole('button', { name: 'Limpar busca', exact: true }).click();
  await expect(search).toHaveValue('');
  await expect(search).toBeFocused();
  await expect(group).toBeVisible();
  expect(writes).toBe(0);
  groups.length = 0;
  await page.reload();
  await expect(page.getByText('Nenhum grupo cadastrado', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Limpar busca', exact: true })).toHaveCount(0);
});

test('revisar limites de um grupo genérico antigo ativa a validação sem mudar cadastros por engano', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'complementos');
  });
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: { ...cashierConfig, operation_profile: 'generic' },
  }));
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
  let group = {
    id: 'legacy-group', nome: 'Molhos do lanche', tipo: 'opcional',
    min_selecoes: 0, max_selecoes: 1, validar_limites_no_pedido: false,
    produto_ids: [], categoria_ids: [], opcoes: [{ id: 'legacy-molho', nome: 'Alho', ativo: true, preco_adicional: 0 }],
  };
  const saved: Array<Record<string, unknown>> = [];
  await page.route(/\/cardapio\/modificadores\/grupos(?:\/criacao-confirmada)?$/, route => route.fulfill({ json: [group] }));
  await page.route('**/cardapio/modificadores/grupos/legacy-group', route => {
    expect(route.request().method()).toBe('PUT');
    const payload = route.request().postDataJSON();
    saved.push(payload);
    group = { ...group, ...payload };
    return route.fulfill({ json: group });
  });
  await page.goto('/?view=caixa');
  const dialog = page.getByRole('dialog', { name: 'Editar Grupo de Complementos' });

  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await dialog.getByLabel('Nome do Grupo').fill('Molhos da casa');
  await dialog.getByRole('button', { name: 'Atualizar Grupo' }).click();
  await expect.poll(() => saved.length).toBe(1);
  expect(saved[0]).not.toHaveProperty('validar_limites_no_pedido');
  await expect(dialog).toHaveCount(0);

  await page.getByRole('button', { name: 'Editar', exact: true }).click();
  await dialog.getByRole('button', { name: 'Obrigatória · escolha uma' }).click();
  await expect(dialog.getByRole('status').filter({ hasText: 'O pedido vai validar os novos limites deste grupo.' }))
    .toContainText('opções distintas, sem repetir a mesma opção');
  await dialog.getByRole('button', { name: 'Atualizar Grupo' }).click();
  await expect.poll(() => saved.length).toBe(2);
  expect(saved[1]).toMatchObject({
    tipo: 'obrigatorio', min_selecoes: 1, max_selecoes: 1, validar_limites_no_pedido: true,
  });
  await expect(dialog).toHaveCount(0);
});
