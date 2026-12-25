import { test, expect } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { cashierConfig, commands, mockCashierBackend } from './fixtures/cashier';

for (const theme of ['light','dark'] as const) {
test(`modelo presencial independente do online (${theme})`,async ({page},info)=>{
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  let types=['delivery','retirada'];
  const writes: unknown[]=[];
  const webTypes=['delivery','retirada'];
  let webWrites=0;
  await page.route('**/api/online-orders/control',route=>route.fulfill({json:{paused:false,pause_reason:null,pause_until:null,counts:{active:0},level:'normal',tipos_pedido_ativos:webTypes,effective_channels:Object.fromEntries(['delivery','retirada','consumo_local'].map(id=>[id,{configured:webTypes.includes(id),effective:!types.includes(id)?'unavailable':webTypes.includes(id)?'active':'disabled',available_for_configuration:types.includes(id)}]))}}));
  await page.route('**/api/online-orders/order-types',route=>{webWrites++;return route.fulfill({status:500,json:{detail:'No online write expected'}});});
  await page.route('**/caixa/configuracoes',route=>route.fulfill({json:{...cashierConfig,tipos_pedido_ativos:types}}));
  await page.route('**/caixa/configuracoes/atendimento-presencial',async route=>{
    expect(route.request().method()).toBe('PUT');
    const data=route.request().postDataJSON();
    expect(data.expected_order_types).toEqual(types);
    writes.push(data);
    types=data.enabled?['delivery','retirada','consumo_local']:['delivery','retirada'];
    return route.fulfill({json:{tipos_pedido_ativos:types}});
  });
  await page.route('**/comandas/detalhes/todos*',route=>route.fulfill({json:[]}));
  await page.routeWebSocket(/\/ws\//,socket=>socket.onMessage(()=>{}));
  await page.addInitScript(theme=>{
    sessionStorage.setItem('koma_caixa_token','qa-presencial-token');
    sessionStorage.setItem('token','qa-presencial-token');
    sessionStorage.setItem('koma_active_operational_portal','caixa');
    sessionStorage.setItem('koma_caixa_id','admin-e2e');
    sessionStorage.setItem('koma_caixa_name','Admin QA');
    sessionStorage.setItem('koma_caixa_role','admin');
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
    localStorage.setItem('@koma:theme',theme);
  },theme);
  await page.goto('/?view=caixa');
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme',theme);
  const row=page.locator('[data-channel="presencial"]');
  await expect(row.getByText('Desativado',{exact:true})).toBeVisible();
  await expect(row.getByText(/App Garçom depende do plano contratado/)).toBeVisible();
  await expect(page.locator('[data-channel="delivery"]').getByText('Ativo',{exact:true})).toBeVisible();
  await expect(page.locator('[data-channel="retirada"]').getByText('Ativo',{exact:true})).toBeVisible();
  await expect(page.locator('[data-channel="consumo_local"]').getByText('Indisponível',{exact:true})).toBeVisible();
  const capture=async (state:string)=>{
    if(!process.env.KOMA_PRESENCIAL_SCREENSHOTS)return;
    await mkdir(process.env.KOMA_PRESENCIAL_SCREENSHOTS,{recursive:true});
    await row.scrollIntoViewIfNeeded();
    await page.screenshot({path:`${process.env.KOMA_PRESENCIAL_SCREENSHOTS}/${state}-${theme}-${info.project.name}.png`});
  };
  await capture('dark-kitchen');
  await row.getByRole('button',{name:'Ativar atendimento presencial'}).click();
  await expect(row.getByText('Ativo',{exact:true})).toBeVisible();
  await expect(row.getByText(/Desativar impede novos atendimentos no salão/)).toBeVisible();
  await expect(page.locator('[data-channel="consumo_local"]').getByText(/Só pedidos pelo cardápio online/)).toBeVisible();
  await expect(page.locator('[data-channel="consumo_local"]').getByText('Desligado',{exact:true})).toBeVisible();
  await capture('salon');
  await row.getByRole('button',{name:'Desativar atendimento presencial'}).click();
  await expect(row.getByText('Desativado',{exact:true})).toBeVisible();
  expect(webWrites).toBe(0);
  expect(writes).toEqual([{enabled:true,expected_order_types:['delivery','retirada']},{enabled:false,expected_order_types:['delivery','retirada','consumo_local']}]);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth)).toBeTruthy();
});
}

test('pendência física permanece acessível após desativação; caixa não pode mudar configuração',async ({page},info)=>{
  test.skip(!['mobile-360','mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/caixa/configuracoes',route=>route.fulfill({json:{...cashierConfig,tipos_pedido_ativos:['delivery','retirada']}}));
  await page.route('**/comandas/detalhes/todos*',route=>route.fulfill({json:commands}));
  await page.addInitScript(()=>{
    sessionStorage.setItem('koma_caixa_token','qa-presencial-token');
    sessionStorage.setItem('token','qa-presencial-token');
    sessionStorage.setItem('koma_active_operational_portal','caixa');
    sessionStorage.setItem('koma_caixa_id','caixa-e2e');
    sessionStorage.setItem('koma_caixa_name','Caixa QA');
    sessionStorage.setItem('koma_caixa_role','caixa');
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
  });
  await page.goto('/?view=caixa');
  const row=page.locator('[data-channel="presencial"]');
  await expect(row.getByText('Desativado',{exact:true})).toBeVisible();
  await expect(row.getByText(/Pendências no salão/)).toBeVisible();
  await expect(row.getByRole('button',{name:'Ativar atendimento presencial'})).toHaveCount(0);
  await row.getByRole('button',{name:'Concluir pendências'}).click();
  await expect(page.getByRole('button',{name:'Salão',exact:true}).first()).toBeVisible();
  await expect(page.locator('[data-navigation-id="vendas_salao"][aria-current="page"]').first()).toBeVisible();
});

test('app Garçom mantém acesso ao consumo legado, sem novos lançamentos de salão',async ({page},info)=>{
  test.skip(!['mobile-390','desktop-1366'].includes(info.project.name));
  await mockCashierBackend(page);
  await page.route('**/caixa/configuracoes',route=>route.fulfill({json:{...cashierConfig,tipos_pedido_ativos:['delivery','retirada']}}));
  await page.route('**/comandas/detalhes/todos*',route=>route.fulfill({json:[commands[0]]}));
  await page.addInitScript(()=>{
    sessionStorage.setItem('koma_waiter_token','qa-waiter-model');
    sessionStorage.setItem('koma_active_operational_portal','garcom');
    sessionStorage.setItem('koma_waiter_id','garcom-e2e');
    sessionStorage.setItem('koma_waiter_name','Garçom QA');
    sessionStorage.setItem('koma_user_role','garcom');
  });
  await page.goto('/?view=garcom');
  await expect(page.getByRole('heading',{name:'Atendimento presencial desativado'})).toBeVisible();
  await expect(page.locator('#mesa-card-1')).toBeVisible();
  await expect(page.locator('#mesa-card-10')).toHaveCount(0);
  await page.locator('#mesa-card-1').click();
  await expect(page.getByRole('tab',{name:'Consumo',exact:true})).toBeVisible();
  await expect(page.getByRole('tab',{name:'Pedido (Cardápio)',exact:true})).toHaveCount(0);
});
