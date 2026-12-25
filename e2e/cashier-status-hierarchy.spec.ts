import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['light','dark'] as const) {
  test(`Cabeçalho separa controles de estados · ${theme}`, async ({page}, info) => {
    test.skip(!['desktop-1366','mobile-360','mobile-390'].includes(info.project.name));
    const desktop = info.project.name === 'desktop-1366';
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
    let retry = false;
    let requests = 0;
    await page.route('**/api/online-orders/control', route => {
      requests++;
      return route.fulfill(retry ? {json:{paused:true, counts:{active:0}, level:'paused'}} : {status:503,json:{}});
    });
    await page.addInitScript(theme => {
      localStorage.setItem('@koma:theme',theme);
      sessionStorage.setItem('koma_active_tab','inicio');
      sessionStorage.setItem('koma_active_subtab','resumo');
    }, theme);
    await page.goto('/?view=caixa');
    if (!desktop) await page.getByRole('button',{name:'Abrir menu principal'}).click();
    const sidebar = page.locator('.cashier-sidebar:visible');
    const header = sidebar.locator('.cashier-sidebar__header');
    const menu = sidebar.locator('.cashier-sidebar__footer #online-orders-emergency-trigger');
    const shift = header.getByRole('button',{name:/Turno atual: Caixa Aberto/});
    await expect(menu).toHaveAccessibleName(/indisponível. Tentar novamente/);
    await expect(shift).toBeVisible();
    const capture = async (name:string) => {
      const dir=process.env.KOMA_HEADER_SCREENSHOTS;
      if (!dir) return;
      await mkdir(dir,{recursive:true});
      await page.mouse.move(0,0);
      await page.waitForTimeout(280);
      await page.screenshot({path:`${dir}/${info.project.name}-${theme}-${name}.png`});
    };
    await capture('unavailable');
    const surface = await header.evaluate(el => ({
      header: getComputedStyle(el).backgroundColor,
      navigation: getComputedStyle(el.nextElementSibling!).backgroundColor,
      divider: parseFloat(getComputedStyle(el).borderBottomWidth),
    }));
    expect(surface).toEqual({header:'rgb(13, 29, 23)',navigation:'rgb(11, 62, 50)',divider:1});
    if (desktop) {
      await sidebar.getByRole('button',{name:'Recolher menu'}).click();
      await page.waitForTimeout(250);
      await capture('rail');
      expect(await header.evaluate(el=>getComputedStyle(el).backgroundColor)).toBe(surface.header);
      await menu.hover();
      await expect(page.getByRole('tooltip')).toContainText(/indisponível/i);
      await sidebar.getByRole('button',{name:'Expandir menu'}).click();
      await page.waitForTimeout(250);
    }
    const group = header.locator('.cashier-sidebar__status-block');
    expect(await group.evaluate(el=>parseFloat(getComputedStyle(el).borderTopWidth))).toBe(1);
    await expect(menu.getByText('Cardápio online',{exact:true})).toBeVisible();
    await expect(menu.getByText('Indisponível',{exact:true})).toBeVisible();
    const boxes=await menu.evaluate(el=> {
      const label=el.querySelector('small')!, value=el.querySelector('strong')!;
      const box=el.getBoundingClientRect();
      return {height:box.height, labelSize:parseFloat(getComputedStyle(label).fontSize), valueSize:parseFloat(getComputedStyle(value).fontSize), fits:el.scrollWidth<=el.clientWidth+1};
    });
    expect(boxes.height).toBeGreaterThanOrEqual(44);
    expect(boxes.valueSize).toBeGreaterThan(boxes.labelSize);
    expect(boxes.fits).toBe(true);
    const before=requests;
    retry=true;
    await menu.focus();
    await menu.press('Enter');
    await expect(menu).toHaveAttribute('data-availability-status','pausada');
    expect(requests).toBeGreaterThan(before);
    await expect(menu.getByText('Pausada',{exact:true})).toBeVisible();
    await capture('paused');
  });
}
