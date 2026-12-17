import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, cashierConfig } from './fixtures/cashier';

for (const theme of ['dark','light']) test('Cuscuz, vínculos e cancelamento ' + theme, async ({page}, info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(mode => {
    localStorage.setItem('koma_theme',mode);
    sessionStorage.setItem('koma_active_tab','cardapio');
    sessionStorage.setItem('koma_active_subtab','complementos');
  },theme);
  await page.route('**/caixa/configuracoes',r=>r.fulfill({json:{...cashierConfig,operation_profile:'marmitaria'}}));
  const produtos = ['P','G'].map((size,i)=>({id:'sku-'+size,nome:'Cuscuz '+size,preco:10+i*5,ativo:true,categoria_id:'cat'}));
  await page.route('**/produtos/catalogo',r=>r.fulfill({json:{produtos,categorias:[{id:'cat',nome:'Pratos'}]}}));
  const group = {id:'g',nome:'Recheios',min_selecoes:0,max_selecoes:3,tipo:'opcional',produto_ids:['sku-P'],produto_ids_herdados:['sku-P'],opcoes:['Ovo','Frango','Carne','Queijo'].map(nome=>({id:nome,nome,preco_adicional:0,ativo:true}))};
  await page.route('**/cardapio/modificadores/grupos',r=>r.fulfill({json:[group]}));
  await page.route('**/cardapio/modificadores/categorias-hierarquia',r=>r.fulfill({json:[{id:'cat',nome:'Pratos'}]}));
  await page.goto('/?view=caixa');
  await page.getByRole('button',{name:'Cadastros',exact:true}).click();
  const heading=page.getByRole('heading',{name:'Recheios',exact:true});
  await expect(heading).toBeVisible();
  console.log(info.project.name,theme,(await heading.boundingBox())?.y);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  let writes=0;
  await page.route('**/grupos/g/produtos',async r=>{
    writes++;
    expect(r.request().postDataJSON()).toEqual({produto_ids:['sku-P','sku-G'],produto_ids_anteriores:['sku-P']});
    if(writes===1) return r.fulfill({status:503,json:{detail:'Falha temporária'}});
    return r.fulfill({json:{}});
  });
  const open=page.getByRole('button',{name:'Atribuir a produtos'});
  await open.click();
  const dialog=page.getByRole('dialog',{name:'Atribuir a produtos'});
  await expect(dialog.getByRole('checkbox',{name:/Cuscuz P/})).toBeChecked();
  const small = dialog.getByRole('checkbox',{name:/Cuscuz P/});
  await small.uncheck();
  await expect(dialog.getByText('Remover vínculo direto · Cuscuz P (continua recebendo pela categoria ou família)')).toBeVisible();
  if (theme === 'dark' && process.env.KOMA_FIRST_USE_CAPTURE) await page.screenshot({
    path: process.env.KOMA_FIRST_USE_CAPTURE + '-atribuir-' + info.project.name + '.png', animations: 'disabled',
  });
  expect(writes).toBe(0);
  await small.check();
  const search = dialog.getByRole('searchbox',{name:'Buscar produto ou variação'});
  await search.fill('Prátos Cuscuz G');
  await expect(dialog.getByRole('checkbox',{name:/Cuscuz G/})).toBeVisible();
  await expect(small).toHaveCount(0);
  await search.clear();
  await dialog.getByRole('button',{name:'Cancelar'}).click();
  await expect(open).toBeFocused();
  expect(writes).toBe(0);
  await open.click();
  const large=dialog.getByRole('checkbox',{name:/Cuscuz G/});
  await large.check();
  await expect(dialog.getByText('Adicionar · Cuscuz G')).toBeVisible();
  const confirm=dialog.getByRole('button',{name:/Confirmar/});
  await confirm.click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await expect(large).toBeChecked();
  await confirm.evaluate(b=>{(b as HTMLButtonElement).click();(b as HTMLButtonElement).click()});
  await expect(dialog).toHaveCount(0);
  await expect(page.getByText('Cuscuz G, Cuscuz P')).toBeVisible();
  expect(writes).toBe(2);
});

test('revisão não grava nem substitui ao abrir reutilização', async ({page})=>{
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(()=>{
    sessionStorage.setItem('koma_active_tab','cardapio');
    sessionStorage.setItem('koma_active_subtab','complementos');
  });
  let writes=0;
  const group={id:'g',nome:'Molhos',tipo:'opcional',min_selecoes:0,max_selecoes:1,validar_limites_no_pedido:true,produto_ids:[],opcoes:[{id:'o',nome:'Alho',ativo:true,preco_adicional:0}]};
  await page.route('**/caixa/configuracoes',r=>r.fulfill({json:{...cashierConfig,operation_profile:'generic'}}));
  await page.route('**/cardapio/modificadores/categorias-hierarquia',r=>r.fulfill({json:[]}));
  await page.route('**/cardapio/modificadores/grupos',r=>{
    if(r.request().method()==='GET') return r.fulfill({json:[group]});
    writes++;
    return r.fulfill({json:{...group,id:'new'}});
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button',{name:'Novo Grupo',exact:true}).click();
  const draft=page.getByRole('dialog',{name:'Novo Grupo de Complementos'});
  await draft.getByLabel('Nome do Grupo').fill(' Mólhos ');
  await draft.getByLabel('Nome da opção 1').fill('Alho');
  await draft.getByRole('button',{name:'Criar Grupo'}).click();
  const review=page.getByRole('dialog',{name:'Revisar grupos'});
  await expect(review.getByText(/Igual para revisar/)).toBeVisible();
  await review.getByText('Ver',{exact:true}).click();
  await expect(review.getByText(/Alho/)).toBeVisible();
  await review.getByText('Reutilizar',{exact:true}).click();
  await page.getByRole('dialog',{name:'Atribuir a produtos'}).getByText('Cancelar').click();
  await expect(draft.getByLabel('Nome da opção 1')).toHaveValue('Alho');
  expect(writes).toBe(0);
  await draft.getByRole('button',{name:'Criar Grupo'}).click();
  await review.getByText('Criar mesmo assim').click();
  await expect(draft).toHaveCount(0);
  expect(writes).toBe(1);
});
