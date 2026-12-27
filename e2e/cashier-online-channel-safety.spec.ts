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
  let releaseFirst!: () => void;
  const firstResponse = new Promise<void>(resolve => { releaseFirst = resolve; });
  const payload = () => ({ paused:false, pause_reason:null, pause_until:null, max_active_orders:null, auto_pause:false, auto_accept:false,
    counts:{analise:0,pendente:0,producao:0,pronto:0,active:0}, capacity_ratio:null, level:'normal', tipos_pedido_ativos:configured,
    effective_channels:Object.fromEntries(initial.map(id => [id,{configured:configured.includes(id),effective:configured.includes(id)?'active':'disabled',available_for_configuration:true}])) });
  await page.route('**/api/online-orders/control', route => route.fulfill({json:payload()}));
  await page.route('**/api/online-orders/order-types', async route => {
    requests++;
    expect(new Set(route.request().postDataJSON().expected_types)).toEqual(new Set(configured));
    if (requests === 1) await firstResponse;
    if (reject) return route.fulfill({status:409,json:{detail:'Os canais mudaram.'}});
    configured=route.request().postDataJSON().tipos_pedido_ativos;
    await route.fulfill({json:payload()});
  });
  await page.route('**/relatorios/hoje', route => route.fulfill({json:{financeiro_disponivel:false,ativacao:null,alertas:[]}}));
  await seedCashierSession(page);
  await page.addInitScript(() => {sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.goto('/?view=caixa');
  const canais=page.locator('.koma-inicio__channels');
  await expect(canais).toBeVisible();
  if (!(await canais.evaluate(el => (el as HTMLDetailsElement).open))) {
    await canais.getByText('Gerenciar canais',{exact:true}).click();
  }
  const channel=page.locator('[data-channel="retirada"]');
  await expect(channel.getByText('Ativo',{exact:true})).toBeVisible();
  await channel.getByRole('button',{name:'Desligar'}).click();
  await expect(channel.getByText('Ativo',{exact:true})).toBeVisible();
  await expect(channel.getByRole('button',{name:'Desligar'})).toBeDisabled();
  releaseFirst();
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

// iFood returned 201 in the sandbox but the readback contained no interruption.
// A failed confirmation must not become a success or an invitation to repeat POST.
test("Merchant mantém alteração incerta bloqueada após nova leitura", async ({page}) => {
  await mockCashierBackend(page);
  await page.route("**/caixa/configuracoes", route => route.fulfill({json:{...cashierConfig, cardapio_online_addon:true}}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route("**/api/integracoes/canais/ifood", route => route.fulfill({json:{
    provider:"ifood", connection:{state:"conectado", environment:"test", merchant_query_enabled:true, merchant_name:"Loja QA"},
    payment_mappings:{prepaid:[],collect_on_delivery:[],review:[]}, internal_methods:[]
  }}));
  let writes = 0;
  let reads = 0;
  await page.route("**/api/integracoes/canais/ifood/merchant", route => {
    if (route.request().method() === "POST") {
      writes++;
      return route.fulfill({status:502,json:{detail:"Alteração não confirmada."}});
    }
    reads++;
    return route.fulfill({json:{operations:[],hours:[],pauses:[],can_edit:true,revision:"a".repeat(64),checked_at:new Date().toISOString()}});
  });
  await page.route("**/relatorios/hoje", route => route.fulfill({json:{financeiro_disponivel:false,ativacao:null,alertas:[]}}));
  await seedCashierSession(page);
  await page.addInitScript(() => {sessionStorage.setItem("koma_active_tab","inicio"); sessionStorage.setItem("koma_active_subtab","resumo");});
  await page.goto("/?view=caixa");
  const canais = page.locator(".koma-inicio__channels");
  await expect(canais).toBeVisible();
  if (!(await canais.evaluate(el => (el as HTMLDetailsElement).open))) {
    await canais.getByText("Gerenciar canais",{exact:true}).click();
  }
  await canais.getByRole("button",{name:"Consultar disponibilidade no iFood"}).click();
  await page.getByText("Horários e pausas",{exact:true}).click();
  await page.getByText("Agendar pausa",{exact:true}).click();
  await page.getByLabel("Motivo",{exact:true}).fill("Teste QA");
  await canais.getByLabel("Início",{exact:true}).fill("2027-01-01T12:00");
  await canais.getByLabel("Fim",{exact:true}).fill("2027-01-01T13:00");
  await page.getByRole("button",{name:"Revisar pausa"}).click();
  await page.getByRole("button",{name:"Confirmar no teste"}).click();
  await expect(page.getByText(/Não repita o envio/)).toBeVisible();
  await canais.getByRole("button",{name:"Tentar novamente",exact:true}).click();
  await expect(page.getByText(/Não repita o envio/)).toBeVisible();
  await expect(page.getByText("Agendar pausa",{exact:true})).toHaveCount(0);
  expect(writes).toBe(1);
  await expect.poll(() => reads).toBe(2);
});
