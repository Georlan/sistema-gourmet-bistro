import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const fixture = { hoje: { recebido: 130, pedidos: 1, ticket_medio: 130 }, ontem: { recebido: 80, pedidos: 1, ticket_medio: 80 }, variacao_recebido_pct: 62.5, corte_local: '2026-08-17T12:00:00-03:00', fuso: 'America/Fortaleza', ritmo: {amostras:4,mediana:80,p25:60,p75:100,metodo:'mesmo_dia_semana_mesmo_horario',curva:[{minuto:0,recebido:0,mediana:0,p25:0,p75:0},{minuto:720,recebido:130,mediana:80,p25:60,p75:100},{minuto:1440,recebido:null,mediana:400,p25:250,p75:550}]}, financeiro_disponivel: true, ativacao: null, alertas: [{id:'estoque_minimo',quantidade:2}],
mes: { recebido: 430, pedidos: 4, ticket_medio: 107.5, inicio: '2026-08-01', variacao_recebido_pct: 20, meta: { valor: 500, percentual: 86 }, origens: [{id:'cardapio',valor:330,percentual:76.7},{id:'balcao',valor:100,percentual:23.3}], pagamentos: [{id:'pix',valor:330,percentual:76.7},{id:'dinheiro',valor:100,percentual:23.3}], dias: [
  { data: '2026-08-15', total: 100, quantidade_pedidos: 1 },
  { data: '2026-08-16', total: 200, quantidade_pedidos: 2 },
  { data: '2026-08-17', total: 130, quantidade_pedidos: 1 },
] }, mes_anterior: { recebido: 358.33, pedidos: 3, ticket_medio: 119.44, fim: '2026-07-17' } };

test('menu oito áreas e acesso preservado',async({page},info)=>{
  test.skip(!['desktop-1366','mobile-360','mobile-390'].includes(info.project.name));
  const desktop=info.project.name==='desktop-1366';
  await mockCashierBackend(page); await seedCashierSession(page);
  await page.route('**/relatorios/hoje', route=>route.fulfill({json:fixture}));
  await page.routeWebSocket(/\/ws\//, s=>s.onMessage(()=>{}));
  await page.route('**/caixa/turno/atual',route=>route.fulfill({json:null}));
  await page.route('**/caixa/turno-atual/resumo',route=>route.fulfill({json:null}));
  await page.route('**/api/online-orders/control', route=>route.fulfill({json:{paused:true,counts:{active:0},level:'paused'}}));
  await page.route('**/api/caixa/conversas/unread-count', route=>route.fulfill({json:{total_unread:7}}));
  await page.addInitScript(()=>{localStorage.setItem('@koma:theme','dark');sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.goto('/?view=caixa');
  const menu=async()=>{if(!desktop)await page.getByRole('button',{name:'Abrir menu principal'}).click();};
  await menu();
  const sidebar=page.locator('.cashier-sidebar:visible');
  const dir=process.env.KOMA_MENU_SCREENSHOTS!;
  const capture=async(name:string)=>{if(!dir)return;await mkdir(dir,{recursive:true});await page.waitForTimeout(300);await page.screenshot({path:`${dir}/${info.project.name}-${name}.png`,animations:'disabled'});};
  await expect(sidebar.getByRole('button',{name:'Pedidos',exact:true})).toBeVisible();
  await expect(sidebar.locator('[data-navigation-id="conversas"]')).toHaveCount(0);
  await expect(page.locator('#btn-caixa-conversas-drawer')).toBeVisible();
  await expect(sidebar.locator('.cashier-sidebar__header')).toHaveAttribute('data-shift-state','closed');
  await expect(sidebar.locator('.cashier-shift-card.is-closed')).toHaveCSS('background-color','rgb(75, 34, 43)');
  await expect(sidebar.locator('.cashier-sidebar__header')).toHaveCSS('background-color','rgb(75, 34, 43)');
  expect(await sidebar.locator('[data-navigation-id]').evaluateAll(nodes=>nodes.map(n=>n.getAttribute('data-navigation-id')))).toEqual(['inicio','operacao','financeiro','cardapio','cardapio_digital','estoque','clientes','relatorios','impressao_salao']);
  await expect(page.locator('.cashier-today')).toContainText('R$');
  if(desktop) await expect(sidebar.locator('[data-navigation-id="relatorios"]')).toBeInViewport({ratio:1});
  await expect(sidebar.locator('.cashier-nav-children')).toHaveCount(0);
  if(!desktop) {
    expect(await sidebar.locator('.cashier-sidebar__content').evaluate(el=>el.scrollHeight-el.clientHeight)).toBeLessThanOrEqual(1);
    await sidebar.locator('[data-navigation-id="relatorios"]').scrollIntoViewIfNeeded();
    await expect(sidebar.locator('[data-navigation-id="relatorios"]')).toBeInViewport();
    await capture('menu-gestao');
    await sidebar.evaluate(el=>el.scrollTop=0);
  }
  await capture('menu');
  if(desktop){
    await sidebar.getByRole('button',{name:'Recolher menu'}).click();
    await expect(sidebar.getByRole('button',{name:'Expandir menu'})).toBeVisible();
    await capture('trilho');
    await sidebar.locator('[data-navigation-id="operacao"]').hover();await expect(page.getByRole('tooltip')).toContainText('Pedidos');await capture('hover');
    await sidebar.locator('[data-navigation-id="relatorios"]').focus();
    await page.keyboard.press('Tab');
    await page.keyboard.press('Shift+Tab');
    await expect(page.getByRole('tooltip')).toContainText('Relatórios');
    await capture('foco');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('tooltip')).toHaveCount(0);
    await sidebar.getByRole('button',{name:'Expandir menu'}).click();
  }
  await sidebar.locator('[data-navigation-id="cardapio"]').click();
  const catalogNav=page.locator('.cashier-subnav');
  await expect(catalogNav.getByRole('button',{name:'Loja online',exact:true})).toHaveCount(0);
  await capture('catalogo');
  if(!desktop)await menu();
  await sidebar.locator('[data-navigation-id="cardapio_digital"]').click();
  await expect(catalogNav.getByRole('button',{name:'Horários e pedidos',exact:true})).toBeVisible();
  await capture('online');
  if(!desktop)await menu();
  const settingsToggle=sidebar.getByRole('button',{name:'Abrir subabas de Configurações',exact:true});
  if(desktop) {
    await settingsToggle.click();
    const children=sidebar.getByRole('group',{name:'Subabas de Configurações'});
    await expect(children.getByRole('button',{name:'Mesas',exact:true})).toBeVisible();
    await children.getByRole('button',{name:'Entregadores',exact:true}).scrollIntoViewIfNeeded();
    await expect(children.getByRole('button',{name:'Entregadores',exact:true})).toBeInViewport();
    await children.getByRole('button',{name:'Mesas',exact:true}).click();
  } else {
    await expect(settingsToggle).toHaveCount(0);
    await expect(sidebar.locator('.cashier-nav-children')).toHaveCount(0);
    await sidebar.getByRole('button',{name:'Configurações',exact:true}).click();
  }
  const settings=page.locator('.cashier-subnav');
  await expect(settings.getByRole('button',{name:'Geral',exact:true})).toHaveCount(0);
  await expect(settings.getByRole('button',{name:'Equipe',exact:true})).toHaveCount(0);
  await expect(settings.getByRole('button',{name:'Pessoas',exact:true})).toBeAttached();
  await capture('config');
  await settings.getByRole('button',{name:'Aparência',exact:true}).click();
  await expect(settings.getByRole('button',{name:'Aparência',exact:true})).toHaveAttribute('aria-current','page');
  await settings.getByRole('button',{name:'Pessoas',exact:true}).click();
  await expect(settings.getByRole('button',{name:'Mesas',exact:true})).toBeAttached();
  await settings.getByRole('button',{name:'Entregadores',exact:true}).click();
  await expect(settings.getByRole('button',{name:'Entregadores',exact:true})).toHaveAttribute('aria-current','page');
  if(!desktop) await menu();
  await capture('config-equipe');
  await sidebar.getByRole('button',{name:'Abrir conta e preferências',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Conta e preferências'})).toBeVisible();
  await capture('conta');
  await page.getByRole('button',{name:'Conta & assinatura',exact:true}).click();
  await expect(page.getByRole('heading',{name:'Conta & assinatura'})).toBeVisible();
});
