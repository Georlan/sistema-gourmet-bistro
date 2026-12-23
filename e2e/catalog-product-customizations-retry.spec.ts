import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('retoma a associação após falha de leitura sem perder o rascunho', async ({ page }, info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });
  const inherited = {
    id: 'grupo-categoria', nome: 'Escolha o molho', tipo: 'obrigatorio', min_selecoes: 1,
    max_selecoes: 1, produto_ids: [], categoria_ids: ['cat-pratos'],
    opcoes: [{ id: 'molho', nome: 'Molho da casa', preco_adicional: 0, ativo: true }],
  };
  const extra = {
    id: 'grupo-pagos', nome: 'Adicionais pagos', tipo: 'opcional', min_selecoes: 0,
    max_selecoes: 2, produto_ids: [], categoria_ids: [],
    opcoes: [{ id: 'bacon', nome: 'Bacon extra', preco_adicional: 2, ativo: true }],
  };
  await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({ json: [inherited, extra] }));
  let reads = 0;
  let writes = 0;
  await page.route('**/produtos/101/personalizacoes', route => {
    if (route.request().method() === 'PUT') {
      writes += 1;
      expect(route.request().postDataJSON()).toEqual({
        grupo_ids: [extra.id],
        grupos_diretos_anteriores: [],
      });
      return route.fulfill({ json: { grupos_diretos: [extra.id], grupos_herdados: [inherited.id] } });
    }
    reads += 1;
    if (reads === 1) return route.fulfill({ status: 503, json: { detail: 'Indisponível por um instante.' } });
    return route.fulfill({ json: { grupos_diretos: [], grupos_herdados: [inherited.id] } });
  });
  await page.route('**/produtos/101', route => {
    const edited = route.request().postDataJSON();
    expect(edited.nome).toBe('Risoto feito na hora');
    return route.fulfill({ json: { id: '101', ...edited } });
  });

  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Editar Risoto da casa', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Editar produto' });
  const name = editor.getByLabel('Nome do produto');
  await name.fill('Risoto feito na hora');
  const tab = editor.getByRole('tab', { name: 'Adicionais', exact: true });
  await tab.click();
  await expect(editor.getByRole('alert')).toContainText('Não foi possível carregar as personalizações.');
  const retry = editor.getByRole('button', { name: 'Tentar carregar novamente' });
  if (process.env.KOMA_FIRST_USE_CAPTURE) await page.screenshot({
    path: process.env.KOMA_FIRST_USE_CAPTURE + '-repetir-' + info.project.name + '.png', animations: 'disabled',
  });
  await retry.click();
  await expect(tab).toBeFocused();
  const inheritedChoice = editor.getByRole('checkbox', { name: 'Associar Escolha o molho ao produto' });
  await expect(inheritedChoice).toBeChecked();
  await expect(inheritedChoice).toBeDisabled();
  expect(reads).toBe(2);
  expect(writes).toBe(0);
  const picker = editor.getByRole('button', { name: 'Vincular grupo' });
  if (await picker.count()) await picker.click();
  await editor.getByRole('searchbox', { name: 'Filtrar grupos de opções' }).fill('bácon');
  await editor.getByRole('checkbox', { name: 'Associar Adicionais pagos ao produto' }).check();
  await editor.getByRole('tab', { name: 'Produto', exact: true }).click();
  await expect(name).toHaveValue('Risoto feito na hora');
  expect(writes).toBe(0);

  await editor.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await expect.poll(() => writes).toBe(1);
  await expect(editor).toHaveCount(0);
});
