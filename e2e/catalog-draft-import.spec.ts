import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('previews a paused import and saves only after confirmation', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    cardapio_ativo_id: 'dia', cardapios_ativos_ids: ['dia'],
    cardapios: [{ id: 'dia', nome: 'Dia' }, { id: 'noite', nome: 'Noite' }],
    categorias: [{ id: 'doces', nome: 'Doces' }], produtos: [],
  } }));
  let previews = 0;
  let applies = 0;
  await page.route('**/produtos/importar/rascunho', route => {
    const request = route.request().postDataJSON();
    expect(request.cardapio_id).toBe('noite');
    expect(request.products.map((item: { nome: string }) => item.nome)).toEqual(['Pudim', 'Sopa']);
    expect(request.products[1].preco).toBeNull();
    const plan = {
      cardapio: { nome: 'Noite', publicado: false }, confirmacao: 'a'.repeat(64),
      itens: [
        { id: 'pudim', nome: 'Pudim', acao: 'revisar_existente', preco_pendente: false },
        { id: 'sopa', nome: 'Sopa', acao: 'criar_pausado', preco_pendente: true },
      ],
    };
    if (!request.confirmacao) { previews++; return route.fulfill({ json: plan }); }
    applies++;
    expect(request.confirmacao).toBe(plan.confirmacao);
    return route.fulfill({ json: { ...plan, produtos_criados_ids: ['sopa'] } });
  });
  await page.goto('/?view=caixa');
  await page.getByRole('group', { name: 'Cardápio em edição' }).getByRole('button', { name: /^Noite/ }).click();
  const more = page.getByRole('button', { name: /Mais ações/ });
  if (await more.isVisible() && await more.getAttribute('aria-expanded') === 'false') await more.click();
  await page.getByRole('button', { name: 'Importar em massa', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Importar cardápio em massa' });
  await dialog.locator('textarea').fill('Nome;Preço;Categoria\nPudim;12;Doces\nSopa;;Caldos');
  await dialog.getByRole('button', { name: 'Estruturar prévia' }).click();
  await dialog.getByRole('button', { name: 'Preparar rascunho' }).click();
  await expect(dialog.getByRole('heading', { name: 'Rascunho para Noite' })).toBeVisible();
  await expect(dialog.getByText('Já existe: não será alterado')).toBeVisible();
  await expect(dialog.getByText('Novo • preço pendente')).toBeVisible();
  expect(previews).toBe(1);
  expect(applies).toBe(0);
  await dialog.getByRole('button', { name: 'Salvar itens pausados' }).click();
  await expect(dialog.getByText('1 produto salvo como rascunho')).toBeVisible();
  expect(applies).toBe(1);
});
