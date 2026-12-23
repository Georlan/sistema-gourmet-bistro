import { openCatalogMenuPicker } from './fixtures/catalogMenuPicker';
import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const canPublish of [false, true]) {
  test(`publicação ${canPublish ? 'confirma a troca válida' : 'preserva o cardápio em caso de rejeição'}`, async ({ page }) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.addInitScript(() => {
      sessionStorage.setItem('koma_active_tab', 'cardapio');
      sessionStorage.setItem('koma_active_subtab', 'produtos');
    });
    let active = 'almoco';
    let posts = 0;
    await page.route('**/produtos/catalogo', route => route.fulfill({json:{
      cardapio_ativo_id:active, cardapios_ativos_ids:[active], cardapio_ativo_nome:active === 'almoco' ? 'Meio-Dia' : 'Noite',
      cardapios:[
        {id:'almoco',nome:'Meio-Dia',identificador:'almoco',ordem_exibicao:1},
        {id:'noite',nome:'Noite',identificador:'noite',ordem_exibicao:2},
      ],
      categorias:[{id:'refeicoes',nome:'Refeições'}],
      produtos:[
        {id:'almoco',nome:'Almoço',categoria_id:'refeicoes',cardapio_id:'almoco',preco:20,ativo:true},
        {id:'canja',nome:'Canja',categoria_id:'refeicoes',cardapio_id:'noite',preco:canPublish ? 15 : 0,ativo:true},
        {id:'sopa',nome:'Sopa de costela',categoria_id:'refeicoes',cardapio_id:'noite',preco:0,ativo:true},
        {id:'arroz',nome:'Arroz branco',categoria_id:'refeicoes',cardapio_id:'noite',preco:0,ativo:false},
      ],
    }}));
    await page.route('**/produtos/menus/ativos', route => {
      expect(route.request().method()).toBe('PUT');
      expect(route.request().postDataJSON()).toEqual({ ids: ['noite'], expected_active_ids: ['almoco'] });
      posts++;
      if (!canPublish) return route.fulfill({status:409,json:{detail:'Ative pelo menos um produto com preço antes de publicar. O cardápio atual não foi alterado.'}});
      active = 'noite';
      return route.fulfill({json:{cardapios_ativos_ids:['noite']}});
    });

    await page.goto('/?view=caixa');
    const menus = await openCatalogMenuPicker(page);
    await expect(menus.getByRole('button', {name:/Meio-Dia.*Publicado/})).toBeVisible();
    await menus.getByRole('button', {name:/^Noite/}).click();
    await page.getByRole('button', {name:'Gerenciar cardápio'}).click();
    await page.getByRole('button', {name:'Publicar só Noite'}).click();
    const dialog = page.getByRole('alertdialog', {name:'Publicar Noite?'});
    await expect(dialog).toContainText('Noite vai substituir Meio-Dia.');
    await expect(dialog).toContainText(canPublish ? '1 produto avulso à venda.' : 'Nenhum produto avulso ativo com preço.');
    await expect(dialog).toContainText('Sopa de costela');
    await expect(dialog).not.toContainText('Arroz branco');
    await dialog.getByRole('button', {name:'Cancelar'}).click();
    expect(posts).toBe(0);
    await page.getByRole('button', {name:'Gerenciar cardápio'}).click();
    await page.getByRole('button', {name:'Publicar só Noite'}).click();
    await dialog.getByRole('button', {name:'Confirmar publicação'}).click();
    await expect.poll(()=>posts).toBe(1);
    if (!canPublish) {
      await expect(page.getByText('Ative pelo menos um produto com preço antes de publicar. O cardápio atual não foi alterado.')).toBeVisible();
    }
    await openCatalogMenuPicker(page);
    if (canPublish) {
      await expect(menus.getByRole('button', {name:/Noite.*Publicado/})).toBeVisible();
    } else {
      await expect(menus.getByRole('button', {name:/Meio-Dia.*Publicado/})).toBeVisible();
    }
  });
}
