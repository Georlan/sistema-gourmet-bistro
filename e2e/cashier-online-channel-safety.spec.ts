import {expect, test} from '@playwright/test';
import {cashierConfig, mockCashierBackend, seedCashierSession} from './fixtures/cashier';

test('Canais web mantêm estado confirmado durante rede lenta e rejeitam alteração concorrente', async ({page}) => {
  await mockCashierBackend(page);
  await page.route('**/caixa/configuracoes', route => route.fulfill({json:{...cashierConfig, cardapio_online_addon:true}}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  const initial = ['delivery','retirada','consumo_local'];
  let configured = [...initial];
  let requests = 0;
  let reject = false;
  const payload = () => ({ paused:false, pause_reason:null, pause_until:null, max_active_orders:null, auto_pause:false, auto_accept:false,
    counts:{analise:0,pendente:0,producao:0,pronto:0,active:0}, capacity_ratio:null, level:'normal', tipos_pedido_ativos:configured,
    effective_channels:Object.fromEntries(initial.map(id => [id,{configured:configured.includes(id),effective:configured.includes(id)?'active':'disabled',available_for_configuration:true}])) });
  await page.route('**/api/online-orders/control', route => route.fulfill({json:payload()}));
  await page.route('**/api/online-orders/order-types', async route => {
    requests++;
    expect(new Set(route.request().postDataJSON().expected_types)).toEqual(new Set(configured));
    await new Promise(resolve => setTimeout(resolve, 280));
    if (reject) return route.fulfill({status:409,json:{detail:'Os canais mudaram.'}});
    configured=route.request().postDataJSON().tipos_pedido_ativos;
    await route.fulfill({json:payload()});
  });
  await page.route('**/relatorios/hoje', route => route.fulfill({json:{financeiro_disponivel:false,ativacao:null,alertas:[]}}));
  await seedCashierSession(page);
  await page.addInitScript(() => {sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.goto('/?view=caixa');
  const channel=page.locator('[data-channel="retirada"]');
  await expect(channel.getByText('Ativo',{exact:true})).toBeVisible();
  await channel.getByRole('button',{name:'Desligar'}).click();
  await expect(channel.getByText('Ativo',{exact:true})).toBeVisible();
  await expect(channel.getByRole('button',{name:'Desligar'})).toBeDisabled();
  await expect(channel.getByText('Desligado',{exact:true})).toBeVisible();
  await expect(channel.getByRole('button',{name:'Ligar'})).toBeEnabled();
  expect(requests).toBe(1);
  reject=true;
  await channel.getByRole('button',{name:'Ligar'}).click();
  await expect(channel.getByText('Desligado',{exact:true})).toBeVisible();
  await expect(page.getByRole('alert').filter({hasText:'Os canais mudaram'})).toBeVisible();
  await expect(channel.getByText('Desligado',{exact:true})).toBeVisible();
  expect(requests).toBe(2);
});
