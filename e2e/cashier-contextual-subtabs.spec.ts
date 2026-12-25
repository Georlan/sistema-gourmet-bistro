import { expect,test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend,seedCashierSession } from './fixtures/cashier';

const areas=[
  ['operacao','Pedidos'],['financeiro','Caixa'],['cardapio','Cardápio'],
  ['cardapio_digital','Cardápio online'],['estoque','Estoque & compras'],
  ['clientes','Relacionamento'],['relatorios','Relatórios'],['impressao_salao','Configurações'],
] as const;
async function open(page:import('@playwright/test').Page, theme:'dark'|'light'){
  await mockCashierBackend(page);await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//,s=>s.onMessage(()=>{}));
  await page.addInitScript(t=>{localStorage.setItem('@koma:theme',t);sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');},theme);
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();
}
async function capture(page:import('@playwright/test').Page,name:string){
  const dir=process.env.KOMA_CONTEXTUAL_SCREENSHOTS;
  if(dir){await mkdir(dir,{recursive:true});await page.screenshot({path:`${dir}/${name}.png`,animations:'disabled'});}
}
for(const theme of ['dark','light'] as const){
  test(`desktop espelha subabas contextuais e não cria seta de Configurações — ${theme}`,async({page})=>{
    await page.setViewportSize({width:1366,height:768});await open(page,theme);
    const sidebar=page.locator('.cashier-sidebar:visible');
    const horizontal=page.locator('.cashier-subnav');
    await expect(sidebar.locator('.cashier-nav-children')).toHaveCount(0);
    await capture(page,`${theme}-desktop-antes`);
    for(const [id,label] of areas){
      const parent=sidebar.locator(`[data-navigation-id="${id}"]`);
      await parent.focus();await parent.press('Enter');
      await expect(parent).toHaveAttribute('aria-current','page');
      await expect(parent).toHaveAttribute('aria-expanded','true');
      const vertical=sidebar.getByRole('group',{name:`Subabas de ${label}`});
      await expect(vertical).toBeVisible();
      await expect(sidebar.locator('.cashier-nav-children')).toHaveCount(1);
      const hIds=await horizontal.locator('.cashier-subnav__button').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-navigation-id')));
      const vIds=await vertical.locator('button').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-navigation-child-id')));
      expect(vIds,label).toEqual(hIds);
      const selected=await horizontal.locator('[aria-current=page]').getAttribute('data-navigation-id');
      await expect(vertical.locator('[aria-current=page]')).toHaveAttribute('data-navigation-child-id',selected!);
      await expect(sidebar.getByRole('button',{name:/subabas de Configurações/i})).toHaveCount(0);
      await expect(sidebar.locator('.cashier-settings-expand')).toHaveCount(0);
      if(id==='operacao'||id==='impressao_salao'){
        await parent.focus();await page.keyboard.press('Tab');
        await expect(vertical.locator('button:not(:disabled)').first()).toBeFocused();
      }
      if(id==='cardapio'){
        await vertical.getByRole('button',{name:'Complementos',exact:true}).click();
        await expect(horizontal.getByRole('button',{name:'Complementos',exact:true})).toHaveAttribute('aria-current','page');
        await horizontal.getByRole('button',{name:'Preparo e impressão',exact:true}).click();
        await expect(vertical.getByRole('button',{name:'Preparo e impressão',exact:true})).toHaveAttribute('aria-current','page');
      }
      if(id==='operacao'||id==='cardapio'||id==='impressao_salao')await capture(page,`${theme}-desktop-${id}`);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
    }
    const settings=sidebar.getByRole('group',{name:'Subabas de Configurações'});
    const last=settings.getByRole('button',{name:'Entregadores',exact:true});
    await last.focus();await expect(last).toBeFocused();await last.press('Enter');
    await expect(horizontal.getByRole('button',{name:'Entregadores',exact:true})).toHaveAttribute('aria-current','page');
    await expect(sidebar.locator('.cashier-sidebar__footer')).toBeInViewport();
    await sidebar.getByRole('button',{name:'Recolher menu'}).click();
    await expect(sidebar.locator('.cashier-nav-children')).toHaveCount(0);
    await expect(sidebar.locator('[data-navigation-id=impressao_salao]')).toHaveAttribute('aria-current','page');
    await sidebar.getByRole('button',{name:'Expandir menu'}).click();
    await expect(settings.getByRole('button',{name:'Entregadores',exact:true})).toHaveAttribute('aria-current','page');
    await expect(page.locator('#btn-caixa-conversas-drawer')).toBeVisible();
  });
  test(`mobile abre a área direta, sem subabas verticais — ${theme}`,async({page})=>{
    await open(page,theme);
    for(const width of [360,390]){
      await page.setViewportSize({width,height:844});
      for(const [id,label] of areas){
        await page.getByRole('button',{name:'Abrir menu principal'}).click();
        const sidebar=page.locator('.cashier-sidebar:visible');
        await expect(sidebar.locator('.cashier-nav-children')).toHaveCount(0);
        await expect(sidebar.locator('.cashier-settings-expand')).toHaveCount(0);
        await sidebar.locator(`[data-navigation-id="${id}"]`).click();
        await expect(page.locator('#mobile-caixa-sidebar')).toBeHidden();
        await expect(page.locator('.cashier-subnav [aria-current=page]'),label).toHaveCount(1);
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      }
      await page.getByRole('button',{name:'Abrir menu principal'}).click();
      await capture(page,`${theme}-mobile-${width}`);
      await page.getByRole('button',{name:'Fechar menu'}).click();
    }
  });
}
