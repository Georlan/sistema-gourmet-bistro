import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const fixture = { hoje: { recebido: 130, pedidos: 1, ticket_medio: 130 }, ontem: { recebido: 80, pedidos: 1, ticket_medio: 80 }, variacao_recebido_pct: 62.5, corte_local: '2026-08-17T12:00:00-03:00', fuso: 'America/Fortaleza', ritmo: {amostras:4,mediana:80,p25:60,p75:100,metodo:'mesmo_dia_semana_mesmo_horario',curva:[{minuto:0,recebido:0,mediana:0,p25:0,p75:0},{minuto:720,recebido:130,mediana:80,p25:60,p75:100},{minuto:1440,recebido:null,mediana:400,p25:250,p75:550}]}, financeiro_disponivel: true, ativacao: null, alertas: [{id:'estoque_minimo',quantidade:2}],
mes: { recebido: 430, pedidos: 4, ticket_medio: 107.5, inicio: '2026-08-01', variacao_recebido_pct: 20, meta: { valor: 500, percentual: 86 }, origens: [{id:'cardapio',valor:330,percentual:76.7},{id:'balcao',valor:100,percentual:23.3}], pagamentos: [{id:'pix',valor:330,percentual:76.7},{id:'dinheiro',valor:100,percentual:23.3}], dias: [
  { data: '2026-08-15', total: 100, quantidade_pedidos: 1 },
  { data: '2026-08-16', total: 200, quantidade_pedidos: 2 },
  { data: '2026-08-17', total: 130, quantidade_pedidos: 1 },
] }, mes_anterior: { recebido: 358.33, pedidos: 3, ticket_medio: 119.44, fim: '2026-07-17' } };

test('Hoje abre o estado real e navega para Caixa ou Pedidos sem subabas', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', route => route.fulfill({ json: fixture }));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'mapa');
  });
  await page.goto('/?view=caixa');
  const agora = page.getByRole('region', { name: 'Agora', exact: true });
  await expect(agora.getByText('Caixa aberto', { exact: true })).toBeVisible();
  await expect(agora.getByLabel('Nenhum pedido aguardando aceite', { exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Hoje', exact: true }).getByText('Recebido hoje')).toBeVisible();
  await expect(page.getByRole('region', { name: 'Hoje', exact: true }).getByText(/62,5%/)).toBeVisible();
  const ticket = page.getByRole('region',{name:'Hoje',exact:true}).getByText('Ticket médio',{exact:true});
  // The command strip precedes financial details; verify the ticket is reachable.
  await expect(ticket).toBeVisible();
  const month = page.getByRole('region', { name: 'O mês', exact: true });
  await expect(month.getByRole('button', { name: /Contas com recebimento/ })).toBeVisible();
  await month.getByRole('button', { name: /Contas com recebimento/ }).click();
  await expect(month.getByRole('heading', { name: 'Contas com recebimento por dia' })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Ritmo da meta mensal' })).toBeVisible();
  await expect(month.getByRole('group',{name:'Contas com recebimento por dia do mês'}).getByText(/Meta/)).toHaveCount(0);
  await expect(page.getByRole('region', {name:'Origem e pagamento'}).getByText('Pix', {exact:true})).toBeVisible();
  await expect(page.getByRole('region', {name:'Atenção agora'}).getByText('2 ingredientes com estoque baixo')).toBeVisible();
  await month.getByRole('button', { name: '17/08: 1 · Hoje parcial', exact: true }).click();
  await expect(month.getByText('17/08 ·', { exact: false })).toBeVisible();
  await month.getByRole('button', { name: /Recebido no mês/ }).click();
  const current = month.getByRole('button', { name: /17\/08:.*Hoje parcial/ });
  await expect(current).toHaveAttribute('aria-pressed', 'true');
  await current.focus();
  await page.keyboard.press('ArrowLeft');
  await expect(month.getByRole('button', { name: /16\/08:/ })).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('region',{name:'Ritmo da meta mensal'})).toBeVisible();
  await page.evaluate(() => document.querySelector('main .cashier-content')?.scrollTo(0, 0));
  await expect(page.getByRole('navigation', { name: 'Telas desta área' })).toHaveCount(0);
  await expect(page.getByText('Mapa de construção')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBeTruthy();
  if (process.env.KOMA_HOJE_SCREENSHOTS) {
    await mkdir(process.env.KOMA_HOJE_SCREENSHOTS, { recursive: true });
    await agora.scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.KOMA_HOJE_SCREENSHOTS}/hoje-agora-${info.project.name}.png` });
  }
  await agora.getByRole('button', { name: 'Nenhum pedido aguardando aceite' }).click();
  await expect(page.getByRole('heading', { name: 'Pedidos', exact: true, level: 2 })).toBeVisible();
});

test('Hoje não exibe zero antes de confirmar a fila e oferece retentativa', async ({ page }, info) => {
  test.skip(!['mobile-360', 'mobile-390', 'desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  let shouldFail = true;
  let release!: () => void;
  const summaryPending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/relatorios/hoje', async route => {
    await summaryPending;
    await route.fulfill({ json: fixture });
  });
  await page.route('**/comandas/delivery/ativos', async route => {
    if (shouldFail) {
      await route.fulfill({ status: 503, json: { detail: 'indisponível' } });
      return;
    }
    await route.fulfill({ json: [] });
  });
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'inicio');
    sessionStorage.setItem('koma_active_subtab', 'resumo');
  });
  await page.goto('/?view=caixa');
  const agora = page.getByRole('region', { name: 'Agora', exact: true });
  // Let bootstrap finish. Hold only the summary so the pending state is
  // observable even when the queue immediately returns 503.
  try {
    await expect(agora.getByText('Caixa aberto',{exact:true})).toBeVisible();
    await expect(page.getByRole('status',{name:'Carregando recebimentos'})).toBeVisible();
    await expect(agora.getByLabel('Nenhum pedido aguardando aceite')).toHaveCount(0);
  } finally {
    release();
  }
  await expect(agora.getByRole('button',{name:'Tentar novamente'})).toBeVisible();
  await expect(agora.getByLabel('Nenhum pedido aguardando aceite')).toHaveCount(0);
  shouldFail = false;
  await agora.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(agora.getByLabel('Nenhum pedido aguardando aceite')).toBeVisible();
});

test('loja nova vê ativação, e plano sem relatórios não recebe cifras', async ({ page }, info) => {
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', route => route.fulfill({json: {financeiro_disponivel:false,ativacao:{catalogo:false,horarios:false,pagamento:false},alertas:[]}}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {sessionStorage.setItem('koma_active_tab','inicio'); sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.goto('/?view=caixa');
  await expect(page.getByRole('heading',{name:'Prepare seu primeiro pedido'})).toBeVisible();
  await expect(page.getByText('Recebido hoje, após estornos',{exact:true})).toHaveCount(0);
  await expect(page.getByRole('region',{name:'O mês',exact:true})).toHaveCount(0);
});

test('Origem abre Recebimentos no mês e destaca a origem correta', async ({ page }, info) => {
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', route => route.fulfill({json:fixture}));
  let found = false;
  await page.route('**/comandas/estatisticas/geral?*', route => {
    const url = new URL(route.request().url());
    found = url.searchParams.get('data_inicio') === '2026-08-01' && url.searchParams.get('data_fim') === '2026-08-17' && url.searchParams.get('incluir_origens') === 'true';
    return route.fulfill({json:{vendas_brutas:450,estornos:20,vendas_liquidas:430,total_pedidos:4,ticket_medio:107.5,origens_detalhe:[{id:'cardapio',bruto:350,estornos:20,liquido:330}],breakdown_pagamentos:{pix:330,dinheiro:100},breakdown_bruto:{pix:350,dinheiro:100},breakdown_estornos:{pix:20},dia_operacional_inicio:'2026-08-01',dia_operacional_fim:'2026-08-17'}});
  });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {sessionStorage.setItem('koma_active_tab','inicio'); sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.goto('/?view=caixa');
  const month=page.getByRole('region',{name:'O mês',exact:true});
  await month.getByRole('button',{name:/Ticket médio/}).click();
  await month.getByRole('button',{name:/16\/08:/}).click();
  const target=page.getByRole('region',{name:'Origem e pagamento'}).getByRole('button',{name:'Ver recebimentos do mês: Cardápio online'});
  await target.scrollIntoViewIfNeeded();
  const scroller=page.locator('main .cashier-content');
  const priorScroll=await scroller.evaluate(el=>el.scrollTop);
  await target.click();
  await expect(page.getByRole('heading',{name:'Recebimentos por origem'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Recebimentos por origem'}).getByText('Cardápio online')).toBeVisible();
  expect(found).toBeTruthy();
  const sidebar=page.locator('.cashier-sidebar:visible');
  if(!await sidebar.isVisible()) await page.getByRole('button',{name:'Abrir menu principal'}).click();
  await sidebar.getByRole('button',{name:'Hoje',exact:true}).click();
  await expect(month.getByRole('heading',{name:'Ticket médio por dia (R$)'})).toBeVisible();
  await expect(month.getByRole('button',{name:/16\/08:/})).toHaveAttribute('aria-pressed','true');
  await expect.poll(async()=>Math.abs(await scroller.evaluate(el=>el.scrollTop)-priorScroll)).toBeLessThanOrEqual(3);
});

test('Hoje mostra mensagens não lidas confirmadas e abre as conversas', async ({ page }, info) => {
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', route => route.fulfill({json:fixture}));
  let failed = false;
  await page.route('**/api/caixa/conversas/unread-count', route => failed
    ? route.fulfill({status:503}) : route.fulfill({json:{total_unread:19}}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => { sessionStorage.setItem('koma_active_tab','inicio'); sessionStorage.setItem('koma_active_subtab','resumo'); });
  await page.goto('/?view=caixa');
  const entry = page.getByRole('region',{name:'Agora'}).getByRole('button',{name:/Conversas.*19 mensagens não lidas/});
  await expect(entry).toBeVisible();
  failed = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(entry).toContainText('Contagem desatualizada');
  failed = false;
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(entry).not.toContainText('Contagem desatualizada');
  await entry.click();
  await expect(page.getByRole('dialog',{name:'Central de Mensagens dos Pedidos'})).toBeVisible();
});

test('Hoje inicia gráficos junto da consulta e preserva os KPIs enquanto o módulo carrega', async ({ page }, info) => {
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  let releaseSummary!: () => void;
  let releaseModule!: () => void;
  let summaryStarted = false;
  let moduleStarted = false;
  const summaryGate = new Promise<void>(resolve => { releaseSummary = resolve; });
  const moduleGate = new Promise<void>(resolve => { releaseModule = resolve; });
  await page.route('**/relatorios/hoje', async route => {
    summaryStarted = true;
    await summaryGate;
    await route.fulfill({json: fixture});
  });
  await page.route(/\/(?:src\/components\/caixa\/hoje\/CashierHojeMes\.tsx|assets\/CashierHojeMes-[^/]+\.js)(?:\?.*)?$/, async route => {
    moduleStarted = true;
    await moduleGate;
    await route.continue();
  });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => { sessionStorage.setItem('koma_active_tab','inicio'); sessionStorage.setItem('koma_active_subtab','resumo'); });
  try {
    await page.goto('/?view=caixa', { waitUntil: 'domcontentloaded' });
    await expect.poll(() => summaryStarted && moduleStarted).toBeTruthy();
    releaseSummary();
    await expect(page.getByRole('region',{name:'Hoje',exact:true}).getByText('Recebido hoje')).toBeVisible();
    await expect(page.getByRole('status',{name:'Carregando o mês'})).toBeVisible();
    releaseModule();
    await expect(page.getByRole('region',{name:'O mês',exact:true})).toBeVisible();
    await expect(page.getByRole('status',{name:'Carregando o mês'})).toHaveCount(0);
  } finally {
    releaseSummary();
    releaseModule();
  }
});

test('curva compara horário e não apresenta realizado futuro', async ({ page }, info) => {
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', route => route.fulfill({json:fixture}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.goto('/?view=caixa');
  await expect(page.getByRole('slider',{name:'Inspecionar horário'})).toBeVisible();
  await expect(page.getByRole('img',{name:/Curva de recebimentos acumulados/})).toBeVisible();
  expect(await page.locator('.cashier-content').evaluate(el=>el.scrollTop)).toBe(0);
  const range=page.getByRole('slider',{name:/Inspecionar horário/});
  await range.focus(); await page.keyboard.press('End');
  await expect(page.getByText('Hoje —',{exact:true})).toBeVisible();
  await expect(range).toHaveAttribute('aria-valuetext','24:00');
});

test('Hoje reserva a faixa mensal e de origem desde o primeiro carregamento', async ({page}, info) => {
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/relatorios/hoje', async route => { await gate; await route.fulfill({json:fixture}); });
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => { sessionStorage.setItem('koma_active_tab','inicio'); sessionStorage.setItem('koma_active_subtab','resumo'); });
  let reserved = 0;
  try {
    await page.goto('/?view=caixa', {waitUntil:'domcontentloaded'});
    await expect(page.getByRole('status',{name:'Carregando o mês'})).toBeVisible();
    await expect(page.getByRole('status',{name:'Carregando origem e pagamento'})).toBeVisible();
    await expect(page.getByRole('region',{name:'O mês · Meta'})).toBeVisible();
    await expect(page.getByRole('status',{name:'Carregando meta'})).toBeVisible();
    reserved=(await page.locator('#hoje-goal > div').boundingBox())!.height;
    expect(reserved).toBeGreaterThanOrEqual(244);
    await expect(page.getByText('R$ 0,00',{exact:true})).toHaveCount(0);
  } finally { release(); }
  await expect(page.getByRole('region',{name:'O mês',exact:true})).toBeVisible();
  await expect(page.getByRole('region',{name:'Ritmo da meta mensal'})).toBeVisible();
  await expect(page.getByRole('status',{name:'Carregando meta'})).toHaveCount(0);
  const resolved=(await page.locator('#hoje-goal > div').boundingBox())!.height;
  expect(Math.abs(resolved-reserved)).toBeLessThanOrEqual(40);
});

test('a seta assume a leitura mesmo com o ponteiro parado e o dia segue ao trocar de métrica', async ({page}, info) => {
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/relatorios/hoje', route => route.fulfill({json:fixture}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => { sessionStorage.setItem('koma_active_tab','inicio'); sessionStorage.setItem('koma_active_subtab','resumo'); });
  await page.goto('/?view=caixa');
  const month = page.getByRole('region', {name:'O mês',exact:true});
  const bar = (day:string) => month.getByRole('button',{name:new RegExp(day + '/08:')});
  if (info.project.name === 'desktop-1366') {
    await bar('15').focus();
    await bar('17').hover();
    await expect(month.getByRole('tooltip')).toContainText('17/08');
    await page.keyboard.press('ArrowRight');
    await expect(bar('16')).toBeFocused();
    await expect(month.getByRole('tooltip')).toHaveCount(0);
  } else {
    await bar('16').tap();
  }
  await expect(month.getByRole('status')).toContainText('16/08');
  await expect(month.getByRole('status')).toContainText(/200,00.*2 contas.*100,00/);
  await month.getByRole('button',{name:/Ticket médio/}).click();
  await expect(bar('16')).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('region',{name:'Ritmo da meta mensal'})).toContainText('da meta');
  await expect(month.getByRole('group').locator('button[tabindex="0"]')).toHaveCount(1);
  await bar('16').press('End');
  await expect(month.getByRole('status')).toContainText('Hoje parcial');
  await bar('17').press('Home');
  await expect(month.getByRole('status')).toContainText('15/08');
});

test('XmR usa oito semanas e diferencia turno sem venda de abertura desconhecida', async ({page}, info) => {
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  const historico = Array.from({length:56}, (_,i) => {
    const data = new Date(Date.UTC(2026,11,24-56+i)).toISOString().slice(0,10);
    const count = data.endsWith('-22') ? 0 : 3 + (i * 13) % 17;
    return {data, total: count * 20, quantidade_pedidos: count, aberto: true};
  }).filter(row => row.data !== '2026-12-23');
  const dias = [...historico.filter(row => row.data >= '2026-12-01'),
    {data:'2026-12-23', total:0, quantidade_pedidos:0},
    {data:'2026-12-24', total:0, quantidade_pedidos:0}];
  const recebido = dias.reduce((s,d)=>s+d.total,0);
  await page.route('**/relatorios/hoje', route => route.fulfill({json:{
    ...fixture, corte_local:'2026-12-24T03:41:00-03:00', alertas:[], mes_anterior:{recebido:6100,pedidos:305,ticket_medio:20,fim:'2026-11-24'},
    hoje:{recebido:0,pedidos:0,ticket_medio:0},
    ritmo:{amostras:8,mediana:0,p25:0,p75:0,metodo:'mesmo_dia_semana_mesmo_horario',curva:[]},
    mes:{...fixture.mes, inicio:'2026-12-01', recebido, pedidos:recebido/20, ticket_medio:20,
      historico, dias, meta:{valor:10000,percentual:recebido/100},variacao_recebido_pct:null,
      origens:[{id:'cardapio',valor:recebido,percentual:100}],
      pagamentos:[{id:'dinheiro',valor:recebido*.4,percentual:40},{id:'pix',valor:recebido*.6,percentual:60}]},
  }}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(theme => {
    localStorage.setItem('@koma:theme',theme);
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
  }, info.project.name==='mobile-390'?'light':'dark');
  await page.goto('/?view=caixa');
  const month = page.getByRole('region',{name:'O mês',exact:true});
  await month.getByRole('button',{name:/22\/12:/}).click();
  await expect(month.getByRole('status')).toContainText('Turno aberto sem recebimentos');
  const zeroButton = month.getByRole('button',{name:/22\/12:/});
  await expect(zeroButton).toHaveAttribute('aria-pressed','true');
  await expect(zeroButton).toHaveCSS('background-color','rgba(0, 0, 0, 0)');
  const width = await month.getByRole('button',{name:/22\/12:/}).evaluate(el => el.getBoundingClientRect().width);
  expect(width).toBeGreaterThanOrEqual(24);
  await expect(month.getByText(/Faixa típica · dias úteis/)).toBeVisible();
  await month.getByRole('button',{name:/23\/12:/}).click();
  await expect(month.getByRole('status')).toContainText('abertura não confirmada');
  if (process.env.KOMA_HOJE_SCREENSHOTS) {
    await mkdir(process.env.KOMA_HOJE_SCREENSHOTS,{recursive:true});
    await month.evaluate(el => el.scrollIntoView({block:'start'}));
    await page.screenshot({path:process.env.KOMA_HOJE_SCREENSHOTS + '/mes-' + info.project.name + '.png'});
  }
  await month.getByRole('button',{name:/Contas com recebimento/}).click();
  await expect(month.getByText(/Limite inferior teórico|Inferior -/)).toHaveCount(0);
  await expect(month.getByText(/^0 a .*média/)).toBeVisible();
  const zero = month.getByRole('button',{name:/23\/12:/});
  await expect(zero.locator('[data-day-bar]')).toHaveCSS('height', '0px');
  await expect(zero).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  await expect(page.getByRole('slider',{name:'Inspecionar horário'})).toHaveCount(0);
  await month.getByRole('button',{name:/20\/12:/}).click();
  await expect(month.getByText(/Referência inicial · fins de semana/)).toBeVisible();
  await month.getByRole('button',{name:/Ticket médio/}).click();
  await expect(month.getByText(/Referência inicial/)).toHaveCount(0);
});

test('ritmo horário mantém o corte fixo e permite inspecionar sem preencher o futuro', async ({page},info) => {
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  const curva_horaria = Array.from({length:25}, (_, i) => ({
    minuto:60*i, mediana:i*10, p25:i*8, p75:i*14, recebido:i > 12 ? null : i*11,
  }));
  await page.route('**/relatorios/hoje', route => route.fulfill({json:{
    ...fixture, hoje:{recebido:132,pedidos:1,ticket_medio:132},
    ritmo:{...fixture.ritmo, mediana:120,p25:96,p75:168,curva_horaria},
  }}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(theme => {
    localStorage.setItem('@koma:theme',theme);
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
  }, info.project.name === 'mobile-390' ? 'light' : 'dark');
  await page.goto('/?view=caixa');
  await expect(page.getByRole('slider',{name:'Inspecionar horário'})).toBeVisible();
  const slider=page.getByRole('slider',{name:'Inspecionar horário'});
  await slider.press('ArrowRight');
  await expect(slider).toHaveAttribute('aria-valuetext','13:00');
  await expect(page.getByText('Hoje —',{exact:true})).toBeVisible();
  await expect(page.getByText('Agora 12:00')).toBeVisible();
  const box = await slider.boundingBox();
  const graph = await page.getByRole('img',{name:/Curva de recebimentos/}).boundingBox();
  expect(box?.width).toEqual(graph?.width);
  const position = {x:Math.round(box!.width/4),y:35};
  if (info.project.name==='desktop-1366') await slider.hover({position});
  else await slider.tap({position});
  await expect(slider).toHaveAttribute('aria-valuetext','06:00');
  await expect(page.getByText('Agora 12:00')).toBeVisible();
  if (process.env.KOMA_HOJE_SCREENSHOTS) {
    await mkdir(process.env.KOMA_HOJE_SCREENSHOTS,{recursive:true});
    await page.screenshot({path:process.env.KOMA_HOJE_SCREENSHOTS + '/ritmo-' + info.project.name + '.png'});
  }
  await slider.press('Escape');
  await expect(slider).toHaveAttribute('aria-valuetext','12:00');
});

test('erro na leitura de Hoje permite nova tentativa sem simular zero', async ({page},info) => {
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  let fail = true;
  await page.route('**/relatorios/hoje', route => fail ? route.fulfill({status:503}) : route.fulfill({json:fixture}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.goto('/?view=caixa');
  const day = page.getByRole('region', {name:'Hoje',exact:true});
  await expect(day.getByRole('alert')).toBeVisible();
  await expect(day).not.toContainText(/R\$\s*0/);
  fail = false;
  await day.getByRole('button',{name:'Tentar novamente'}).click();
  await expect(day).toContainText(/R\$\s*130/);
  await expect(page.getByRole('region',{name:'O mês',exact:true})).toBeVisible();
});

test('corte e última leitura sobrevivem a falha de atualização e à reconexão', async ({page},info) => {
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  let fail = false;
  await page.route('**/relatorios/hoje', route => fail ? route.fulfill({status:503}) : route.fulfill({json:fixture}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
  });
  await page.goto('/?view=caixa');
  const day = page.getByRole('region', {name:'Hoje',exact:true});
  await expect(day).toContainText('Até 17/08 às 12:00');
  const read = day.getByText(/Leitura às/);
  const stamp = await read.getAttribute('datetime');
  expect(stamp).toBeTruthy();
  fail = true;
  await page.evaluate(() => window.dispatchEvent(new Event('koma_cash_updated')));
  const stale = day.getByText(/Falha ao atualizar/);
  await expect(stale).toBeVisible();
  await expect(read).toHaveAttribute('datetime', stamp!);
  await expect(day).toContainText(/R\$\s*130/);
  await expect(page.getByText('2 ingredientes com estoque baixo')).toBeVisible();
  fail = false;
  await day.getByRole('button',{name:'Tentar novamente'}).click();
  await expect(read).not.toHaveAttribute('datetime', stamp!);
  await page.evaluate(() => window.dispatchEvent(new Event('offline')));
  await expect(stale).toBeVisible();
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(stale).toHaveCount(0);
});

test('Relance mantém prioridades, status do trilho e busca por teclado', async ({page},info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/relatorios/hoje', route => route.fulfill({json:{
    ...fixture, hoje:{recebido:0,pedidos:0,ticket_medio:0},
    mes:{...fixture.mes,recebido:300,pedidos:3,ticket_medio:100,meta:{valor:500,percentual:60},dias:[...fixture.mes.dias.slice(0,2),{data:'2026-08-17',total:0,quantidade_pedidos:0}],origens:[{id:'cardapio',valor:300,percentual:100}],pagamentos:[{id:'pix',valor:300,percentual:100}]}
  }}));
  await page.route('**/api/online-orders/control', route => route.fulfill({json:{
    paused:true,counts:{active:0},level:'paused'
  }}));
  await page.route('**/caixa/turno/atual', route => route.fulfill({json:null}));
  await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({json:null}));
  await page.route('**/api/caixa/conversas/unread-count', route => route.fulfill({json:{
    total_unread:15, active_unread:2, oldest_active_at:new Date(Date.now()-1200000).toISOString()
  }}));
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
  });
  await page.goto('/?view=caixa');
  const today = page.locator('.cashier-today');
  await expect(today.getByText('Pausada',{exact:true})).toBeInViewport();
  await expect(today.getByRole('button',{name:'Reabrir loja'})).toHaveCount(1);
  await expect(today.getByText(/Não lida mais antiga/)).toBeInViewport();
  await expect(today.getByRole('region',{name:'Ritmo da meta mensal'})).toBeVisible();
  await expect(today.getByText(/vs. típico/)).toBeVisible();
  await expect(today.getByRole('slider')).toHaveCount(0);
  await expect(today.getByRole('region',{name:'De onde vem'}).locator('[style*="width: 100%"]')).toHaveCount(0);
  const capture = async (name:string) => {
    if (process.env.KOMA_HOJE_SCREENSHOTS) {
      await mkdir(process.env.KOMA_HOJE_SCREENSHOTS,{recursive:true});
      await page.screenshot({path:process.env.KOMA_HOJE_SCREENSHOTS+'/'+name+'-'+info.project.name+'.png', animations:'disabled'});
    }
  };
  await capture('prioridades');
  if (page.viewportSize()!.width >= 1024) {
    const distribution = today.getByRole('region',{name:'Origem e pagamento'});
    const firstList = distribution.getByRole('region',{name:'De onde vem'});
    const [listBox,panelBox] = await Promise.all([firstList.boundingBox(),firstList.locator('..').boundingBox()]);
    expect(listBox && panelBox && listBox.y - panelBox.y <= 2).toBeTruthy();
    await page.getByRole('button',{name:'Recolher menu'}).click();
    const sidebar = page.locator('.cashier-sidebar:visible');
    await expect(sidebar.getByRole('button',{name:/Conversas · 2/})).toHaveCount(0);
    await expect(page.locator('#btn-caixa-conversas-drawer')).toBeVisible();
    await expect(page.locator('#btn-caixa-conversas-drawer')).toContainText('2');
    await expect(sidebar.getByRole('button',{name:/Turno atual/})).toBeVisible();
    await expect(sidebar.locator('#online-orders-emergency-trigger')).toBeVisible();
    await sidebar.getByRole('button',{name:'Buscar tela ou função'}).hover();
    const tip = page.getByRole('tooltip');
    await expect(tip.getByText('Buscar',{exact:true})).toBeVisible();
    await expect(tip.getByText('Ctrl K',{exact:true})).toBeVisible();
    await capture('trilho');
    await page.reload();
    await expect(page.getByRole('button',{name:'Expandir menu'})).toBeVisible();
  }
  const trigger = page.locator('#btn-caixa-conversas-drawer:visible, [data-cashier-chat-entry]:visible');
  await trigger.focus();
  await page.keyboard.press('Control+k');
  const search = page.getByRole('combobox',{name:'Pesquisar funções do KÔMA'});
  await expect(search).toBeFocused();
  await expect(page.getByText('Ações',{exact:true})).toBeVisible();
  await capture('paleta');
  await search.press('Escape');
  await expect(trigger).toBeFocused();
  await today.getByRole('button',{name:'Reabrir loja'}).click();
  await expect(page.getByText('Reabrir cardápio online',{exact:true})).toBeVisible();
});

test('Comando prioriza pausa, mostra zero confirmado e separa espera de leitura', async ({page}, info)=>{
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.routeWebSocket(/\/ws\//,socket=>socket.onMessage(()=>{}));
  await page.route('**/relatorios/hoje',route=>route.fulfill({json:fixture}));
  await page.route('**/api/online-orders/control',route=>route.fulfill({json:{paused:true,pause_reason:'Equipe reduzida',pause_started_at:'2026-08-17T11:00:00-03:00',pause_actor:'Operador QA',pause_until:null,counts:{active:0}}}));
  await page.route('**/api/caixa/conversas/unread-count',route=>route.fulfill({json:{active_unread:0,oldest_active_at:null,active_waiting_conversations:2,oldest_waiting_at:'2026-08-17T11:15:00-03:00'}}));
  await seedCashierSession(page);
  await page.addInitScript(()=>sessionStorage.setItem('koma_active_tab','inicio'));
  await page.goto('/?view=caixa');
  const command=page.getByRole('region',{name:'Agora',exact:true});
  await expect(command.getByText('Equipe reduzida',{exact:false})).toBeVisible();
  await expect(command.getByText('Operador QA',{exact:false})).toBeVisible();
  await expect(command.getByRole('button',{name:'Reabrir loja'})).toHaveCount(1);
  await expect(command.getByText('2 aguardando resposta',{exact:true})).toBeVisible();
  await expect(command.getByText('0 mensagens não lidas',{exact:false})).toBeVisible();
  await expect(command.getByLabel('Nenhum pedido aguardando aceite')).toBeVisible();
  await expect(page.getByRole('region',{name:'Ritmo da meta mensal'})).toHaveCount(1);
});

test('Resposta da equipe atualiza espera via SSE sem modificar as mensagens não lidas', async ({page}, info) => {
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.routeWebSocket(/\/ws\//,socket=>socket.onMessage(()=>{}));
  await page.route('**/relatorios/hoje',route=>route.fulfill({json:fixture}));
  let waiting=1;
  let reads=0;
  await page.route('**/api/caixa/conversas/unread-count',route=>{
    reads++;
    return route.fulfill({json:{active_unread:2,oldest_active_at:new Date(Date.now()-2000).toISOString(),active_waiting_conversations:waiting,oldest_waiting_at:waiting?new Date(Date.now()-2000).toISOString():null}});
  });
  await seedCashierSession(page);
  await page.addInitScript(()=>{
    sessionStorage.setItem('koma_active_tab','inicio');
    const original=window.fetch.bind(window);
    window.fetch=(input,init)=>{
      const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
      if(!url.includes('/api/caixa/conversas/events')) return original(input,init);
      const stream=new ReadableStream<Uint8Array>({start(controller) {
        (window as any).__sendStaffReply=()=>controller.enqueue(new TextEncoder().encode('event: new_message\ndata: {"id":"qa-staff-reply","sender_type":"staff"}\n\n'));
      }});
      return Promise.resolve(new Response(stream,{headers:{'content-type':'text/event-stream'}}));
    };
  });
  await page.goto('/?view=caixa');
  const command=page.getByRole('region',{name:'Agora',exact:true});
  await expect(command.getByText('1 aguardando resposta',{exact:true})).toBeVisible();
  await expect(command.getByText(/2 mensagens não lidas/)).toBeVisible();
  await expect.poll(()=>page.evaluate(()=>typeof (window as any).__sendStaffReply)).toBe('function');
  const prior=reads;
  waiting=0;
  await page.evaluate(()=>(window as any).__sendStaffReply());
  await expect(command.getByText('0 aguardando resposta',{exact:true})).toBeVisible();
  await expect(command.getByText(/2 mensagens não lidas/)).toBeVisible();
  expect(reads).toBeGreaterThan(prior);
});
