import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, cashierConfig } from './fixtures/cashier';

for (const slow of ['grupos','categorias-hierarquia']) {
  test('Açaí aguarda as duas leituras e recupera falha em '+slow,async({page},info)=>{
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.addInitScript(()=>{
      sessionStorage.setItem('koma_active_tab','cardapio');
      sessionStorage.setItem('koma_active_subtab','complementos');
    });
    await page.route('**/caixa/configuracoes',r=>r.fulfill({json:{...cashierConfig,operation_profile:'acai'}}));
    let release!:()=>void;
    const gate=new Promise<void>(resolve=>{release=resolve});
    const reads=new Set<string>();
    let failed=false;
    const group={id:'g',nome:'Coberturas',tipo:'opcional',min_selecoes:0,max_selecoes:2,produto_ids:[],opcoes:[{id:'o',nome:'Granola',preco_adicional:0,ativo:true}]};
    for(const name of ['grupos','categorias-hierarquia']){
      await page.route('**/cardapio/modificadores/'+name,async route=>{
        expect(route.request().method()).toBe('GET');
        reads.add(name);
        if(name===slow&&!failed){
          await gate;
          failed=true;
          return route.fulfill({status:503,json:{}});
        }
        return route.fulfill({json:name==='grupos'?[group]:[]});
      });
    }
    const start=Date.now();
    await page.goto('/?view=caixa');
    await expect.poll(()=>reads.size,{timeout:20000}).toBe(2);
    const create=page.getByRole('button',{name:'Novo Grupo',exact:true});
    await expect(create).toBeDisabled();
    const heading=page.getByRole('heading',{name:'Coberturas'});
    await expect(heading).toHaveCount(0);
    release();
    await page.getByRole('button',{name:'Tentar novamente',exact:true}).click();
    await expect(heading).toBeVisible();
    await expect(create).toBeEnabled();
    console.log(info.project.name,slow,'abertura com retentativa',Date.now()-start);
    await page.getByLabel('Buscar grupo ou opção').fill('GRÁNOLA');
    await expect(heading).toBeVisible();
    await page.getByTitle('Editar',{exact:true}).click();
    await expect(page.getByLabel('Máximo de seleções do grupo')).toHaveValue('2');
    await page.keyboard.press('Escape');
    await expect(page.getByTitle('Editar',{exact:true})).toBeFocused();
  });
}
