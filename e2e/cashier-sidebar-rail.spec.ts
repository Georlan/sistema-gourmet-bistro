import { expect, test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const fixture = { hoje: { recebido: 130, pedidos: 1, ticket_medio: 130 }, ontem: { recebido: 80, pedidos: 1, ticket_medio: 80 }, variacao_recebido_pct: 62.5, corte_local: '2026-08-17T12:00:00-03:00', fuso: 'America/Fortaleza', ritmo: {amostras:4,mediana:80,p25:60,p75:100,metodo:'mesmo_dia_semana_mesmo_horario',curva:[{minuto:0,recebido:0,mediana:0,p25:0,p75:0},{minuto:720,recebido:130,mediana:80,p25:60,p75:100},{minuto:1440,recebido:null,mediana:400,p25:250,p75:550}]}, financeiro_disponivel: true, ativacao: null, alertas: [{id:'estoque_minimo',quantidade:2}],
mes: { recebido: 430, pedidos: 4, ticket_medio: 107.5, inicio: '2026-08-01', variacao_recebido_pct: 20, meta: { valor: 500, percentual: 86 }, origens: [{id:'cardapio',valor:330,percentual:76.7},{id:'balcao',valor:100,percentual:23.3}], pagamentos: [{id:'pix',valor:330,percentual:76.7},{id:'dinheiro',valor:100,percentual:23.3}], dias: [
  { data: '2026-08-15', total: 100, quantidade_pedidos: 1 },
  { data: '2026-08-16', total: 200, quantidade_pedidos: 2 },
  { data: '2026-08-17', total: 130, quantidade_pedidos: 1 },
] }, mes_anterior: { recebido: 358.33, pedidos: 3, ticket_medio: 119.44, fim: '2026-07-17' } };

const expected = ['inicio','operacao','financeiro','cardapio','cardapio_digital','estoque','clientes','relatorios','impressao_salao'];
test('trilho preserva sequência, estados, destinos e tooltip único',async({page},info)=>{
  test.skip(!['desktop-1366','mobile-360','mobile-390'].includes(info.project.name));
  const desktop=info.project.name==='desktop-1366';
  await mockCashierBackend(page); await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, s=>s.onMessage(()=>{}));
  await page.route('**/relatorios/hoje', route=>route.fulfill({json:fixture}));
  await page.route('**/api/online-orders/control', route=>route.fulfill({json:{paused:true,counts:{active:0},level:'paused'}}));
  await page.route('**/api/caixa/conversas/unread-count', route=>route.fulfill({json:{total_unread:7}}));
  await page.route('**/caixa/turno/atual',route=>route.fulfill({json:null}));
  await page.route('**/caixa/turno-atual/resumo',route=>route.fulfill({json:null}));
  await page.addInitScript(()=>{localStorage.setItem('@koma:theme','dark');sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.goto('/?view=caixa');
  if(!desktop)await page.getByRole('button',{name:'Abrir menu principal'}).click();
  const sidebar=page.locator('.cashier-sidebar:visible');
  const header=sidebar.locator('.cashier-sidebar__header');
  await expect(header.getByRole('button',{name:/Turno atual: Caixa Fechado/})).toBeVisible();
  const dir=process.env.KOMA_RAIL_SCREENSHOTS;
  const capture=async(name:string)=>{if(!dir)return;await mkdir(dir,{recursive:true});await page.waitForTimeout(400);await page.screenshot({path:`${dir}/${info.project.name}-${name}.png`,animations:'disabled'});};
  await capture('expandido');
  await expect(header.getByRole('button',{name:'Buscar tela ou função'})).toBeVisible();
  await expect(sidebar.locator('.cashier-sidebar__footer #online-orders-emergency-trigger')).toHaveAttribute('data-paused','true');
  await expect(header.getByRole('button',{name:'Abrir conta e preferências'})).toHaveCount(0);
  const sequence=()=>sidebar.locator('[data-navigation-id]').evaluateAll(items=>items.map(n=>n.getAttribute('data-navigation-id')));
  expect(await sequence()).toEqual(expected);
  const chat=sidebar.locator('[data-navigation-id="conversas"]');
  await expect(chat).toHaveCount(0);
  await expect(page.locator('#btn-caixa-conversas-drawer')).toBeVisible();
  await expect(page.locator('#btn-caixa-conversas-drawer')).toContainText('7');
  await expect(sidebar.locator('[data-navigation-id="cardapio_digital"] [data-availability-status]')).toHaveAttribute('data-availability-status','pausada');
  if(desktop){
    await sidebar.getByRole('button',{name:'Recolher menu'}).click();
    await expect(sidebar.getByRole('button',{name:'Expandir menu'})).toBeVisible();
    expect(await sequence()).toEqual(expected);
    await capture('trilho');
    const sales=sidebar.locator('[data-navigation-id="operacao"]'); await sales.hover();
    const tooltip=page.getByRole('tooltip');await expect(tooltip).toContainText('Pedidos');
    const node=await tooltip.elementHandle();await capture('hover-meio');
    const reports=sidebar.locator('[data-navigation-id="relatorios"]');await reports.hover();
    await expect(tooltip).toContainText('Relatórios');expect(await node!.evaluate(el=>el.isConnected)).toBe(true);
    const settings=sidebar.locator('[data-navigation-id="impressao_salao"]');await settings.focus();await page.keyboard.press('Tab');await page.keyboard.press('Shift+Tab');await expect(settings).toBeFocused();await expect(tooltip).toContainText('Configurações');
    await capture('tooltip-rodape');await page.keyboard.press('Escape');await expect(tooltip).toHaveCount(0);
    await page.keyboard.press('Control+k');await expect(page.getByRole('dialog')).toBeVisible();await page.keyboard.press('Escape');
  }
  await page.getByRole('button',{name:'Abrir conta e preferências',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Conta e preferências'})).toBeVisible();
  await page.keyboard.press('Escape');await expect(desktop ? page.getByRole('button',{name:'Abrir conta e preferências',exact:true}) : page.getByRole('button',{name:'Abrir menu principal'})).toBeFocused();
});
