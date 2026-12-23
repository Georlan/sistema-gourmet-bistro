import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { publicMenuPayload } from './fixtures/menu-parity';

const groups = [
  {id:'r', nome:'Recheios', min_selecoes:1,max_selecoes:3,tipo:'obrigatorio',modo_selecao:'tipos',recomendado:true,
    opcoes:['Ovo','Frango','Carne','Queijo'].map(nome=>({id:nome,grupo_id:'r',nome,ativo:true,preco_adicional:0}))},
  {id:'s',nome:'Finalização',min_selecoes:0,max_selecoes:1,tipo:'opcional',modo_selecao:'tipos',recomendado:true,
    opcoes:['Vinagrete','Molho'].map((nome,i)=>({id:nome,grupo_id:'s',nome,ativo:true,preco_adicional:2*i}))},
];
const produtos=['P','G'].map((size,i)=>({id:'cus-'+size,nome:'Cuscuz '+size,ativo:true,preco:10+5*i,categoria_id:'food',grupos_modificadores:groups}));
const catalog={produtos,categorias:[{id:'food',nome:'Pratos'}]};

test('Caixa respeita limites e valor adicional do Cuscuz G',async({page})=>{
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(()=>{
    sessionStorage.setItem('koma_active_tab','operacao');
    sessionStorage.setItem('koma_active_subtab','balcao');
  });
  await page.route('**/produtos/catalogo',r=>r.fulfill({json:catalog}));
  await page.goto('/?view=caixa');
  await page.getByRole('button',{name:'Escolher opções de Cuscuz G'}).click();
  const dialog=page.getByTestId('cashier-pdv-config-dialog');
  const add=dialog.getByRole('button',{name:'Adicionar ao pedido'});
  await expect(add).toBeDisabled();
  for(const name of ['Ovo','Frango','Carne']) await dialog.getByLabel('Selecionar '+name,{exact:true}).click();
  await expect(dialog.getByLabel('Selecionar Queijo')).toBeDisabled();
  await dialog.getByLabel('Selecionar Molho',{exact:true}).click();
  await add.click();
  if((page.viewportSize()?.width||0)<1280) await page.getByRole('button',{name:/Carrinho \(1\)/}).click();
  await expect(page.locator('.cashier-pdv-cart__total')).toContainText('17,00');
});

test('Cardápio digital respeita limites e valor adicional do Cuscuz P',async({page})=>{
  await page.routeWebSocket('**/ws/cliente**',()=>{});
  await page.route('http://127.0.0.1:8000/**',r=>r.fulfill({json:r.request().url().includes('/public')?{...publicMenuPayload,...catalog}:[]}));
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');
  await page.locator('#product-card-cus-P').click();
  const dialog=page.locator('#product-details-modal');
  const add=dialog.locator('#btn-add-to-cart-action');
  await add.click();
  await expect(dialog).toBeVisible();
  for(const name of ['Ovo','Frango','Carne']) await dialog.getByLabel('Selecionar '+name,{exact:true}).check();
  await expect(dialog.getByLabel('Selecionar Queijo')).toBeDisabled();
  await expect(add).toContainText('10,00');
  await dialog.getByLabel('Selecionar Molho',{exact:true}).check();
  await expect(add).toContainText('12,00');
  await add.click();
  await expect(dialog).toBeHidden();
});
