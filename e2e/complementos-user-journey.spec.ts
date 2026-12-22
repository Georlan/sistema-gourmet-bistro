import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, cashierConfig } from './fixtures/cashier';

test('dono abre Complementos pelo menu, cria, atribui, edita e confere após recarregar', async ({ page, context }) => {
  // Mesmo se alguma rota de fixture faltar, nenhuma chamada chega a um serviço real.
  await context.route('**/*', route => {
    const url = new URL(route.request().url());
    return url.hostname === '127.0.0.1' ? route.continue() : route.abort();
  });
  await mockCashierBackend(page);
  await seedCashierSession(page, { preserveNavigationOnReload: true });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, operation_profile: 'generic' } }));
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    categorias: [{ id: 'burger-cat', nome: 'Hambúrgueres' }],
    produtos: [{ id: 'smash', nome: 'Smash da Casa', preco: 27, categoria_id: 'burger-cat', ativo: true },
      { id: 'duplo', nome: 'Duplo Bacon', preco: 35, categoria_id: 'burger-cat', ativo: true }],
  } }));
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [] }));
  type Option = { id: string; nome: string; preco_adicional: number; ativo: boolean };
  type Group = { id: string; nome: string; produto_ids: string[]; opcoes: Option[] };
  const groups: Group[] = [];
  const writes: string[] = [];
  await page.route(/\/cardapio\/modificadores\/grupos(?:\/criacao-confirmada)?$/, route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: groups });
    expect(route.request().method()).toBe('POST');
    const body = route.request().postDataJSON();
    groups.push({ ...body, id: 'extras', opcoes: body.opcoes.map((option: Option, i: number) => ({ ...option, id: 'option-' + i })) });
    writes.push('criar');
    return route.fulfill({ status: 201, json: groups[0] });
  });
  await page.route('**/cardapio/modificadores/grupos/extras', route => {
    expect(route.request().method()).toBe('PUT');
    const body = route.request().postDataJSON();
    expect(body.opcoes[0].id).toBe('option-0');
    groups[0] = { ...groups[0], ...body };
    writes.push('editar');
    return route.fulfill({ json: groups[0] });
  });
  await page.route('**/cardapio/modificadores/grupos/extras/produtos', route => {
    expect(route.request().method()).toBe('PATCH');
    const body = route.request().postDataJSON();
    expect(body).toEqual({ produto_ids: ['smash'], produto_ids_anteriores: [] });
    groups[0].produto_ids = body.produto_ids;
    writes.push('atribuir');
    return route.fulfill({ json: {} });
  });
  await page.route('**/cardapio/modificadores/opcoes/option-0/disponibilidade', route => {
    expect(route.request().method()).toBe('PATCH');
    const option = groups[0].opcoes[0];
    const body = route.request().postDataJSON();
    expect(body.ativo_anterior).toBe(option.ativo);
    option.ativo = body.ativo;
    writes.push(body.ativo ? 'reativar' : 'pausar');
    return route.fulfill({ json: option });
  });
  await page.goto('/?view=caixa');
  const menu = page.locator('.cashier-sidebar:visible');
  const mobileMenu = page.getByRole('button', { name: 'Abrir menu principal' });
  await expect(menu.or(mobileMenu)).toBeVisible();
  if (!await menu.isVisible()) await mobileMenu.click();
  await menu.getByRole('button', { name: 'Cardápio', exact: true }).click();
  await page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Complementos', exact: true }).click();
  const list = page.getByRole('region', { name: 'Grupos de complementos' });
  const search = list.getByRole('searchbox', { name: 'Buscar grupo ou opção' });
  const row = list.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Adicionais do smash' }) });
  await expect(list.getByText('Nenhum grupo cadastrado')).toBeVisible();
  await list.getByRole('button', { name: 'Novo Grupo', exact: true }).click();
  const create = page.getByRole('dialog', { name: 'Novo Grupo de Complementos' });
  await create.getByLabel('Nome do Grupo').fill('Adicionais do smash');
  await create.getByLabel('Nome da opção 1').fill('Queijo extra');
  await create.locator('input[step="0.01"]').first().fill('3');
  await create.getByRole('button', { name: 'Criar Grupo', exact: true }).click();
  await expect(row.getByText('Sem vínculo', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Vincular produtos' }).click();
  const assign = page.getByRole('dialog', { name: 'Atribuir a produtos' });
  const target = assign.getByRole('checkbox', { name: /Smash da Casa/ });
  await expect(assign.getByRole('searchbox')).toBeFocused();
  await assign.getByRole('searchbox').fill('Smash');
  await target.check();
  await expect(assign.getByText('Adicionar · Smash da Casa')).toBeVisible();
  await assign.getByRole('button', { name: /Confirmar/ }).click();
  await expect(row.getByText(/1 produto · Smash da Casa/)).toBeVisible();
  await search.fill('QUEIJO');
  const options = row.getByRole('button', { name: 'Opções (1)' });
  await expect(options).toHaveAttribute('aria-expanded', 'true');
  await expect(row.getByText('+ R$ 3,00', { exact: true })).toBeVisible();
  await options.click();
  await expect(options).toHaveAttribute('aria-expanded', 'false');
  await options.click();
  const editOption = row.getByRole('button', { name: 'Editar opção Queijo extra' });
  await editOption.click();
  const edit = page.getByRole('dialog', { name: 'Editar Grupo de Complementos' });
  await expect(edit.getByLabel('Nome da opção 1')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editOption).toBeFocused();
  await editOption.click();

  await edit.getByLabel('Nome da opção 1').fill('Queijo cheddar');
  await edit.getByLabel('Preço da opção 1 em reais').fill('4.5');
  await edit.getByRole('button', { name: 'Atualizar Grupo' }).click();
  await expect(edit).toHaveCount(0);
  await search.fill('cheddar');
  await expect(options).toHaveAttribute('aria-expanded', 'true');
  await expect(row.getByRole('button', { name: 'Editar opção Queijo cheddar' })).toBeVisible();
  await expect(row.getByText('+ R$ 4,50', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Pausar Queijo cheddar' }).click();
  await expect(row.getByText('Pausado', { exact: true })).toBeVisible();
  await expect(row.getByText(/0\/1 disponíveis/)).toBeVisible();
  await page.reload();
  await expect(row.getByText(/1 produto · Smash da Casa/)).toBeVisible();
  await row.getByRole('button', { name: 'Opções (1)' }).click();
  await expect(row.getByText('+ R$ 4,50', { exact: true })).toBeVisible();
  await row.getByRole('button', { name: 'Reativar Queijo cheddar' }).click();
  await expect(row.getByText(/1\/1 disponíveis/)).toBeVisible();
  expect(writes).toEqual(['criar', 'atribuir', 'editar', 'pausar', 'reativar']);
});
