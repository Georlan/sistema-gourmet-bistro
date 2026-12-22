import { expect, test, type Page } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const products = [
  { id: 'bread', nome: 'Pão de Queijo', preco: 5, categoria_id: 'snacks', ativo: true },
  { id: 'acai', nome: 'Açaí da Casa', preco: 18, categoria_id: 'snacks', ativo: false },
  { id: 'burger', nome: 'Hambúrguer Duplo', preco: 26, categoria_id: 'snacks', ativo: true },
];
const sauces = {
  id: 'sauces', nome: 'Molhos da casa', tipo: 'opcional', min_selecoes: 0, max_selecoes: 2,
  produto_ids: ['burger'],
  opcoes: [
    { id: 'mocha', nome: 'Pimenta dedo-de-moça', preco_adicional: 0, ativo: true },
    { id: 'lemon', nome: 'Limão siciliano', preco_adicional: 2, ativo: false },
  ],
};
const extras = {
  ...sauces, id: 'extras', nome: 'Escolhas extras', produto_ids: ['bread'],
  opcoes: [{ id: 'cheese', nome: 'Queijo extra', preco_adicional: 1, ativo: true }],
};

async function setup(page: Page) {
  await page.context().route('**/*', route => new URL(route.request().url()).hostname === '127.0.0.1'
    ? route.continue() : route.abort());
  await mockCashierBackend(page);
  await seedCashierSession(page, { preserveNavigationOnReload: true });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, operation_profile: 'generic' } }));
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    categorias: [{ id: 'snacks', nome: 'Lanches' }], produtos: products,
  } }));
  await page.route('**/cardapio/modificadores/categorias-hierarquia', route => route.fulfill({ json: [{ id: 'snacks', nome: 'Lanches' }] }));
  await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({ json: [sauces, extras] }));
  await page.goto('/?view=caixa');
  const desktopNav = page.locator('.cashier-sidebar:visible');
  const mobileNav = page.getByRole('button', { name: 'Abrir menu principal' });
  await expect(desktopNav.or(mobileNav)).toBeVisible();
  if (!await desktopNav.isVisible()) await mobileNav.click();
  await desktopNav.getByRole('button', { name: 'Cardápio', exact: true }).click();
  await page.getByRole('navigation', { name: 'Telas desta área' }).getByRole('button', { name: 'Complementos', exact: true }).click();
  const section = page.getByRole('region', { name: 'Grupos de complementos' });
  await expect(section.getByRole('heading', { name: sauces.nome })).toBeVisible();
  return section;
}

test('busca de grupo e editor acham opção com ou sem acento e sem depender de espaços exatos', async ({ page }, info) => {
  const section = await setup(page);
  const search = section.getByRole('searchbox', { name: 'Buscar grupo ou opção' });
  const row = section.getByRole('listitem').filter({ has: page.getByRole('heading', { name: sauces.nome }) });
  for (const query of ['limao siciliano', '  LIMÃO   SICILIANO  ']) {
    await search.fill(query);
    await expect(row.getByRole('button', { name: 'Editar opção Limão siciliano' })).toBeVisible();
    await expect(row.getByText('Pausado', { exact: true })).toBeVisible();
    await expect(section.getByRole('heading', { name: extras.nome })).toHaveCount(0);
  }
  await row.getByRole('button', { name: 'Editar', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Editar Grupo de Complementos' });
  const optionSearch = editor.getByLabel('Buscar opção neste grupo');
  await optionSearch.fill('  LIMAO   SICILIANO  ');
  const option = editor.getByLabel('Nome da opção 1');
  await expect(option).toHaveValue('Limão siciliano');
  await expect(editor.getByLabel('Nome da opção 2')).toHaveCount(0);
  await option.fill('Cítrico da casa');
  await expect(option).toHaveValue('Cítrico da casa');
  await expect(option).toBeFocused();
  await optionSearch.fill('chá verde');
  await expect(editor.getByText('Nenhuma opção encontrada.', { exact: true })).toBeVisible();
  if (process.env.KOMA_QA08_EVIDENCE) await editor.screenshot({ path: info.outputPath('opcao-sem-resultado.png'), animations: 'disabled' });
  await optionSearch.fill('');
  await expect(editor.getByLabel('Nome da opção 1')).toHaveValue('Cítrico da casa');
  await expect(editor.getByLabel('Nome da opção 2')).toHaveValue('Pimenta dedo-de-moça');
});

test('vincular indica marcas fora da busca e preserva a seleção entre filtros e grupos', async ({ page }, info) => {
  const section = await setup(page);
  const writes: Array<Record<string, unknown>> = [];
  await page.route('**/cardapio/modificadores/grupos/sauces/produtos', route => {
    expect(route.request().method()).toBe('PATCH');
    writes.push(route.request().postDataJSON());
    return route.fulfill({ json: {} });
  });
  const row = (group: typeof sauces) => section.getByRole('listitem').filter({ has: page.getByRole('heading', { name: group.nome }) });
  await row(sauces).getByRole('button', { name: 'Vincular produtos' }).click();
  const modal = page.getByRole('dialog', { name: 'Atribuir a produtos' });
  const search = modal.getByRole('searchbox');
  await expect(search).toBeFocused();
  await search.fill('pao de queijo');
  await expect(modal.getByRole('checkbox', { name: /Pão de Queijo/ })).toBeVisible();
  await expect(modal.getByRole('checkbox', { name: /Hambúrguer Duplo/ })).toHaveCount(0);
  await modal.getByRole('checkbox', { name: /Pão de Queijo/ }).check();
  await search.fill('AÇAÍ DA CASA');
  const paused = modal.getByRole('checkbox', { name: /Açaí da Casa.*Pausado/ });
  await expect(paused).toBeVisible();
  await expect(modal.getByText('2 vínculos marcados fora da busca.', { exact: true })).toBeVisible();
  await paused.check();
  await search.fill('produto sem resultado');
  await expect(modal.getByText('Nenhum produto encontrado.', { exact: true })).toBeVisible();
  await expect(modal.getByText('3 vínculos marcados fora da busca.', { exact: true })).toBeVisible();
  if (process.env.KOMA_QA08_EVIDENCE) await modal.screenshot({ path: info.outputPath('selecoes-preservadas.png'), animations: 'disabled' });
  await search.fill('hamburguer');
  await expect(modal.getByRole('checkbox', { name: /Hambúrguer Duplo/ })).toBeChecked();
  await expect(modal.getByText('2 vínculos marcados fora da busca.', { exact: true })).toBeVisible();
  await modal.getByRole('button', { name: 'Confirmar (2)' }).click();
  await expect(modal).toHaveCount(0);
  await expect(row(sauces).getByRole('button', { name: 'Vincular produtos' })).toBeFocused();
  expect(writes).toEqual([{ produto_ids: ['burger', 'bread', 'acai'], produto_ids_anteriores: ['burger'] }]);
  await row(extras).getByRole('button', { name: 'Vincular produtos' }).click();
  await expect(modal.getByRole('checkbox', { name: /Pão de Queijo/ })).toBeChecked();
  await expect(modal.getByRole('checkbox', { name: /Hambúrguer Duplo/ })).not.toBeChecked();
  await expect(modal.getByRole('button', { name: 'Confirmar (0)' })).toBeDisabled();
  expect(writes).toHaveLength(1);
});


for (const theme of ['light', 'dark']) {
  test(`edição concorrente preserva a configuração salva e o rascunho em ${theme}`, async ({ page }) => {
    await page.addInitScript(theme => localStorage.setItem('@koma:theme', theme), theme);
    const section = await setup(page);
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    let saved = { ...sauces };
    await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({ json: [saved, extras] }));
    const writes: any[] = [];
    await page.route('**/cardapio/modificadores/grupos/sauces', route => {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      expect(payload.configuracao_original.nome).toBe(writes.length === 1 ? sauces.nome : 'Molhos revistos');
      expect(payload.configuracao_original.max_selecoes).toBe(writes.length === 1 ? 2 : 1);
      if (writes.length === 1) return route.fulfill({ status: 409, json: {
        detail: 'O grupo mudou em outro acesso. Feche e reabra o cadastro antes de salvar.',
      } });
      saved = { ...saved, ...payload };
      return route.fulfill({ json: saved });
    });
    const row = (name: string) => section.getByRole('listitem').filter({ has: page.getByRole('heading', { name, exact: true }) });
    const opener = row(sauces.nome).getByRole('button', { name: 'Editar', exact: true });
    await opener.click();
    const editor = page.getByRole('dialog', { name: 'Editar Grupo de Complementos' });
    const name = editor.getByPlaceholder('Ex: Queijos e Cremosos, Molhos, Ponto da Carne');
    await expect(name).toBeFocused();
    await name.fill('Rascunho local');
    saved = { ...sauces, nome: 'Molhos revistos', max_selecoes: 1 };
    await editor.getByRole('button', { name: 'Atualizar Grupo', exact: true }).click();
    await expect(page.getByText('O grupo mudou em outro acesso. Feche e reabra o cadastro antes de salvar.', { exact: true })).toBeVisible();
    await expect(name).toHaveValue('Rascunho local');
    expect(saved.nome).toBe('Molhos revistos');
    expect(saved.max_selecoes).toBe(1);
    expect(await editor.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
    await name.press('Escape');
    await expect(editor).toHaveCount(0);
    await expect(opener).toBeFocused();
    await page.reload();
    await row(saved.nome).getByRole('button', { name: 'Editar', exact: true }).click();
    await expect(name).toHaveValue(saved.nome);
    await name.fill('Molhos conferidos');
    await editor.getByRole('button', { name: 'Atualizar Grupo', exact: true }).click();
    await expect(editor).toHaveCount(0);
    await expect(row('Molhos conferidos')).toBeVisible();
    expect(writes).toHaveLength(2);
    expect(saved.max_selecoes).toBe(1);
  });
}
