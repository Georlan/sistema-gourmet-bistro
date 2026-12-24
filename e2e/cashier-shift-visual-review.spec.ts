import {expect,test} from '@playwright/test';
import {mockCashierBackend,seedCashierSession} from './fixtures/cashier';
const summary={turno_id:'qa-turno',status:'aberto',operador_id:'qa',operador_nome:'Operador QA Nome Longo para Conferir',aberto_em:'2026-10-01T08:00:00-03:00',tempo_aberto_minutos:1853*60,turno_esquecido:true,saldo_inicial:100,total_vendas:1734567.89,total_dinheiro:100,total_pix:1234567.89,total_cartao:500000,total_sangrias:0,total_suprimentos:0,saldo_esperado_dinheiro:200,total_pedidos_pagos:10,atividades_recentes:[]};
const today={hoje:{recebido:130,pedidos:1,ticket_medio:130},corte_local:'2026-12-24T12:00:00-03:00',fuso:'America/Fortaleza',financeiro_disponivel:true,ativacao:null,alertas:[]};
for(const theme of ['light','dark']) {
 test(`Caixa/Hoje · estado e fechamento legíveis ${theme}`,async({page},info)=>{
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);await page.routeWebSocket(/\/ws\//,s=>s.onMessage(()=>{}));await seedCashierSession(page);
  await page.route('**/caixa/turno-atual/resumo',r=>r.fulfill({json:summary}));
  await page.route('**/relatorios/hoje',r=>r.fulfill({json:today}));
  await page.route('**/api/online-orders/control',r=>r.fulfill({json:{paused:false,counts:{active:0},level:'normal'}}));
  await page.route('**/api/caixa/conversas/unread-count',r=>r.fulfill({json:{active_unread:0,active_waiting_conversations:0}}));
  await page.addInitScript(t=>{localStorage.setItem('@koma:theme',t);sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo')},theme);
  await page.goto('/?view=caixa');
  const opened=page.getByRole('region',{name:'Agora',exact:true}).getByText('Caixa aberto',{exact:true});
  await expect(opened).toBeVisible();
  const openColor=await opened.evaluate(el=>({actual:getComputedStyle(el).color,semantic:getComputedStyle(el).getPropertyValue('--koma-success-text').trim()}));
  const openedText=await opened.locator('..').innerText();
  await page.screenshot({path:info.outputPath(`hoje-${theme}.png`)});
  await opened.locator('..').click();
  await expect(page.getByRole('heading',{name:'Caixa aberto',exact:true})).toBeVisible();
  const card=page.getByText('Recebido no Pix e cartões',{exact:true}).locator('..');
  await expect(card).toBeVisible();
  const metric=await card.innerText();
  const overflow=await card.evaluate(el=>Array.from(el.querySelectorAll('*')).some(n=>{const x=n as HTMLElement;return x.clientWidth>0&&x.scrollWidth>x.clientWidth+1&&getComputedStyle(x).overflowX==='hidden'}));
  const close=page.getByRole('button',{name:'Fechar caixa',exact:true});
  const closeColor=await close.evaluate(el=>getComputedStyle(el).backgroundColor);
  await page.screenshot({path:info.outputPath(`turno-${theme}.png`)});
  await close.click();
  const cash=page.locator('#closing-cash');await expect(cash).toBeVisible();await cash.fill('20000');
  await page.getByRole('button',{name:'Revisar fechamento'}).click();
  const dialog=page.getByRole('dialog',{name:'Confirmar fechamento?'});await expect(dialog).toBeVisible();
  const confirm=dialog.getByRole('button',{name:'Fechar caixa',exact:true});
  const confirmColor=await confirm.evaluate(el=>getComputedStyle(el).backgroundColor);
  const dialogOverflow=await dialog.evaluate(el=>el.scrollWidth>el.clientWidth+1);
  await page.screenshot({path:info.outputPath(`fechamento-${theme}.png`)});
  // No confirmation/write; only simulated navigation and presentation.
  expect(openedText).toContain('77 dias');
  expect(openColor.actual).toBe(await page.evaluate(v=>{const el=document.createElement('span');el.style.color=v;document.body.appendChild(el);const c=getComputedStyle(el).color;el.remove();return c;},openColor.semantic));
  expect(metric).toContain('1.234.567,89');
  expect(metric).toContain('500.000,00');
  expect(overflow).toBe(false);
  expect(closeColor).toBe('rgb(75, 34, 43)');
  expect(confirmColor).toBe('rgb(75, 34, 43)');
  expect(dialogOverflow).toBe(false);
 });
}

for(const theme of ['light','dark']) test(`Hoje · fechado vinho e ausência de falso verde ${theme}`,async({page},info)=>{
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);await page.routeWebSocket(/\/ws\//,s=>s.onMessage(()=>{}));await seedCashierSession(page);
  await page.route('**/caixa/turno/atual',r=>r.fulfill({json:null}));
  await page.route('**/caixa/turno-atual/resumo',r=>r.fulfill({json:null}));
  await page.route('**/relatorios/hoje',r=>r.fulfill({json:today}));
  await page.route('**/api/online-orders/control',r=>r.fulfill({json:{paused:false,counts:{active:0},level:'normal'}}));
  await page.route('**/api/caixa/conversas/unread-count',r=>r.fulfill({json:{active_unread:0,active_waiting_conversations:0}}));
  await page.addInitScript(t=>{localStorage.setItem('@koma:theme',t);sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo')},theme);
  await page.goto('/?view=caixa');
  const agora=page.getByRole('region',{name:'Agora',exact:true});
  const closed=agora.getByText('Caixa fechado',{exact:true});
  await expect(closed).toBeVisible();
  await expect(agora.getByText('Caixa aberto',{exact:true})).toHaveCount(0);
  await expect(closed).toHaveCSS('background-color','rgb(75, 34, 43)');
  await expect(closed).toHaveCSS('color','rgb(255, 243, 238)');
  await page.screenshot({path:info.outputPath(`hoje-fechado-${theme}.png`)});
});
