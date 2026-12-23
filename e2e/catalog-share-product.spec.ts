import { openCatalogMenuPicker } from './fixtures/catalogMenuPicker';
import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('the owner adds one existing product to the evening without duplicating or publishing', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
  });

  let shared = false;
  let saves = 0;
  let updated: Record<string, unknown> | null = null;
  let allowUnlink = false;
  const product = { id: 'pudim', nome: 'Pudim', categoria_id: 'doces', cardapio_id: 'almoco', preco: 12.5, ativo: true };
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    cardapio_ativo_id: 'almoco',
    cardapios_ativos_ids: ['almoco'],
    cardapios: [{ id: 'almoco', nome: 'Meio-Dia' }, { id: 'noite', nome: 'Noite' }],
    categorias: [{ id: 'doces', nome: 'Sobremesas' }],
    produtos: [{ ...product, cardapios_extras_ids: shared ? ['noite'] : [] }],
  } }));
  await page.route('**/produtos/pudim/cardapios/noite', route => {
    expect(route.request().method()).toBe('PUT');
    expect(route.request().postData()).toBeNull();
    saves++;
    if (saves === 1) return route.fulfill({ status: 503, json: { detail: 'Tente novamente.' } });
    shared = true;
    return route.fulfill({ json: { ...product, cardapios_extras_ids: ['noite'] } });
  });

  await page.route('**/produtos/pudim', route => {
    expect(route.request().method()).toBe('PUT');
    updated = route.request().postDataJSON();
    if (!allowUnlink) return route.fulfill({ status: 409, json: {
      detail: 'Este é o último produto à venda nos cardápios publicados. Inclua outro produto com preço antes de removê-lo.',
    } });
    shared = false;
    return route.fulfill({ json: { ...product, cardapios_extras_ids: [] } });
  });

  await page.goto('/?view=caixa');
  const menus = await openCatalogMenuPicker(page);
  const night = menus.getByRole('button', { name: /^Noite/ });
  await night.click();
  await page.getByRole('button', { name: 'Gerenciar cardápio' }).click();
  await page.getByRole('button', { name: 'Adicionar produto existente' }).click();
  const dialog = page.getByRole('dialog', { name: 'Adicionar a Noite' });
  await dialog.getByRole('textbox', { name: 'Buscar produto existente' }).fill('pud');
  await dialog.getByRole('radio', { name: 'Pudim' }).check();
  const add = dialog.getByRole('button', { name: 'Adicionar ao cardápio' });
  await add.click();
  await expect(dialog.getByRole('alert')).toHaveText('Tente novamente.');
  await expect(dialog.getByRole('radio', { name: 'Pudim' })).toBeChecked();
  await add.click();
  await expect(dialog).toBeHidden();
  await openCatalogMenuPicker(page);
  await expect(night).toHaveText(/Noite\s*1/);
  await expect(menus.getByRole('button', { name: /Meio-Dia.*Publicado/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByText('Pudim', { exact: true })).toHaveCount(1);
  expect(saves).toBe(2);

  await page.getByRole('button', { name: 'Editar Pudim', exact: true }).click();
  const editor = page.getByRole('dialog', { name: 'Editar produto' });
  await editor.getByRole('tab', { name: 'Venda', exact: true }).click();
  await expect(editor.getByRole('checkbox', { name: 'Meio-Dia' })).toBeChecked();
  await expect(editor.getByRole('checkbox', { name: 'Noite' })).toBeChecked();
  await editor.getByRole('checkbox', { name: 'Noite' }).uncheck();
  await editor.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect(editor.getByRole('alert')).toContainText('último produto à venda');
  await expect(editor.getByRole('group', { name: 'Disponível em' })).toBeFocused();
  allowUnlink = true;
  await editor.getByRole('button', { name: 'Salvar alterações' }).click();
  await expect.poll(() => updated).toMatchObject({ cardapio_id: 'almoco', cardapios_extras_ids: [], preco: 12.5 });
  await expect(editor).toBeHidden();
  await openCatalogMenuPicker(page);
  await expect(night).toHaveText(/Noite\s*0/);
});
