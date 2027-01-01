import {expect, test, type Page} from '@playwright/test';
import {cashierConfig, mockCashierBackend, seedCashierSession} from './fixtures/cashier';

async function openMerchantPanel(page: Page) {
  const channels = page.locator('.koma-inicio__channels');
  const label = 'Consultar disponibilidade no iFood';
  // The insights panel above this disclosure is lazy. Wait for the
  // authenticated channel to mount before interacting with its summary.
  await expect(channels.getByText(label, {exact: true})).toBeAttached();
  if (!(await channels.evaluate(el => (el as HTMLDetailsElement).open))) {
    await channels.locator('summary').press('Enter');
  }
  await expect(channels).toHaveJSProperty('open', true);
  await channels.getByRole('button', {name: label}).click();
  return channels;
}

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
for (const [code, message] of [
  ['readback_mismatch', 'A agenda ainda diverge'],
  ['readback_timeout', 'A consulta demorou demais'],
  ['readback_rate_limited', 'O iFood limitou a consulta'],
  ['readback_failed', 'A consulta falhou'],
  ['write_timeout', 'O envio excedeu o tempo'],
  ['write_uncertain', 'Envio sem confirmação'],
  ['preflight_failed', 'Nada foi enviado'],
  ['rejected', 'Intervalo rejeitado'],
  ['rate_limited', 'Aguarde 17s'],
] as const) {
  test('Merchant distingue resultado da alteração sem repetir o envio · ' + code, async ({page}) => {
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
        if (code === 'rejected') return route.fulfill({status:400,json:{detail:'Intervalo rejeitado'}});
        if (code === 'rate_limited') return route.fulfill({status:429,headers:{'Retry-After':'17','Access-Control-Expose-Headers':'Retry-After'},json:{}});
        return route.fulfill({status:code.endsWith('timeout') ? 504 : 502,json:{code,detail:'Não repita o envio.'}});
      }
      reads++;
      return route.fulfill({json:{operations:[],hours:[],pauses:[],can_edit:true,revision:"a".repeat(64),checked_at:new Date().toISOString()}});
    });
    await page.route("**/relatorios/hoje", route => route.fulfill({json:{financeiro_disponivel:false,ativacao:null,alertas:[]}}));
    await seedCashierSession(page);
    await page.addInitScript(() => {sessionStorage.setItem("koma_active_tab","inicio"); sessionStorage.setItem("koma_active_subtab","resumo");});
    await page.goto("/?view=caixa");
    const canais = await openMerchantPanel(page);
    await page.getByText("Horários e pausas",{exact:true}).click();
    await page.getByText("Agendar pausa",{exact:true}).click();
    await page.getByLabel("Motivo",{exact:true}).fill("Teste QA");
    await canais.getByLabel("Início",{exact:true}).fill("2027-01-01T12:00");
    await canais.getByLabel("Fim",{exact:true}).fill("2027-01-01T13:00");
    await page.getByRole("button",{name:"Revisar pausa"}).click();
    await page.getByRole("button",{name:"Confirmar no teste"}).click();
    await expect(canais.getByRole('alert')).toContainText(message);
    if (['preflight_failed', 'rejected', 'rate_limited'].includes(code)) {
      await expect(canais.getByText(/Não repita o envio/)).toHaveCount(0);
      await expect(canais.getByText('Agendar pausa', {exact:true})).toHaveCount(0);
      expect(writes).toBe(1);
      return;
    }
    await expect(canais.getByText(/Não repita o envio/)).toBeVisible();
    await expect(canais.getByRole("button",{name:"Tentar novamente",exact:true})).toHaveCount(0);
    if (process.env.KOMA_CAPTURE_IFOOD_REVIEW) await canais.getByText(/Não repita o envio/).locator("..").screenshot({path:test.info().outputPath("alerta.png")});
    await canais.getByRole("button",{name:"Conferir agenda",exact:true}).click();
    await expect(page.getByText(/Não repita o envio/)).toBeVisible();
    await expect(page.getByText("Agendar pausa",{exact:true})).toHaveCount(0);
    expect(writes).toBe(1);
    await expect.poll(() => reads).toBe(2);
  });
}

test("Merchant exibe detalhes da unidade, modalidades, semana completa, pausas e permite editar/encerrar no sandbox", async ({page}) => {
  await mockCashierBackend(page);
  await page.route("**/caixa/configuracoes", route => route.fulfill({json:{...cashierConfig, cardapio_online_addon:true}}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route("**/api/integracoes/canais/ifood", route => route.fulfill({json:{
    provider:"ifood", connection:{state:"conectado", environment:"test", merchant_query_enabled:true, merchant_name:"Bistrô Sandbox KÔMA"},
    payment_mappings:{prepaid:[],collect_on_delivery:[],review:[]}, internal_methods:[]
  }}));

  const nowIso = "2026-12-27T15:00:00.000Z";
  let hours = [
    {dayOfWeek:"MONDAY", start:"11:00:00", duration:180},
    {dayOfWeek:"WEDNESDAY", start:"18:00:00", duration:240},
  ];
  let pauses = [
    {id:"pause-active-1", description:"Limpeza da chapa", start:"2026-12-27T14:30:00Z", end:"2026-12-27T15:30:00Z"},
    {id:"pause-future-1", description:"Manutenção forno", start:"2026-12-28T12:00:00Z", end:"2026-12-28T13:00:00Z"},
  ];
  let rev = "b".repeat(64);
  let hoursReceipt: { id: string; status: "pending" | "matched"; updated_at: string } | null = null;
  let pendingTarget = hours;
  let advanceHours = false;
  let hoursWrites = 0;
  let failHours = false;
  const snapshotPayload = () => ({
    merchant: {
      id: "11111111-1111-1111-1111-111111111111",
      name: "Bistrô Sandbox KÔMA",
      corporateName: "KOMA ALIMENTOS LTDA",
      status: "AVAILABLE",
      address: { streetName: "Av. Paulista", streetNumber: "1000", district: "Bela Vista", city: "São Paulo", state: "SP" },
    },
    operations: [
      { operation: "DELIVERY", salesChannel: "ifood-app", state: "OK", available: true, validations: [] },
      {
        operation: "TAKEOUT",
        salesChannel: "ifood-app",
        state: "WARNING",
        available: false,
        validations: [{ id: "v1", code: "PAUSED", state: "ERROR", message: { title: "Pausa programada ativa", subtitle: "Retorna às 12:30" } }],
      },
    ],
    hours,
    pauses,
    revision: rev,
    can_edit: hoursReceipt?.status !== "pending",
    hours_reconciliation: hoursReceipt,
    checked_at: nowIso,
    min_poll_interval_seconds: 30,
  });

  await page.route("**/api/integracoes/canais/ifood/merchant", route => {
    if (route.request().method() === "POST") {
      const body = route.request().postDataJSON();
      if (body.action === "resume") {
        pauses = pauses.filter(p => p.id !== body.pause_id);
        rev = "c".repeat(64);
        return route.fulfill({ json: snapshotPayload() });
      }
      if (body.action === "hours") {
        hoursWrites++;
        if (failHours) return route.fulfill({status:502, json:{code:"write_uncertain"}});
        pendingTarget = [...hours.filter(h => h.dayOfWeek !== body.day), ...body.shifts.map((s: {dayOfWeek:string;start:string;duration:number}) => ({
          ...s, start: s.start.length === 5 ? `${s.start}:00` : s.start,
        }))];
        hoursReceipt = {id:"fixture-hours-1", status:"pending", updated_at:nowIso};
        return route.fulfill({ status:202, json: snapshotPayload() });
      }
    }
    if (advanceHours && hoursReceipt?.status === "pending") {
      hours = pendingTarget;
      rev = "d".repeat(64);
      hoursReceipt = {...hoursReceipt, status:"matched"};
    }
    return route.fulfill({ json: snapshotPayload() });
  });

  await page.route("**/relatorios/hoje", route => route.fulfill({json:{financeiro_disponivel:false,ativacao:null,alertas:[]}}));
  await seedCashierSession(page);
  await page.addInitScript(() => {sessionStorage.setItem("koma_active_tab","inicio"); sessionStorage.setItem("koma_active_subtab","resumo");});
  await page.goto("/?view=caixa");

  const canais = await openMerchantPanel(page);
  await expect(canais.getByText("Bistrô Sandbox KÔMA").first()).toBeVisible();
  await expect(canais.getByText(/Av\. Paulista, 1000/)).toBeVisible();
  await expect(canais.getByText("Entrega · App iFood")).toBeVisible();
  await expect(canais.getByText("Retirada · App iFood")).toBeVisible();
  await expect(canais.getByText("Pausa programada ativa")).toBeVisible();
  await expect(canais.getByText("Intervalo mínimo entre consultas: 30s")).toBeVisible();

  await canais.getByText("Horários e pausas",{exact:true}).click();
  await expect(canais.getByText("11:00 às 14:00")).toBeVisible();
  await expect(canais.getByText("Em andamento")).toBeVisible();
  await expect(canais.getByText("Agendada")).toBeVisible();

  // Encerrar pausa ativa (DELETE 204 via action=resume)
  await canais.getByRole("button",{name:/Encerrar pausa · Limpeza da chapa/}).click();
  await canais.getByRole("button",{name:"Confirmar no teste"}).click();
  await expect(canais.getByText("Limpeza da chapa")).toHaveCount(0);
  await expect(canais.getByText("Manutenção forno",{exact:true})).toBeVisible();

  // Editar horários de terça preservando segunda e quarta
  await canais.getByText("Editar horários",{exact:true}).click();
  await canais.getByLabel("Dia da semana").selectOption("TUESDAY");
  await canais.getByRole("button",{name:"Adicionar turno"}).click();
  await canais.getByRole("button",{name:"Revisar horários"}).click();
  await expect(canais.getByText(/Demais dias preservados/)).toBeVisible();
  await canais.getByRole("button",{name:"Confirmar no teste"}).click();
  await expect(canais.getByText(/Horário enviado ao iFood/)).toBeVisible();
  await expect(canais.getByText("09:00 às 10:00")).toHaveCount(0);
  await expect(canais.getByText("Editar horários",{exact:true})).toHaveCount(0);
  await canais.getByRole("button",{name:"Conferir agenda"}).click();
  await expect(canais.getByText(/Horário enviado ao iFood/)).toBeVisible();
  expect(hoursWrites).toBe(1);
  advanceHours = true;
  await canais.getByRole("button",{name:"Conferir agenda"}).click();
  await expect(canais.getByText(/Horário enviado ao iFood/)).toHaveCount(0);
  await expect(canais.getByText("09:00 às 10:00")).toBeVisible();
  expect(hoursWrites).toBe(1);
  await expect(canais.getByText("11:00 às 14:00")).toBeVisible();

  // A failed send must not be considered confirmed by another operator's
  // receipt for an unrelated change.
  failHours = true;
  await canais.getByText("Editar horários",{exact:true}).click();
  await canais.getByLabel("Dia da semana").selectOption("THURSDAY");
  await canais.getByRole("button",{name:"Adicionar turno"}).click();
  await canais.getByRole("button",{name:"Revisar horários"}).click();
  await canais.getByRole("button",{name:"Confirmar no teste"}).click();
  await expect(canais.getByText(/Não repita o envio/)).toBeVisible();
  hoursReceipt = {id:"fixture-other-operator", status:"matched", updated_at:nowIso};
  const unrelatedHours = [...hours];
  hours = [...unrelatedHours, {dayOfWeek:"FRIDAY", start:"09:00:00", duration:60}];
  await canais.getByRole("button",{name:"Conferir agenda"}).click();
  await expect(canais.getByText(/Não repita o envio/)).toBeVisible();
  await expect(canais.getByText("Editar horários",{exact:true})).toHaveCount(0);
  // If the intended full schedule is actually visible, recovery is safe.
  hours = [...unrelatedHours, {dayOfWeek:"THURSDAY", start:"09:00:00", duration:60}];
  hoursReceipt = {id:"fixture-confirmed-target", status:"matched", updated_at:nowIso};
  await canais.getByRole("button",{name:"Conferir agenda"}).click();
  await expect(canais.getByText(/Não repita o envio/)).toHaveCount(0);
  await expect(canais.getByText("Editar horários",{exact:true})).toBeVisible();
  expect(hoursWrites).toBe(2);
});

test('Merchant pausa aceita 204 e mantém recibo pendente até readback sem reenvio', async ({page}) => {
  await mockCashierBackend(page);
  await page.route("**/caixa/configuracoes", route => route.fulfill({json:{...cashierConfig, cardapio_online_addon:true}}));
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route("**/api/integracoes/canais/ifood", route => route.fulfill({json:{
    provider:"ifood", connection:{state:"conectado", environment:"test", merchant_query_enabled:true, merchant_name:"Loja QA"},
    payment_mappings:{prepaid:[],collect_on_delivery:[],review:[]}, internal_methods:[]
  }}));
  const nowIso="2027-01-01T15:00:00.000Z";
  const fixture={id:"pause-original",description:"Pausa QA",start:"2027-01-01T14:00:00Z",end:"2027-01-01T18:00:00Z"};
  let pauses=[fixture],writes=0,advance=false;
  let receipt:{id:string;action:"resume";status:"pending"|"matched";updated_at:string}|null=null;
  const payload=()=>({operations:[],hours:[],pauses,can_edit:receipt?.status!=="pending",revision:(receipt?"b":"a").repeat(64),checked_at:nowIso,pause_reconciliation:receipt});
  await page.route("**/api/integracoes/canais/ifood/merchant",route=>{
    if(route.request().method()==="POST"){
      expect(route.request().postDataJSON().pause_id).toBe(fixture.id);
      writes++;
      receipt={id:"receipt-pause",action:"resume",status:"pending",updated_at:nowIso};
      return route.fulfill({status:202,json:payload()});
    }
    if(advance&&receipt){pauses=[];receipt={...receipt,status:"matched"};}
    return route.fulfill({json:payload()});
  });
  await page.route("**/relatorios/hoje", route => route.fulfill({json:{financeiro_disponivel:false,ativacao:null,alertas:[]}}));
  await seedCashierSession(page);
  await page.addInitScript(()=>{sessionStorage.setItem("koma_active_tab","inicio");sessionStorage.setItem("koma_active_subtab","resumo");});
  await page.goto("/?view=caixa");
  const canais=await openMerchantPanel(page);
  await canais.getByText("Horários e pausas",{exact:true}).click();
  await canais.getByRole("button",{name:"Encerrar pausa · Pausa QA"}).click();
  await canais.getByRole("button",{name:"Confirmar no teste"}).click();
  await expect(canais.getByText(/Encerramento da pausa enviado ao iFood/)).toBeVisible();
  await expect(canais.getByText("Pausa QA",{exact:true})).toBeVisible();
  await expect(canais.getByText("Editar horários",{exact:true})).toHaveCount(0);
  await canais.getByRole("button",{name:"Conferir agenda"}).click();
  await expect(canais.getByText(/Encerramento da pausa enviado ao iFood/)).toBeVisible();
  expect(writes).toBe(1);
  advance=true;
  await canais.getByRole("button",{name:"Conferir agenda"}).click();
  await expect(canais.getByText(/Última alteração de pausa confirmada/)).toBeVisible();
  await expect(canais.getByText("Pausa QA",{exact:true})).toHaveCount(0);
  expect(writes).toBe(1);
});
