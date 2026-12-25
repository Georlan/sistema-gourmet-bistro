import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark','light'] as const) {
  test(`Configurações segue o ritmo das áreas no menu móvel — ${theme}`,async({page})=>{
    await mockCashierBackend(page);
    await seedCashierSession(page,{preserveNavigationOnReload:true});
    await page.routeWebSocket(/\/ws\//,s=>s.onMessage(()=>{}));
    await page.route('**/caixa/turno/atual', r=>r.fulfill({json:null}));
    await page.route('**/caixa/turno-atual/resumo', r=>r.fulfill({json:null}));
    await page.route('**/api/online-orders/control',r=>r.fulfill({json:{paused:true,counts:{active:0},level:'paused'}}));
    await page.addInitScript(t=>{localStorage.setItem('@koma:theme',t);sessionStorage.setItem('koma_active_tab','relatorios');sessionStorage.setItem('koma_active_subtab','visao_geral');},theme);
    const dir=process.env.KOMA_CONFIG_SPACING_SCREENSHOTS;
    if(dir)await mkdir(dir,{recursive:true});
    for (const viewport of [{width:360,height:626},{width:390,height:700},{width:390,height:844},{width:1366,height:768}]) {
      await page.setViewportSize(viewport);
      await page.goto('/?view=caixa');
      const desktop=viewport.width>=1024;
      if(!desktop)await page.getByRole('button',{name:'Abrir menu principal'}).click();
      const sidebar=page.locator('.cashier-sidebar:visible');
      await expect(sidebar.locator('[data-navigation-id=relatorios]')).toHaveAttribute('aria-current','page');
      await expect(sidebar.locator('.cashier-sidebar__header')).toHaveAttribute('data-shift-state','closed');
      const config=sidebar.locator('[data-navigation-id=impressao_salao]');
      await config.scrollIntoViewIfNeeded();
      if(dir)await page.screenshot({path:`${dir}/${theme}-${viewport.width}x${viewport.height}-menu.png`,animations:'disabled'});
      const geometry=await sidebar.evaluate(el=>{
        const boxes=Array.from(el.querySelectorAll<HTMLElement>('.cashier-nav-item[data-navigation-id]')).map(node=>({id:node.dataset.navigationId!,...(()=>{const b=node.getBoundingClientRect();return {top:b.top,bottom:b.bottom,height:b.height};})()}));
        const i=boxes.findIndex(b=>b.id==='impressao_salao');
        const gaps=boxes.slice(1,i).map((box,j)=>box.top-boxes[j].bottom).sort((a,b)=>a-b);
        return {configGap:boxes[i].top-boxes[i-1].bottom,regularGap:gaps[Math.floor(gaps.length/2)],height:boxes[i].height};
      });
      console.log(theme,viewport,geometry);
      if(!desktop) {
        expect(Math.abs(geometry.configGap-geometry.regularGap)).toBeLessThanOrEqual(2);
        expect(geometry.height).toBeGreaterThanOrEqual(44);
        await expect(sidebar.getByRole('button',{name:'Abrir subabas de Configurações'})).toHaveCount(0);
      } else {
        await expect(sidebar.getByRole('button',{name:'Abrir subabas de Configurações'})).toHaveCount(0);
      }
      await config.click();
      if(desktop) await expect(sidebar.getByRole('group',{name:'Subabas de Configurações'})).toBeVisible();
      const subnav=page.getByRole('navigation',{name:'Telas desta área'});
      await expect(subnav.getByRole('button',{name:'Mesas',exact:true})).toHaveAttribute('aria-current','page');
      await expect(subnav.getByRole('button',{name:'Entregadores',exact:true})).toBeAttached();
      await expect(subnav.getByRole('button',{name:'Geral',exact:true})).toHaveCount(0);
      await expect(subnav.getByRole('button',{name:'Equipe',exact:true})).toHaveCount(0);
      expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
      if(dir)await page.screenshot({path:`${dir}/${theme}-${viewport.width}x${viewport.height}-config.png`,animations:'disabled'});
    }
  });
}

for (const theme of ['dark','light'] as const) {
  test(`Configurações desktop não salta e subabas têm contraste — ${theme}`,async({page})=>{
    await page.setViewportSize({width:1366,height:768});
    await mockCashierBackend(page); await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//,s=>s.onMessage(()=>{}));
    await page.addInitScript(t=>{localStorage.setItem('@koma:theme',t);sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');},theme);
    await page.goto('/?view=caixa');
    const sidebar=page.locator('.cashier-sidebar:visible');
    const content=sidebar.locator('.cashier-sidebar__content');
    const config=sidebar.locator('[data-navigation-id=impressao_salao]');
    const report=sidebar.locator('[data-navigation-id=relatorios]');
    const footer=sidebar.locator('.cashier-sidebar__footer');
    await expect(config).toBeVisible();
    const gap=async()=> (await config.boundingBox())!.y-((await report.boundingBox())!.y+(await report.boundingBox())!.height);
    const before=await gap();const footerY=(await footer.boundingBox())!.y;
    const dir=process.env.KOMA_CONFIG_SPACING_SCREENSHOTS;
    if(dir){await mkdir(dir,{recursive:true});await page.screenshot({path:`${dir}/${theme}-desktop-collapsed.png`,animations:'disabled'});}
    await expect(sidebar.getByRole('button',{name:'Abrir subabas de Configurações'})).toHaveCount(0);
    await config.click();
    const children=sidebar.getByRole('group',{name:'Subabas de Configurações'});
    await expect(children).toBeVisible();
    await content.evaluate(el=>el.scrollTop=0);
    const expanded=await gap();
    const mesas=children.getByRole('button',{name:'Atendimento',exact:true});
    const contrast=()=>mesas.evaluate(el=>{
      const rgb=(value:string)=>(value.match(/[\d.]+/g)??[]).slice(0,3).map(Number);
      const l=(c:number[])=>c.map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
      const style=getComputedStyle(el), a=l(rgb(style.color)),b=l(rgb(style.backgroundColor));
      return {ratio:(Math.max(a,b)+.05)/(Math.min(a,b)+.05),fg:style.color,bg:style.backgroundColor};
    });
    await mesas.hover();
    await expect.poll(()=>mesas.evaluate(el=>getComputedStyle(el).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
    const hovered=await contrast();
    if(dir)await page.screenshot({path:`${dir}/${theme}-desktop-hover.png`,animations:'disabled'});
    await mesas.click();
    await expect(mesas).toHaveAttribute('aria-current','page');
    const active=await contrast();
    console.log(theme,{before,expanded,hovered,active,footerY,afterFooter:(await footer.boundingBox())!.y});
    expect.soft(before).toBeLessThanOrEqual(10);
    expect.soft(Math.abs(expanded-before)).toBeLessThanOrEqual(2);
    expect.soft(hovered.ratio).toBeGreaterThanOrEqual(4.5);
    expect.soft(active.ratio).toBeGreaterThanOrEqual(4.5);
    expect.soft(Math.abs((await footer.boundingBox())!.y-footerY)).toBeLessThanOrEqual(2);
    await expect(page.getByRole('navigation',{name:'Telas desta área'}).getByRole('button',{name:'Atendimento',exact:true})).toHaveAttribute('aria-current','page');
    if(dir)await page.screenshot({path:`${dir}/${theme}-desktop-active.png`,animations:'disabled'});
  });
}
