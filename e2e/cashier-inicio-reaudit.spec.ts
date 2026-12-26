import { expect,test } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { mockCashierBackend,seedCashierSession } from './fixtures/cashier';

const finance={financeiro_disponivel:true,ativacao:null,alertas:[],corte_local:'2026-12-25T15:40:00-03:00',fuso:'America/Fortaleza',hoje:{recebido:130,pedidos:1,ticket_medio:130},mes:{recebido:530,pedidos:4,ticket_medio:132.5,inicio:'2026-12-01',variacao_recebido_pct:null,meta:null,dias:[{data:'2026-12-24',total:400,quantidade_pedidos:3},{data:'2026-12-25',total:130,quantidade_pedidos:1}]}};
for(const theme of ['dark','light'] as const){
 test(`Início operacional primeiro, avisos honestos, busca/dock e gráfico — ${theme}`,async({page},info)=>{
  test.skip(!['desktop-1366','mobile-360','mobile-390'].includes(info.project.name));
  const desktop=info.project.name==='desktop-1366';
  await mockCashierBackend(page);await seedCashierSession(page, { scopedTheme: true });
  await page.routeWebSocket(/\/ws\//,s=>s.onMessage(()=>{}));
  await page.route('**/relatorios/hoje',r=>r.fulfill({json:finance}));
  // This flow tests the actual panorama contract rather than the legacy
  // summary being misrepresented as a full response.
  await page.route('**/relatorios/inicio-panorama*',r=>{
    const params=new URL(r.request().url()).searchParams;
    return r.fulfill({json:{
      periodo:{inicio:params.get('data_inicio'),fim:params.get('data_fim'),hora_inicio:params.get('hora_inicio'),hora_fim:params.get('hora_fim'),inclui_hoje:true,parcial_ate:'15:40',corte_local:finance.corte_local,fuso:finance.fuso},
      comparacao:{inicio:'2026-11-01',fim:'2026-11-25',rotulo:'01/11 — 25/11',tem_base:false},
      kpis:{valor_total:{atual:530,anterior:0,variacao_pct:null,pedidos_atual:4,pedidos_anterior:0},ticket_medio:{atual:132.5,anterior:0,variacao_pct:null,pedidos_atual:4,pedidos_anterior:0}},
      series:{diario:[{data:'2026-12-24',bruto:400,estornos:0,liquido:400,pedidos:3},{data:'2026-12-25',bruto:130,estornos:0,liquido:130,pedidos:1,parcial:true}],diario_anterior:[],horario:[]},
      meta:null,composicao:[],origens:[]
    }});
  });
  const oldOrder={id:'old-qa',restaurante_id:99001,numero_pedido:901,tipo:'Delivery',identificador:'Pedido antigo QA',fechada:false,garcom_id:'caixa-e2e',valor_pago:0,delivery_status:'pendente',delivery_taxa:5,delivery_endereco:'Rua QA',delivery_forma_pagamento:'dinheiro',criado_em:new Date(Date.now()-90*60000).toISOString(),lancamentos:[{id:'launch-old-qa',origem:'cardapio',status:'pendente'}],itens:[{id:'item-old-qa',produto_id:'101',produto:{nome:'Prato QA'},preco_unit:42,pago:false,status:'preparando',lancamento_id:'launch-old-qa'}]};
  let mutations=0;
  await page.route('**/comandas/delivery/ativos',r=>r.fulfill({json:[oldOrder]}));
  await page.route('**/comandas/delivery/pendentes',r=>r.fulfill({json:[oldOrder]}));
  await page.route('**/comandas/old-qa/delivery/status?*',r=>{mutations++;return r.fulfill({status:400,json:{detail:'Não autorizado neste teste'}});});
  await page.route('**/api/online-orders/control',r=>r.fulfill({json:{paused:false,counts:{active:0},level:'normal',tipos_pedido_ativos:['delivery','retirada','consumo_local'],effective_channels:Object.fromEntries(['delivery','retirada','consumo_local'].map(id=>[id,{configured:true,effective:'active',available_for_configuration:true}]))}}));
  await page.route('**/api/caixa/conversas/unread-count',r=>r.fulfill({json:{total_unread:16,active_waiting_conversations:2,oldest_waiting_at:new Date(Date.now()-50*60000).toISOString()}}));
  await page.route('**/caixa/turno-atual/resumo',r=>r.fulfill({json:{status:'aberto',operador_nome:'Operador QA',saldo_esperado_dinheiro:100,tempo_aberto_minutos:3000,turno_esquecido:true,atividades_recentes:[]}}));
  let restricted=false;
  await page.route('**/payments/direct-pix/billing-status',r=>r.fulfill({json:{status:restricted?'restricted':'overdue',new_sales_allowed:!restricted,can_manage_billing:true,open_total:79.9,expected_amount:79.9,contract_acceptance_pending:false,payment_state:'pending'}}));
  await page.addInitScript(t=>{localStorage.setItem('@koma:theme:v2:caixa:99001',t);sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');},theme);
  await page.goto('/?view=caixa');
  const workspace=page.locator('.koma-hoje');
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Início');
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme',theme);
  await expect(workspace.locator('.koma-hoje__data')).toHaveText('25/12/2026');
  const operation=workspace.getByRole('region',{name:'Estado da operação'});
  await expect(operation).toContainText('Operador QA');
  await expect(operation).toContainText(/Dinheiro esperado: R\$\s*100,00/);
  await expect(workspace.getByText('2 dias 2h',{exact:false})).toHaveCount(1);
  await expect(workspace.getByText(/2 conversas aguardando/)).toBeVisible();
  await expect(workspace.getByText(/1 pedido aguardando aceite · há 1h/)).toBeVisible();
  await expect(workspace.getByRole('button',{name:'Revisar fila'})).toHaveCount(1);
  const badge=page.locator('#btn-caixa-conversas-drawer [role=status]');
  await expect(badge).toHaveText('16');await expect(badge).toBeInViewport();
  expect(await badge.evaluate(el=>el.getBoundingClientRect().width>0&&el.getBoundingClientRect().right<=innerWidth)).toBe(true);
  const billing=page.getByTestId('koma-billing-notice');
  await expect(workspace.locator('.koma-hoje__billing-slot').getByTestId('koma-billing-notice')).toHaveCount(1);
  await expect(billing).toHaveCount(1);
  expect(await billing.evaluate(el=>{const op=document.querySelector('[aria-label="Estado da operação"]')!;return Boolean(op.compareDocumentPosition(el)&Node.DOCUMENT_POSITION_FOLLOWING);})).toBe(true);
  const waiting=workspace.getByRole('region',{name:'Esperando por você'});
  await expect(waiting).toBeVisible();
  const panorama=workspace.getByRole('region',{name:'Panorama de vendas'});
  await expect(panorama).toBeVisible();
  await expect(panorama).toContainText(/R\$\s*530/);
  await expect(workspace.getByRole('button',{name:/Ver relatórios/})).toBeVisible();
  const updates=workspace.getByRole('region',{name:'Novidades e sugestões'});
  await expect(updates).toBeVisible();
  await expect(updates).not.toContainText(/#15/);
  if(!desktop){
    const dock=page.getByRole('navigation',{name:'Navegação móvel principal'});
    await expect(dock.getByRole('button',{name:'Início',exact:true})).toHaveAttribute('aria-current','page');
    await expect(dock.locator('button')).toHaveCount(6);
    for(const button of await dock.locator('button').all())expect(await button.evaluate(el=>el.getBoundingClientRect().width>=44&&el.getBoundingClientRect().height>=44)).toBe(true);
  }
  const path=process.env.KOMA_INICIO_SCREENSHOTS;
  if(path){await mkdir(path,{recursive:true});await workspace.locator('.koma-hoje__data').scrollIntoViewIfNeeded();await page.screenshot({path:`${path}/${info.project.name}-${theme}-top.png`,animations:'disabled'});
    await panorama.scrollIntoViewIfNeeded();await page.screenshot({path:`${path}/${info.project.name}-${theme}-finance.png`,animations:'disabled'});}
  const openSearch=async()=>{
    if(!desktop)await page.getByRole('button',{name:'Abrir menu principal'}).click();
    await page.getByRole('button',{name:'Buscar tela ou função'}).click();
    return page.getByRole('combobox',{name:'Pesquisar funções do KÔMA'});
  };
  for(const query of ['Início','Controle de canais']){
    const search=await openSearch();await search.fill(query);
    await expect(page.getByRole('option').first()).toContainText(query);
    await search.press('Enter');await expect(page.locator('.cashier-topbar h2')).toHaveText('Início');
  }
  await workspace.getByRole('button',{name:'Atender'}).click();
  await expect(page.locator('#cashier-chat-panel')).toBeVisible();
  await page.getByRole('button',{name:'Fechar conversas'}).click();
  await expect(page.locator('#cashier-chat-panel')).toHaveCount(0);
  await workspace.getByRole('button',{name:'Revisar fila'}).click();
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Pedidos');
  await expect(page.locator('.orders-pending-card')).toHaveCount(1);
  expect(mutations).toBe(0);
  await page.keyboard.press('Escape');
  const returnSearch=await openSearch();await returnSearch.fill('Início');await returnSearch.press('Enter');
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Início');
  // O Voltar do navegador restaura a posição do Início, sem trocar conta.
  await page.evaluate(mobile=>{const el=document.querySelector<HTMLElement>('.cashier-content')!; const target=mobile?window:el; target.dispatchEvent(new WheelEvent('wheel')); target.scrollTo(0,300);},!desktop);
  const position=()=>page.evaluate(mobile=>mobile?window.scrollY:document.querySelector<HTMLElement>('.cashier-content')!.scrollTop,!desktop);
  await expect.poll(position).toBeGreaterThan(desktop?10:200);
  const previousPosition=await position();
  // Use navigation already visible in the chrome, not a test-only URL.
  if(!desktop) await page.getByRole('navigation',{name:'Navegação móvel principal'}).getByRole('button',{name:'Pedidos',exact:true}).click();
  else await page.getByRole('button',{name:'Pedidos',exact:true}).first().click();
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Pedidos');
  await page.goBack();
  await expect(page.locator('.cashier-topbar h2')).toHaveText('Início');
  // A seção pode mudar de altura (dados/avisos em paralelo); preservar a região
  // de leitura e nunca voltar ao topo é o contrato, não o pixel de um layout antigo.
  await expect.poll(position).toBeGreaterThan(Math.max(3,previousPosition-100));
  await expect.poll(async()=>Math.abs((await position())-previousPosition)).toBeLessThan(desktop?4:100);
  restricted=true;await page.evaluate(()=>window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(page.getByTestId('koma-billing-trigger')).toHaveAttribute('data-restricted','true');
  await expect(workspace.locator('.koma-hoje__billing-slot').getByTestId('koma-billing-notice')).toHaveCount(0);
  await expect(billing).toHaveCount(1);
  if(!desktop)await expect(page.getByRole('navigation',{name:'Navegação móvel principal'}).getByRole('button',{name:'+ Pedido'})).toBeDisabled();
 });
}
