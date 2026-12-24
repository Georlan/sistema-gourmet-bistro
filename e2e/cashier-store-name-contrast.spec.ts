import { test, expect } from '@playwright/test';
import { mockCashierBackend, seedCashierSession, cashierConfig } from './fixtures/cashier';

const name='Restaurante Sintético de Nome Completo';
for(const theme of ['dark','light'] as const) {
  test(`nome da loja na lateral permanece legível — ${theme}`,async({page})=>{
    await mockCashierBackend(page); await seedCashierSession(page);
    await page.route('**/caixa/configuracoes',r=>r.fulfill({json:{...cashierConfig,nome:name}}));
    await page.routeWebSocket(/\/ws\//,s=>s.onMessage(()=>{}));
    await page.addInitScript(t=>localStorage.setItem('@koma:theme',t),theme);
    for(const width of [360,1366]){
      await page.setViewportSize({width,height:768});
      await page.goto('/?view=caixa');
      if(width<1024)await page.getByRole('button',{name:'Abrir menu principal'}).click();
      const sidebar=page.locator('.cashier-sidebar:visible');
      const label=sidebar.locator('.cashier-sidebar__status-block > span[title]');
      await expect(label).toHaveText(name);
      await expect(label).toHaveAttribute('title',name);
      const paint=await label.evaluate(el=>{
        const rgb=(v:string)=>(v.match(/[\d.]+/g)??[]).slice(0,3).map(Number), lum=(c:number[])=>c.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
        const fg=getComputedStyle(el).color,bg=getComputedStyle(el.closest('.cashier-sidebar__header')!).backgroundColor;
        const a=lum(rgb(fg)),b=lum(rgb(bg));
        return {fg,bg,ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05)};
      });
      console.log(theme,width,paint);expect(paint.ratio).toBeGreaterThanOrEqual(4.5);
    }
  });
}
