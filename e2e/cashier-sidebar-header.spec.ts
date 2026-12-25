import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const fixture = { hoje: { recebido: 130, pedidos: 1, ticket_medio: 130 }, ontem: { recebido: 80, pedidos: 1, ticket_medio: 80 }, variacao_recebido_pct: 62.5, corte_local: '2026-08-17T12:00:00-03:00', fuso: 'America/Fortaleza', ritmo: {amostras:4,mediana:80,p25:60,p75:100,metodo:'mesmo_dia_semana_mesmo_horario',curva:[{minuto:0,recebido:0,mediana:0,p25:0,p75:0},{minuto:720,recebido:130,mediana:80,p25:60,p75:100},{minuto:1440,recebido:null,mediana:400,p25:250,p75:550}]}, financeiro_disponivel: true, ativacao: null, alertas: [{id:'estoque_minimo',quantidade:2}],
mes: { recebido: 430, pedidos: 4, ticket_medio: 107.5, inicio: '2026-08-01', variacao_recebido_pct: 20, meta: { valor: 500, percentual: 86 }, origens: [{id:'cardapio',valor:330,percentual:76.7},{id:'balcao',valor:100,percentual:23.3}], pagamentos: [{id:'pix',valor:330,percentual:76.7},{id:'dinheiro',valor:100,percentual:23.3}], dias: [
  { data: '2026-08-15', total: 100, quantidade_pedidos: 1 },
  { data: '2026-08-16', total: 200, quantidade_pedidos: 2 },
  { data: '2026-08-17', total: 130, quantidade_pedidos: 1 },
] }, mes_anterior: { recebido: 358.33, pedidos: 3, ticket_medio: 119.44, fim: '2026-07-17' } };

for (const state of ['closed', 'open'] as const) {
  test(`Cabeçalho lateral · turno ${state}`, async ({ page }, info) => {
    test.skip(!['desktop-1366', 'mobile-360', 'mobile-390'].includes(info.project.name));
    const desktop = info.project.name === 'desktop-1366';
    const capture = async (name: string) => {
      const dir = process.env.KOMA_HEADER_SCREENSHOTS;
      if (!dir) return;
      await mkdir(dir, { recursive: true });
      await page.mouse.move(0, 0);
      await page.waitForTimeout(300);
      const visibleLogo = page.locator('.cashier-sidebar:visible .cashier-sidebar__logo-wrap img:visible');
      if (await visibleLogo.count()) await expect.poll(() => visibleLogo.evaluateAll(logos => logos.every(img => (img as HTMLImageElement).complete && (img as HTMLImageElement).naturalWidth > 0))).toBe(true);
      await page.screenshot({ path: `${dir}/${info.project.name}-${state}-${name}.png`, animations: 'disabled' });
    };
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
    await page.route('**/relatorios/hoje', route => route.fulfill({json:fixture}));
    await page.route('**/api/online-orders/control', route => route.fulfill({json:{paused:true, counts:{active:0}, level:'paused'}}));
    if (state === 'closed') {
      await page.route('**/caixa/turno/atual', route => route.fulfill({json:null}));
      await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({json:null}));
    }
    await page.addInitScript(() => {
      localStorage.setItem('@koma:theme', 'dark');
      sessionStorage.setItem('koma_active_tab','inicio');
      sessionStorage.setItem('koma_active_subtab','resumo');
    });
    await page.goto('/?view=caixa');
    if (!desktop) {
      await expect(page.getByRole('button', { name: 'Abrir menu principal' })).toBeVisible();
      await capture('menu-fechado');
      await page.getByRole('button', { name: 'Abrir menu principal' }).click();
    }
    const sidebar = page.locator('.cashier-sidebar:visible');
    const status = sidebar.getByRole('button', {name: new RegExp(`Turno atual: Caixa ${state === 'closed' ? 'Fechado' : 'Aberto'}`)});
    await expect(status).toBeVisible();
    await capture('expandido');
    await page.mouse.move(0,0);
    await expect.poll(()=>sidebar.evaluate(el=>{const s=getComputedStyle(el);return s.transform==='none'&&Number(s.opacity)===1;})).toBe(true);
    for(const tool of [sidebar.locator('.cashier-sidebar__utility-button'),sidebar.locator('.cashier-search-trigger')]) {
      await expect(tool).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
      await expect(tool).toHaveCSS('border-color','rgba(0, 0, 0, 0)');
    }
    const header = sidebar.locator('.cashier-sidebar__header');
    const paint = await status.evaluate(el => {
      const style = getComputedStyle(el);
      const rgba = (value: string) => (value.match(/[\d.]+/g) ?? []).map(Number);
      const header = el.closest('.cashier-sidebar__header')!;
      const base = rgba(getComputedStyle(header).backgroundColor);
      const card = el.closest('.cashier-shift-card')!;
      const cardBackground = rgba(getComputedStyle(card).backgroundColor);
      const bgFor = (node: Element) => {
        const [r,g,b,alpha=1] = rgba(getComputedStyle(node).backgroundColor);
        return [r,g,b].map((v,i)=>v*alpha+(card.contains(node) && cardBackground[3] !== 0 ? cardBackground[i] : base[i])*(1-alpha));
      };
      const luminance = (rgb:number[])=>rgb.slice(0,3).map(v=>v/255).map(v=>v<=.04045?v/12.92:((v+.055)/1.055)**2.4).reduce((sum,v,i)=>sum+v*[.2126,.7152,.0722][i],0);
      const ratio = (a:number[], b:number[])=> (Math.max(luminance(a),luminance(b))+.05)/(Math.min(luminance(a),luminance(b))+.05);
      return { background: getComputedStyle(header).backgroundColor, red:base[0], green:base[1], alpha:base[3] ?? 1,
        statusBackground:style.backgroundColor, cardBackground:getComputedStyle(card).backgroundColor,
        minContrast: Math.min(...Array.from(header.querySelectorAll('button')).flatMap(button=>Array.from(button.querySelectorAll('small,strong,svg')).map(child=>ratio(rgba(getComputedStyle(child).color),bgFor(button))))),
        logoContrast: Math.min(ratio([5,196,157],base),ratio([253,253,253],base)),
        controls: Array.from(header.querySelectorAll('button')).map(button=>bgFor(button)),
        sidebarBody: getComputedStyle(header.nextElementSibling!).backgroundColor };

    });
    if (state === 'closed') {
      expect(paint.background).toBe('rgb(75, 34, 43)');
      expect(paint.red).toBeGreaterThan(paint.green * 1.5);
      expect(paint.cardBackground).toBe('rgb(75, 34, 43)');
      expect(paint.alpha).toBe(1);
      expect(paint.statusBackground).toBe('rgba(0, 0, 0, 0)');
      expect(paint.controls.every(([r,g])=>r>g)).toBe(true);
    } else {
      expect(paint.green).toBeGreaterThan(paint.red);
      expect(paint.alpha).toBeGreaterThan(0);
    }
    expect(paint.minContrast).toBeGreaterThanOrEqual(4.5);
    expect(paint.logoContrast).toBeGreaterThanOrEqual(3);
    // Founder decision: the whole command header must distinguish from navigation.
    expect(paint.sidebarBody).toBe('rgb(11, 62, 50)');
    expect(paint.sidebarBody).not.toBe(paint.background);
    if (state === 'open') expect(paint.background).toBe('rgb(13, 29, 23)');
    if (desktop) {
      const toggle = sidebar.getByRole('button', {name:'Recolher menu'});
      await toggle.click();
      await expect(sidebar.getByRole('button', {name:'Expandir menu'})).toBeVisible();
      await page.waitForTimeout(250);
      await capture('recolhido');
      expect(await header.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(paint.background);
      await sidebar.getByRole('button', {name:'Expandir menu'}).click();
      await expect(toggle).toBeVisible();
      await page.waitForTimeout(250);
    }
    const brand = sidebar.locator('.cashier-sidebar__brand');
    expect(await brand.evaluate(el=>el.tagName)).not.toBe('BUTTON');
    const label = status.locator('small');
    await expect(label).toBeVisible();
    expect(await label.evaluate(el=>parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(11);
    await expect(status.locator('.cashier-shift-card__chevron')).toBeVisible();
    const color = await status.locator('strong').evaluate(el => getComputedStyle(el).color);
    const dot = status.locator('.cashier-shift-card__dot');
    expect(await dot.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(color);
    if (!desktop) {
      await sidebar.getByRole('button',{name:'Fechar menu'}).click();
      await expect(page.locator('#mobile-caixa-sidebar')).toHaveCount(0);
      return;
    }
    const toggle = sidebar.getByRole('button', {name:'Recolher menu'});
    const b = (await toggle.boundingBox())!;
    expect(b.width).toBeGreaterThanOrEqual(36);
    expect(b.width).toBeLessThanOrEqual(38);
    await expect(header.getByRole('button',{name:'Abrir conta e preferências'})).toHaveCount(0);
    await toggle.hover();
    await expect(page.getByRole('tooltip')).toHaveText('Recolher menu');
    await toggle.evaluate(el => { for (let i = 0; i < 6; i++) (el as HTMLButtonElement).click(); });
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    const mascot = page.locator('.cashier-topbar__art');
    await expect(mascot).toBeVisible();
    const mascotBefore = await mascot.boundingBox();
    const control = sidebar.locator('.cashier-sidebar__toggle');
    await control.evaluate(async el => { for (let i = 0; i < 6; i++) { (el as HTMLButtonElement).click(); await new Promise(resolve => setTimeout(resolve, 20)); } });
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    await page.waitForTimeout(250);
    await expect(mascot).toBeVisible();
    expect(await mascot.boundingBox()).toEqual(mascotBefore);
    await toggle.focus();
    await page.keyboard.press('Enter');
    const expand = sidebar.getByRole('button',{name:'Expandir menu'});
    await expect(expand).toHaveAttribute('aria-expanded','false');
    await page.waitForTimeout(250);
    const compactBox = (await expand.boundingBox())!;
    expect(compactBox.width).toBeGreaterThanOrEqual(36);
    expect(compactBox.width).toBeLessThanOrEqual(38);
    expect(await dot.evaluate(el => getComputedStyle(el).backgroundColor)).toBe(color);
    await status.hover();
    await expect(page.getByRole('tooltip')).toContainText('Turno atual');
    await expand.focus();
    await page.keyboard.press('Space');
    await expect(toggle).toHaveAttribute('aria-expanded','true');
    await expect(toggle).toBeFocused();
    await expect(page.locator('.cashier-topbar h2')).toHaveText('Início');
  });
}
