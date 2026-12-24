import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

// Same synthetic data on both revisions. Set KOMA_HOJE_SCREENSHOTS to a
// different directory for each revision. Capture only the real Caixa page.
const counts = [9, 13, 7, 10, 16, 4, 8, 11, 13, 0, 9, 17, 3, 7, 13, 9, 15, 8, 16, 3, 10, 12, 7, 6];
const dias = counts.map((quantidade_pedidos, i) => ({
  data: '2026-12-' + String(i+1).padStart(2,'0'), quantidade_pedidos, total: quantidade_pedidos * 20,
}));
const pedidos = counts.reduce((sum, n) => sum + n, 0);
const recebido = pedidos * 20;
const share = (id: string, percentual: number) => ({id, percentual, valor: recebido * percentual / 100});
const base = { financeiro_disponivel: true, fuso: 'America/Fortaleza', alertas: [], ativacao: null };
const live = {
  ...base, corte_local: '2026-12-24T12:00:00-03:00',
  hoje: { recebido: 120, pedidos: 6, ticket_medio: 20 },
  mes: {
    inicio: '2026-12-01', recebido, pedidos, ticket_medio: 20, dias,
    historico: dias.slice(0,-1).map(row => ({...row, aberto:true})),
    variacao_recebido_pct: Math.round((recebido - 5400) / 5400 * 1000) / 10,
    meta: { valor: 10000, percentual: recebido / 100 },
    origens: [share('cardapio',70), share('balcao',30)],
    pagamentos: [share('pix',60), share('dinheiro',25), share('cartao',15)],
  },
  mes_anterior: {fim:'2026-11-24', recebido:5400, pedidos:270, ticket_medio:20},
  ritmo: {amostras:8, mediana:100, p25:75, p75:150, metodo:'mesmo_dia_semana_mesmo_horario',
    curva: [
      {minuto:0, recebido:0, mediana:0, p25:0, p75:0},
      {minuto:720, recebido:120, mediana:100, p25:75, p75:150},
      {minuto:1440, recebido:null, mediana:260, p25:200, p75:340},
    ]},
};
const empty = {
  ...base, corte_local:'2026-12-01T03:41:00-03:00',
  hoje:{recebido:0,pedidos:0,ticket_medio:0},
  mes:{inicio:'2026-12-01', recebido:0, pedidos:0, ticket_medio:0, variacao_recebido_pct:null,
    dias:[], historico:[], meta:null, origens:[], pagamentos:[]},
  ritmo:{amostras:2, mediana:null, p25:null, p75:null, metodo:'mesmo_dia_semana_mesmo_horario', curva:[]},
};

for (const theme of ['dark', 'light']) {
  test('Hoje em ' + theme + ' preserva leitura, vazio, meta e texto ampliado', async ({page}, info) => {
    test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
    const dir = process.env.KOMA_HOJE_SCREENSHOTS;
    if (dir) await mkdir(dir, {recursive:true});
    const capture = async (state:string) => {
      if (dir) await page.screenshot({path:dir + '/' + info.project.name + '-' + theme + '-' + state + '.png', animations:'disabled'});
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    };
    await page.emulateMedia({ reducedMotion: 'reduce' });
    await mockCashierBackend(page);
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
    await page.route('**/api/caixa/conversas/unread-count', route => route.fulfill({json:{total_unread:0}}));
    await seedCashierSession(page);
    await page.addInitScript(value => {
      localStorage.setItem('@koma:theme',value);
      sessionStorage.setItem('koma_active_tab','inicio');
      sessionStorage.setItem('koma_active_subtab','resumo');
    },theme);
    let release!: () => void;
    const gate = new Promise<void>(resolve => {release = resolve;});
    let closed = false;
    await page.route('**/relatorios/hoje', async route => {
      await gate;
      await route.fulfill({json: closed ? empty : live});
    });
    const day = page.getByRole('region',{name:'Hoje',exact:true});
    const goal = page.getByRole('region',{name:'Ritmo da meta mensal'});
    const now = page.getByRole('region',{name:'Agora',exact:true});
    try {
      await page.goto('/?view=caixa',{waitUntil:'domcontentloaded'});
      await expect(page.locator('html')).toHaveAttribute('data-koma-theme',theme);
      await expect(day.getByRole('status',{name:'Carregando recebimentos'})).toBeVisible();
      await expect(day).not.toContainText(/R\$\s*0/);
      await capture('carregando');
    } finally {release();}
    await expect(now.getByRole('button',{name:'Nenhum pedido aguardando aceite'})).toBeEnabled();
    const afterRelease = await page.evaluate(() => {
      const summary = performance.getEntriesByType('resource').find(r=>r.name.endsWith('/relatorios/hoje')) as PerformanceResourceTiming | undefined;
      return summary && summary.responseEnd > 0 ? Math.round(performance.now()-summary.responseEnd) : null;
    });
    if (afterRelease !== null) console.log('Hoje ' + info.project.name + ' ' + theme + ', resposta até verificar Ver pedidos (ms)',afterRelease);
    await expect(day).toContainText(/R\$\s*120/);
    await expect(goal).toBeVisible();
    if (info.project.name === 'desktop-1366') {
      const chart = page.getByRole('group', {name:'Recebido por dia do mês'});
      await expect(chart).toBeVisible();
      expect(await chart.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    }
    await expect(page.getByRole('region',{name:'Origem e pagamento'})).toContainText('Pix');
    await capture('inicio');
    await goal.evaluate(el => el.scrollIntoView({block:'center', behavior:'instant'}));
    await capture('meta');
    await page.locator('#btn-caixa-text-size').click();
    await expect(page.locator('#btn-caixa-text-size')).toHaveAttribute('aria-pressed','true');
    await goal.evaluate(el => el.scrollIntoView({block:'center', behavior:'instant'}));
    await capture('ampliado');
    await page.locator('#btn-caixa-text-size').click();
    closed = true;
    await page.route('**/caixa/turno/atual', route => route.fulfill({json:null}));
    await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({json:null}));
    await page.reload({waitUntil:'domcontentloaded'});
    await expect(now.getByRole('button',{name:/Abrir caixa/})).toBeVisible();
    await expect(day).toContainText('—');
    await expect(page.getByRole('region',{name:'Origem e pagamento'})).toBeVisible();
    await expect(goal).toHaveCount(0);
    await capture('vazio');
  });
}

test('Hoje respeita o tema, o eixo do menu e a área de clique de preferências', async ({page}, info) => {
  const desktop = page.viewportSize()!.width >= 1024;
  const dir = process.env.KOMA_HOJE_SCREENSHOTS;
  const capture = async (name: string) => {
    if (!dir) return;
    await mkdir(dir, {recursive:true});
    await page.mouse.move(0, 0);
    await page.screenshot({path: dir + '/' + name + '-' + info.project.name + '.png', animations:'disabled'});
  };
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/api/caixa/conversas/unread-count', route => route.fulfill({json:{total_unread:0}}));
  await page.route('**/api/online-orders/control', route => route.fulfill({json:{paused:true, counts:{active:0}, level:'paused'}}));
  await page.route('**/caixa/turno/atual', route => route.fulfill({json:null}));
  await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({json:null}));
  await page.route('**/relatorios/hoje', route => route.fulfill({json:{
    ...live, hoje: empty.hoje, ritmo:{...live.ritmo, curva:[]},
    mes:{...live.mes, dias: dias.map((row,i) => i === dias.length-1 ? {...row, total:0, quantidade_pedidos:0} : row),
      origens:[share('cardapio',100)], pagamentos:[share('pix',60),share('dinheiro',40)]},
  }}));
  await page.addInitScript(() => {
    localStorage.setItem('@koma:theme','dark');
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
  });
  await page.goto('/?view=caixa');
  const today = page.locator('.cashier-today');
  await expect(today.getByText('Sem recebimentos')).toBeVisible();
  await expect(today.getByText('Pix')).toBeVisible();
  await expect(today.getByText('Pausada',{exact:true})).toBeVisible();
  const panel = await page.locator('.cashier-shell').evaluate(el => getComputedStyle(el).getPropertyValue('--koma-surface-panel'));
  expect(panel.trim()).toBeTruthy();
  expect(await today.evaluate(el => getComputedStyle(el).getPropertyValue('--koma-surface-panel'))).toBe(panel);
  await capture('inicio');
  const month = today.locator('button[aria-pressed]').filter({hasText:/Recebido no mês|Contas com recebimento|Ticket médio/});
  await expect(month).toHaveCount(3);
  const tops = await month.evaluateAll(items => items.map(item => item.children[1].getBoundingClientRect().top));
  expect(Math.max(...tops)-Math.min(...tops)).toBeLessThan(1);
  const marker = today.locator('span[aria-hidden="true"].row-start-1.row-end-3');
  const markerBox = await marker.boundingBox();
  const selectedBox = await month.first().boundingBox();
  expect(Math.abs(markerBox!.y + markerBox!.height - selectedBox!.y - selectedBox!.height)).toBeLessThanOrEqual(1);
  if (!desktop) {
    await month.first().evaluate(el => el.scrollIntoView({block:'center',behavior:'instant'}));
    await capture('mes');
    return;
  }
  const sidebar = page.locator('.cashier-sidebar:visible');
  await sidebar.getByRole('button',{name:'Recolher menu'}).click();
  const prefs = sidebar.getByRole('button',{name:'Expandir menu'});
  await expect(prefs).toBeVisible();
  await prefs.hover();
  await expect(page.getByRole('tooltip')).toHaveText('Expandir menu');
  await capture('menu');
  const icons = sidebar.locator([
    '.cashier-sidebar__utility-button svg', '.cashier-shift-card__status svg', '.cashier-rail-chat svg',
    '.cashier-search-trigger svg', '.cashier-nav-icon svg', '#online-orders-emergency-trigger svg:visible',
    '.cashier-operator svg:visible',
  ].join(','));
  const offsets = await icons.evaluateAll(items => items.map(icon => {
    const rail = icon.closest('.cashier-sidebar')!.getBoundingClientRect();
    const box = icon.getBoundingClientRect();
    return Math.abs(box.left + box.width/2 - (rail.left + rail.width/2));
  }));
  expect(offsets.length).toBeGreaterThan(6);
  expect(Math.max(...offsets), JSON.stringify(offsets)).toBeLessThanOrEqual(1);
  const box = await prefs.boundingBox();
  for (const x of [3, box!.width-3]) {
    await prefs.click({position:{x, y:box!.height/2}});
    await expect(sidebar.getByRole('button',{name:'Recolher menu'})).toBeVisible();
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await sidebar.getByRole('button',{name:'Recolher menu'}).click();
    await expect(prefs).toBeVisible();
  }
  await sidebar.getByRole('button',{name:'Expandir menu'}).click();
  await expect(sidebar.getByRole('button',{name:'Recolher menu'})).toBeVisible();
});
