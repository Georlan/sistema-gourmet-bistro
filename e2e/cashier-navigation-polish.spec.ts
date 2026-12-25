import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { mkdir } from 'node:fs/promises';

const sizes = [320, 360, 390, 1366];
const areas = [
  ['operacao','pedidos'], ['cardapio','produtos'], ['cardapio','categorias'],
  ['cardapio_digital','cardapio_perfil'], ['clientes','oportunidades'],
  ['impressao_salao','mesas'], ['relatorios','visao_geral'], ['financeiro','turno_atual'],
] as const;
async function start(page: import('@playwright/test').Page, theme: 'light'|'dark', closed = false) {
  await mockCashierBackend(page);
  await seedCashierSession(page, {preserveNavigationOnReload:true});
  await page.routeWebSocket(/\/ws\//, s => s.onMessage(()=>{}));
  await page.route('**/api/caixa/conversas/unread-count', r=>r.fulfill({json:{total_unread:7}}));
  await page.route('**/api/online-orders/control', r=>r.fulfill({json:{paused:true,counts:{active:0},level:'paused'}}));
  if (closed) {
    await page.route('**/caixa/turno/atual',r=>r.fulfill({json:null}));
    await page.route('**/caixa/turno-atual/resumo',r=>r.fulfill({json:null}));
  }
  await page.addInitScript(t=>localStorage.setItem('@koma:theme',t),theme);
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();
}
async function area(page: import('@playwright/test').Page, tab: string, subtab: string) {
  await page.evaluate(([t,s])=>{sessionStorage.setItem('koma_active_tab',t);sessionStorage.setItem('koma_active_subtab',s);},[tab,subtab]);
  await page.reload();
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await expect(page.locator('.cashier-subnav__button[aria-current=page]')).toHaveCount(1);
}
async function capture(page: import('@playwright/test').Page, name: string) {
  const dir=process.env.KOMA_NAV_POLISH_SCREENSHOTS;
  if(dir){await mkdir(dir,{recursive:true}); await page.screenshot({path:`${dir}/${name}.png`,animations:'disabled'});}
}
for(const theme of ['dark','light'] as const) {
  test(`navegação única, chat persistente e título legível — ${theme}`, async ({page})=>{
    test.setTimeout(120_000); await start(page,theme);
    for (const width of sizes) {
      await page.setViewportSize({width,height:844});
      for (const [tab,subtab] of areas) {
        await area(page,tab,subtab);
        const chat=page.locator('#btn-caixa-conversas-drawer');
        await expect(chat,tab).toBeVisible();
        await expect(chat.getByRole('status')).toHaveText('7');
        await capture(page,`${theme}-${width}-${tab}-${subtab}`);
        const title=page.locator('.cashier-topbar h2');
        await expect.poll(()=>title.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1),tab).toBe(true);
        await expect.poll(()=>page.locator('.cashier-subnav__scroll').evaluate(el=>{
          const buttons=Array.from(el.querySelectorAll<HTMLElement>(':scope > button'));
          return buttons.every(b=>{
            const box=b.getBoundingClientRect();
            return [...b.children].filter(c=>!c.classList.contains('cashier-marker')&&getComputedStyle(c).display!=='none').every(c=>{const r=c.getBoundingClientRect();return r.left>=box.left-1&&r.right<=box.right+1;});
          })&&new Set(buttons.map(b=>Math.round(b.getBoundingClientRect().top))).size===1;
        }),tab).toBe(true);
        const scroller=page.locator('.cashier-subnav__scroll');
        const overflowing=await scroller.evaluate(el=>el.scrollWidth>el.clientWidth+2);
        if(overflowing) {
          const next=page.getByRole('button',{name:'Ver próximas abas'});
          const prev=page.getByRole('button',{name:'Ver abas anteriores'});
          await expect.poll(async()=>await next.isVisible()||await prev.isVisible()).toBe(true);
          const last=scroller.locator('button').last();
          await last.focus();
          await expect.poll(()=>last.evaluate(el=>{const p=el.parentElement!.getBoundingClientRect(),b=el.getBoundingClientRect();return b.left>=p.left-1&&b.right<=p.right+1;}),tab).toBe(true);
        }
        expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1),tab).toBe(true);
      }
    }
  });
  test(`lateral distingue bloco de comando e navegação, status acessível e configurações sem expandir no celular — ${theme}`,async({page})=>{
    test.setTimeout(90_000); await start(page,theme);
    for(const width of [360,390,1366]){
      await page.setViewportSize({width,height:844});
      const desktop=width>=1024;
      if(!desktop)await page.getByRole('button',{name:'Abrir menu principal'}).click();
      const sidebar=page.locator('.cashier-sidebar:visible');
      await expect(sidebar).toBeVisible();
      await capture(page,`${theme}-${width}-lateral`);
      const header=sidebar.locator('.cashier-sidebar__header');
      const content=sidebar.locator('.cashier-sidebar__content');
      const expectCommandSurface = async () => {
        await expect(header).toHaveCSS('background-color','rgb(13, 29, 23)');
        await expect(header).toHaveCSS('border-bottom-width','1px');
        await expect(content).toHaveCSS('background-color','rgb(11, 62, 50)');
      };
      await expectCommandSurface();
      const online=sidebar.locator('[data-navigation-id=cardapio_digital]');
      await expect(online).toHaveAccessibleDescription(/pausada/i);
      const toggle=sidebar.getByRole('button',{name:'Abrir subabas de Configurações'});
      await expect(toggle).toHaveCount(0);
      if(desktop){await sidebar.getByRole('button',{name:'Configurações',exact:true}).click();await expect(sidebar.getByRole('group',{name:'Subabas de Configurações'})).toBeVisible();await sidebar.getByRole('button',{name:'Recolher menu'}).click();await expect(sidebar.locator('.cashier-context-children')).toHaveCount(0);await expectCommandSurface();await capture(page,`${theme}-${width}-trilho`);}
      else {await expect(toggle).toHaveCount(0);await sidebar.getByRole('button',{name:'Fechar menu'}).click();}
    }
  });
}

test('fonte gigante e turno fechado mantêm chat, título e destinos inteiros', async ({page})=>{
  test.setTimeout(90_000); await page.setViewportSize({width:320,height:844}); await start(page,'dark',true);
  await page.evaluate(()=>{localStorage.setItem('koma_font_size','gigante');window.dispatchEvent(new Event('koma_font_size_changed'));});
  await expect(page.locator('html')).toHaveAttribute('data-koma-text-size','gigante');
  for(const [tab,subtab] of [['clientes','oportunidades'],['cardapio','categorias'],['cardapio_digital','cardapio_perfil'],['impressao_salao','mesas']]){
    await area(page,tab,subtab);
    await expect(page.locator('#btn-caixa-conversas-drawer')).toBeVisible();
    await expect(page.locator('#btn-caixa-conversas-drawer [role=status]')).toHaveText('7');
    const heading=page.locator('.cashier-topbar h2');
    await expect.poll(()=>heading.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&el.scrollHeight<=el.clientHeight+1)).toBe(true);
    if(tab==='clientes') await expect.poll(()=>heading.evaluate(el=>{const range=document.createRange();range.selectNodeContents(el);return range.getClientRects().length;})).toBe(1);
    const selected=page.locator('.cashier-subnav__scroll [aria-current=page]');
    await selected.focus();
    await expect.poll(()=>selected.evaluate(el=>{const a=el.getBoundingClientRect(),b=el.parentElement!.getBoundingClientRect();return a.left>=b.left-1&&a.right<=b.right+1;})).toBe(true);
    await capture(page,`gigante-320-${tab}`);
    expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  }
  await page.getByRole('button',{name:'Abrir menu principal'}).click();
  const sidebar=page.locator('.cashier-sidebar:visible');
  await expect(sidebar.locator('.cashier-sidebar__header')).toHaveCSS('background-color','rgb(75, 34, 43)');
  await expect(sidebar.locator('.cashier-sidebar__header')).toHaveCSS('border-bottom-width','1px');
  await expect(sidebar.locator('.cashier-sidebar__content')).toHaveCSS('background-color','rgb(11, 62, 50)');
  await capture(page,'gigante-320-fechado');
});
