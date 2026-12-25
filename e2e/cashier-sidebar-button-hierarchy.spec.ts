import { expect,test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend,seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark','light'] as const) {
  test(`Chrome lateral usa uma gramática e só um destino dominante — ${theme}`, async ({page},info) => {
    test.skip(!['desktop-1366','mobile-360','mobile-390'].includes(info.project.name));
    const desktop=info.project.name==='desktop-1366';
    await mockCashierBackend(page); await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//,socket=>socket.onMessage(()=>{}));
    await page.route('**/api/online-orders/control',route=>route.fulfill({json:{paused:false,counts:{active:0},level:'normal'}}));
    await page.addInitScript(theme=>{
      localStorage.setItem('@koma:theme',theme);
      sessionStorage.setItem('koma_active_tab','financeiro');
      sessionStorage.setItem('koma_active_subtab','turno_atual');
    },theme);
    await page.goto('/?view=caixa');
    if(!desktop) await page.getByRole('button',{name:'Abrir menu principal'}).click();
    const sidebar=page.locator('.cashier-sidebar:visible');
    const header=sidebar.locator('.cashier-sidebar__header');
    const toggle=header.locator('.cashier-sidebar__utility-button');
    const search=header.getByRole('button',{name:'Buscar tela ou função'});
    const online=sidebar.locator('.cashier-sidebar__footer #online-orders-emergency-trigger');
    const shift=header.getByRole('button',{name:/Turno atual: Caixa Aberto/});
    const parent=sidebar.locator('[data-navigation-id=financeiro]');
    await expect(parent).toHaveAttribute('aria-current','page');
    await expect(online).toHaveAttribute('data-availability-status','aberta');
    await expect(shift).toBeVisible();
    const capture=async(name:string)=>{
      // Check final paint and hit geometry, never a frame of the opening animation.
      await page.mouse.move(0,0);
      await expect.poll(()=>sidebar.evaluate(el=>{
        const style=getComputedStyle(el);
        return style.transform==='none' && Number(style.opacity)===1;
      })).toBe(true);
      const dir=process.env.KOMA_BUTTON_SCREENSHOTS;if(!dir)return;
      await mkdir(dir,{recursive:true});
      await page.screenshot({path:`${dir}/${info.project.name}-${theme}-${name}.png`,animations:'disabled'});
    };
    await capture('expandido');
    if(desktop){
      await toggle.click(); await expect(toggle).toHaveAccessibleName('Expandir menu'); await page.waitForTimeout(250);
      await capture('rail');
      await expect(parent).toHaveCSS('background-color','rgb(131, 227, 198)');
      await toggle.press('Enter'); await expect(toggle).toHaveAccessibleName('Recolher menu'); await page.waitForTimeout(250);
    }
    const utilityPaint=async()=>Promise.all([toggle,search].map(control=>control.evaluate(el=>{
      const s=getComputedStyle(el);return {bg:s.backgroundColor,border:s.borderColor,radius:s.borderRadius};
    })));
    const [a,b]=await utilityPaint();
    expect(a).toEqual(b);
    expect(a.border).toBe('rgba(0, 0, 0, 0)');
    expect(a.bg).toBe('rgba(0, 0, 0, 0)');
    const statusPaint=await Promise.all([online,shift].map(control=>control.evaluate(el=>{
      const s=getComputedStyle(el),small=getComputedStyle(el.querySelector('small')!),strong=getComputedStyle(el.querySelector('strong')!);
      return {bg:s.backgroundColor,border:s.borderColor,radius:s.borderRadius,label:small.fontSize,weight:small.fontWeight,transform:small.textTransform,value:strong.fontSize};
    })));
    expect(statusPaint[0]).toEqual(statusPaint[1]);
    expect(statusPaint[0].bg).toBe('rgba(0, 0, 0, 0)');
    await expect(online.locator('strong')).toHaveCSS('color',await shift.locator('strong').evaluate(el=>getComputedStyle(el).color));
    if(desktop){
      const child=sidebar.getByRole('group',{name:'Subabas de Caixa'}).locator('[aria-current=page]');
      await expect(child).toHaveCSS('background-color','rgb(131, 227, 198)');
      await expect(parent).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      await expect(parent.locator('.cashier-marker')).toHaveCSS('background-color','rgb(131, 227, 198)');
      await parent.focus();await page.keyboard.press('Tab');await expect(child).toBeFocused();
      await expect(child).toHaveCSS('outline-style','solid');
    }else{
      await expect(parent).toHaveCSS('background-color','rgb(131, 227, 198)');
      await expect(sidebar.locator('.cashier-context-children')).toHaveCount(0);
      // DOM CSS pixels avoid CDP matrix rounding (e.g. 43.999987 for 44px).
      for(const control of [toggle,search,online,shift,parent]) {
        await expect.poll(()=>control.evaluate(el=>Math.round(el.getBoundingClientRect().height*1000)/1000)).toBeGreaterThanOrEqual(44);
      }
    }
    await search.hover();
    await expect.poll(async()=>(await utilityPaint())[1].bg).not.toBe(b.bg);
    await search.focus();await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog',{name:'Buscar no Kôma'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog',{name:'Buscar no Kôma'})).toHaveCount(0);
  });
}
