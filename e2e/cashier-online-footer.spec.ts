import { expect,test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend,seedCashierSession } from './fixtures/cashier';

for (const theme of ['dark','light'] as const) for (const paused of [false,true]) {
  test(`Cardápio online no rodapé sem duplicidade — ${theme}, ${paused?'pausada':'aberta'}`,async({page},info)=>{
    test.skip(!['desktop-1366','mobile-360','mobile-390'].includes(info.project.name));
    const desktop=info.project.name==='desktop-1366';
    await mockCashierBackend(page); await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//,socket=>socket.onMessage(()=>{}));
    let writes=0;
    await page.route('**/api/online-orders/control',route=>{
      if(route.request().method()!=='GET')writes++;
      return route.fulfill({json:{paused,counts:{active:0},level:paused?'paused':'normal'}});
    });
    if(paused){
      await page.route('**/caixa/turno/atual',route=>route.fulfill({json:null}));
      await page.route('**/caixa/turno-atual/resumo',route=>route.fulfill({json:null}));
    }
    await page.addInitScript(theme=>{
      localStorage.setItem('@koma:theme',theme);
      sessionStorage.setItem('koma_active_tab','inicio');
      sessionStorage.setItem('koma_active_subtab','resumo');
    },theme);
    await page.goto('/?view=caixa');
    if(!desktop)await page.getByRole('button',{name:'Abrir menu principal'}).click();
    const sidebar=page.locator('.cashier-sidebar:visible');
    const header=sidebar.locator('.cashier-sidebar__header');
    const footer=sidebar.locator('.cashier-sidebar__footer');
    const menu=sidebar.locator('#online-orders-emergency-trigger');
    await expect(menu).toHaveAttribute('data-availability-status',paused?'pausada':'aberta');
    const capture=async(name:string)=>{
      await page.mouse.move(0,0);
      await expect.poll(()=>sidebar.evaluate(el=>{const s=getComputedStyle(el);return s.transform==='none'&&Number(s.opacity)===1;})).toBe(true);
      const dir=process.env.KOMA_ONLINE_FOOTER_SCREENSHOTS;if(!dir)return;
      await mkdir(dir,{recursive:true});
      await page.screenshot({path:`${dir}/${info.project.name}-${theme}-${paused?'paused':'open'}-${name}.png`,animations:'disabled'});
    };
    await capture('antes-scroll');
    await expect(header.locator('#online-orders-emergency-trigger')).toHaveCount(0);
    await expect(footer.locator('#online-orders-emergency-trigger')).toHaveCount(1);
    await expect(sidebar.locator('#online-orders-emergency-trigger')).toHaveCount(1);
    const help=footer.getByRole('button',{name:'Abrir ajuda e feedback'});
    expect(await menu.evaluate(el=>el.nextElementSibling?.getAttribute('aria-label'))).toBe('Abrir ajuda e feedback');
    await expect(header).toHaveCSS('background-color',paused?'rgb(75, 34, 43)':'rgb(13, 29, 23)');
    await expect(footer).toHaveCSS('background-color','rgb(11, 62, 50)');
    await expect(sidebar.locator('[data-navigation-id=cardapio_digital]')).toHaveAccessibleDescription(paused?/pausada/i:/aberta/i);
    const account=footer.getByRole('button',{name:'Abrir conta e preferências'});
    await menu.scrollIntoViewIfNeeded();await account.scrollIntoViewIfNeeded();
    await expect(menu).toBeInViewport();await expect(help).toBeInViewport();await expect(account).toBeInViewport();
    const state=paused?'Pausada':'Aberta';
    await expect(menu).toHaveAccessibleName(`Cardápio online: ${state}. Ir para Horários e pedidos`);
    await expect(menu.locator('.cashier-online-status__value')).toHaveText(state);
    const paint=await menu.evaluate(el=>{
      const lum=(rgb:string)=>rgb.match(/[\d.]+/g)!.slice(0,3).map(Number).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((s,v,i)=>s+v*[.2126,.7152,.0722][i],0);
      const footer=el.closest('.cashier-sidebar__footer')!;
      const background=lum(getComputedStyle(footer).backgroundColor);
      const ratios=Array.from(el.querySelectorAll('small,strong')).map(node=>{const fg=lum(getComputedStyle(node).color);return (Math.max(fg,background)+.05)/(Math.min(fg,background)+.05);});
      return {minContrast:Math.min(...ratios),overlap:footer.getBoundingClientRect().top<footer.previousElementSibling!.getBoundingClientRect().bottom-1};
    });
    expect(paint.minContrast).toBeGreaterThanOrEqual(4.5);
    expect(paint.overlap).toBe(false);
    if(!desktop)await expect.poll(()=>menu.evaluate(el=>Math.round(el.getBoundingClientRect().height*1000)/1000)).toBeGreaterThanOrEqual(44);
    await capture('rodape');
    if(desktop){
      await sidebar.getByRole('button',{name:'Recolher menu'}).click();await page.waitForTimeout(250);
      await expect(menu.locator('.cashier-store-dot')).toBeVisible();
      await expect(menu.getByText(state,{exact:true})).toBeHidden();
      await capture('rail');
      await menu.hover();await expect(page.getByRole('tooltip')).toContainText(state);
    }
    await menu.focus();await expect(menu).toBeFocused();await menu.press('Enter');
    await expect(page.locator('#online-menu-availability-control')).toBeVisible();
    await expect(page.getByTestId('online-availability-badge')).toHaveText(state);
    expect(writes).toBe(0);
    if(!paused){
      await page.locator('#online-menu-pause-toggle').click();
      await expect(page.getByRole('dialog',{name:'Pausar cardápio online'})).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog',{name:'Pausar cardápio online'})).toHaveCount(0);
    }
    expect(writes).toBe(0);
  });
}
