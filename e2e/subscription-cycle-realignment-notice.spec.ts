import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const publicationId='090e98b4-e2ba-4cef-b262-b941bbf68c65';
const revision='a'.repeat(64);
const seenAt='2027-01-01T15:00:00Z';
const notice = {
  publication_id:publicationId,approval_id:'190e98b4-e2ba-4cef-b262-b941bbf68c65',
  message:'Correção do calendário da mensalidade. O pagamento anterior de 16/12/2026 permanece reconhecido para a referência comercial de 11/2026, vencimento de 30/11/2026. A mensalidade de 12/2026 venceu em 30/12/2026, valor R$ 79,90. Você terá cinco dias após a confirmação da apresentação deste aviso, sem cobrança automática. A carência dos próximos ciclos permanece cinco dias.',
  revision,published_at:'2027-01-01T14:00:00Z',displayed_at:null,evidence_type:null,activated_at:null,grace_until:null
};

async function seedAdmin(page: Parameters<typeof seedCashierSession>[0]) {
  await seedCashierSession(page);
  await page.addInitScript(()=>{
    sessionStorage.setItem('koma_caixa_role','admin');
    sessionStorage.setItem('koma_operator_session_caixa',JSON.stringify({
      token:'playwright-e2e-token',expiresAt:Date.now()+86400000,
      user:{id:'admin-cobranca-qa',nome:'Admin QA',role:'admin',restaurante_id:99001}
    }));
  });
}
test('aviso inicia registro somente após renderização visível e não bloqueia vendas',async({page},info)=>{
  await mockCashierBackend(page);await seedAdmin(page);
  await page.addInitScript(()=>{sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  await page.addInitScript(()=>{
    let visibility='hidden';
    Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visibility});
    Object.defineProperty(window,'qaSetVisibility',{value:(value:string)=>{visibility=value;document.dispatchEvent(new Event('visibilitychange'));}});
  });
  let displayed=false, acknowledged=false, reads=0, ackCalls=0;
  const postBodies:unknown[]=[];
  await page.route('**/api/subscription/cycle-realignment/notice',route=>{
    reads++;
    return route.fulfill({json:{notice:{...notice,displayed_at:displayed?seenAt:null,evidence_type:displayed?'displayed':null,acknowledged_at:acknowledged?seenAt:null}}});
  });
  await page.route('**/api/subscription/cycle-realignment/notices/read',route=>route.fulfill({json:{notices:acknowledged?[{publication_id:publicationId,message:notice.message,published_at:notice.published_at,acknowledged_at:seenAt}]:[]}}));
  await page.route('**/api/subscription/cycle-realignment/notice/*/displayed',route=>{
    expect(route.request().method()).toBe('POST');
    expect(route.request().url()).toContain(publicationId);
    postBodies.push(route.request().postDataJSON());displayed=true;
    return route.fulfill({json:{id:'qa-evidence',seen_at:seenAt,evidence_type:'displayed'}});
  });
  await page.route('**/api/subscription/cycle-realignment/notice/*/acknowledged',route=>{
    expect(route.request().postDataJSON()).toEqual({revision,acknowledged:true});
    ackCalls++;acknowledged=true;
    return route.fulfill({json:{acknowledged:true,acknowledged_at:seenAt,displayed_at:seenAt}});
  });
  await page.goto('/?view=caixa');
  const banner=page.getByTestId('koma-cycle-realignment-notice');
  await expect(banner).toBeVisible({timeout:20000});
  await expect(banner).toContainText('30/12/2026');
  await expect(banner).toContainText('cinco dias após a confirmação');
  await expect.poll(()=>reads).toBeGreaterThan(0);
  // The notice has rendered but document is hidden: no evidence must be sent.
  expect(postBodies).toEqual([]);
  const hiddenStyle=await page.addStyleTag({content:'[data-testid="koma-cycle-realignment-notice"] {display:none !important;}'});
  await expect(banner).toBeHidden();
  await page.evaluate(()=>{(window as unknown as {qaSetVisibility:(v:string)=>void}).qaSetVisibility('visible')});
  await expect.poll(()=>reads).toBeGreaterThan(1);
  expect(postBodies).toEqual([]);
  // Visible geometry alone is insufficient if a covering drawer is in front.
  await page.evaluate(()=>{
    const overlay=document.createElement('div');overlay.id='qa-cover';
    overlay.style.cssText='position:fixed;inset:0;z-index:2147483647;background:#000;';
    document.body.appendChild(overlay);
  });
  await hiddenStyle.evaluate(el=>el.parentNode?.removeChild(el));
  await expect(banner).toBeVisible();
  await page.waitForTimeout(1250);
  expect(postBodies).toEqual([]);
  await page.locator('#qa-cover').evaluate(el=>el.remove());
  await expect.poll(()=>postBodies.length).toBe(1);
  await expect(banner).toContainText('Exibição registrada');
  expect(postBodies).toEqual([{revision,displayed:true}]);
  await expect(page.getByTestId('koma-sales-restriction')).toHaveCount(0);
  await expect(banner.getByRole('button',{name:/confirmar|aceitar|bloquear/i})).toHaveCount(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await page.screenshot({path:info.outputPath('notice.png')});
  await banner.getByRole('button',{name:'Marcar como lido'}).click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByTestId('koma-cycle-realignment-history')).toBeVisible();
  expect(ackCalls).toBe(1);
  await page.reload();
  await expect(page.getByTestId('koma-cycle-realignment-history')).toBeVisible();
  await page.getByText('Histórico de avisos').click();
  await expect(page.getByTestId('koma-cycle-realignment-history')).toContainText('Lido em');
  await page.evaluate(()=>{(window as unknown as {qaSetVisibility:(v:string)=>void}).qaSetVisibility('visible')});
  await expect.poll(()=>reads).toBeGreaterThan(2);
  expect(postBodies).toHaveLength(1);
});

test('usuário caixa não lê nem registra aviso reservado ao administrador',async({page})=>{
  await mockCashierBackend(page);await seedCashierSession(page);
  await page.addInitScript(()=>{sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  let reads=0,writes=0;
  await page.route('**/api/subscription/cycle-realignment/notice',route=>{reads++;return route.fulfill({json:{notice}})});
  await page.route('**/api/subscription/cycle-realignment/notice/*/displayed',route=>{writes++;return route.fulfill({json:{}})});
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await expect(page.getByTestId('koma-cycle-realignment-notice')).toHaveCount(0);
  expect(reads).toBe(0);expect(writes).toBe(0);
});

test('Meu Plano apresenta mensalidade comercial de dezembro, não chave interna de janeiro',async({page})=>{
  await mockCashierBackend(page);await seedAdmin(page);
  let chargeCalls=0;
  const due='2026-12-30T03:00:00Z';
  await page.route('**/payments/direct-pix/billing-status',route=>route.fulfill({json:{
    status:'overdue',open_total:'79.90',due_at:due,grace_until:'2027-01-06T03:00:00Z',
    new_sales_allowed:true,can_manage_billing:true,plan_label:'KÔMA Founders',expected_amount:'79.90',
    is_founder:true,payment_provider:'asaas',payment_state:'pending',invoice_id:'qa-realinhada'
  }}));
  await page.route('**/api/subscription',route=>route.fulfill({json:{contractAccepted:true,subscription:{
    status:'past_due',provider:'asaas',billingCycle:'monthly',paymentMethodType:'pix',
    paidUntil:due,trialEndsAt:'2026-12-01T03:00:00Z',trialStartsAfterSetup:false,canCancel:true,
    nextDueAt:due,graceDays:5,graceUntil:'2027-01-07T04:04:12Z',planLabel:'KÔMA Founders',
    cycleRealignment:{commercialPeriod:'2026-12',dueAt:due,graceUntil:'2027-01-07T04:04:12Z',nextCycleDueAt:'2027-01-30T03:00:00Z',amount:'79.90',status:'open'},
    expectedAmount:'79.90',isFounder:true,hasPayerTaxId:true,currentInvoice:{
      id:'qa-realinhada',period:'2027-01',commercialPeriod:'2026-12',commercialDueAt:due,
      dueAt:'2027-01-01T03:00:00Z',status:'open',provider:'asaas',amount:'79.90'
    }
  }}}));
  await page.route('**/api/subscription/access-policy',route=>route.fulfill({json:{delinquency:{restricted:false,restricted_scopes:[]}}}));
  await page.route('**/api/subscription/asaas/charge',route=>{chargeCalls++;return route.fulfill({json:{status:'blocked'}})});
  await page.goto('/?view=caixa');
  await page.getByTestId('koma-billing-trigger').click();
  await page.getByTestId('koma-billing-details').getByRole('button',{name:'Ver pagamento'}).click();
  const panel=page.getByTestId('subscription-control-panel');
  const overview=panel.getByTestId('subscription-realignment-open');
  await expect(overview).toContainText('Mensalidade 2026-12 em aberto');
  await expect(overview).toContainText('Vencimento 30/12/2026');
  await expect(overview).toContainText('R$ 79,90');
  await expect(overview).toContainText('07/01/2027, 01:04:12');
  await expect(overview).toContainText('30/01/2027');
  await expect(panel).not.toContainText('Fatura 2027-01 em aberto');
  expect(chargeCalls).toBe(0);
});

test('Meu Plano recupera consulta de ativação após falha transitória sem recriar cobrança',async({page})=>{
  await mockCashierBackend(page);await seedAdmin(page);
  let noticeReads=0, subscriptions=0, charges=0, failedRefresh=false;
  await page.route('**/payments/direct-pix/billing-status',route=>route.fulfill({json:{
    status:'overdue',open_total:'79.90',due_at:'2026-12-30T03:00:00Z',new_sales_allowed:true,
    can_manage_billing:true,plan_label:'KÔMA Founders',expected_amount:'79.90',payment_provider:'asaas',
    payment_state:'pending',invoice_id:'qa-realinhada'
  }}));
  await page.route('**/api/subscription',route=>{
    subscriptions++;
    if (noticeReads>=3 && !failedRefresh) { failedRefresh=true; return route.fulfill({status:503,json:{detail:"temporariamente indisponível"}}); }
    return route.fulfill({json:{contractAccepted:true,subscription:{
      status:'active',provider:'asaas',billingCycle:'monthly',paymentMethodType:'pix',paidUntil:'2027-01-30T03:00:00Z',
      trialEndsAt:'2026-12-01T03:00:00Z',trialStartsAfterSetup:false,canCancel:true,nextDueAt:'2027-01-30T03:00:00Z',
      graceDays:5,planLabel:'KÔMA Founders',expectedAmount:'79.90',hasPayerTaxId:true,
      cycleRealignment:noticeReads>=3?{commercialPeriod:'2026-12',dueAt:'2026-12-30T03:00:00Z',
        graceUntil:'2027-01-07T04:04:12Z',nextCycleDueAt:'2027-01-30T03:00:00Z',amount:'79.90',status:'pending_emission'}:null
    }}});
  });
  await page.route('**/api/subscription/access-policy',route=>route.fulfill({json:{delinquency:{restricted:false}}}));
  await page.route('**/api/subscription/cycle-realignment/notice',route=>{
    noticeReads++;
    return noticeReads<=2?route.fulfill({status:503,json:{detail:'temporariamente indisponível'}}):
      route.fulfill({json:{notice:{...notice,activated_at:'2027-01-02T04:05:00Z'}}});
  });
  await page.route('**/api/subscription/asaas/charge',route=>{charges++;return route.fulfill({status:500})});
  await page.goto('/?view=caixa');
  await page.clock.install();
  await page.getByTestId('koma-billing-trigger').click();
  await page.getByTestId('koma-billing-details').getByRole('button',{name:'Ver pagamento'}).click();
  await expect(page.getByTestId('subscription-control-panel')).toBeVisible();
  await expect.poll(()=>noticeReads).toBe(2);
  expect(subscriptions).toBeGreaterThanOrEqual(1);
  await page.clock.fastForward(30001);
  await expect.poll(()=>noticeReads).toBe(3);
  await expect.poll(()=>failedRefresh).toBe(true);
  await page.clock.fastForward(120001);
  await expect.poll(()=>noticeReads).toBeGreaterThan(3);
  await expect(page.getByTestId('subscription-realignment-open')).toContainText('Mensalidade 2026-12 em aberto');
  expect(subscriptions).toBeGreaterThanOrEqual(2);
  expect(charges).toBe(0);
});

test('aviso preserva último estado e permite nova tentativa após erro de rede',async({page})=>{
  await mockCashierBackend(page);await seedAdmin(page);
  await page.addInitScript(()=>{sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  let available=false, writes=0;
  await page.route('**/api/subscription/cycle-realignment/notice',route=>available?
    route.fulfill({json:{notice:{...notice,displayed_at:seenAt,evidence_type:'displayed',acknowledged_at:null}}}):
    route.fulfill({status:503,json:{detail:'offline'}}));
  await page.route('**/api/subscription/cycle-realignment/notice/*/displayed',route=>{writes++;return route.fulfill({status:500})});
  await page.goto('/?view=caixa');
  const notices=page.getByRole('region',{name:'Novidades e avisos'});
  await expect(notices).toContainText('Não foi possível consultar os avisos');
  available=true;
  await notices.getByRole('button',{name:'Tentar novamente'}).click();
  await expect(page.getByTestId('koma-cycle-realignment-notice')).toContainText('30/12/2026');
  available=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('koma:billing-updated')));
  await expect(notices).toContainText('Exibindo o último estado consultado');
  await expect(page.getByTestId('koma-cycle-realignment-notice')).toContainText('30/12/2026');
  available=true;
  await notices.getByRole('button',{name:'Tentar novamente'}).click();
  await expect(notices).not.toContainText('Exibindo o último estado consultado');
  expect(writes).toBe(0);
});

test('pagamento de fatura anterior não aprova Pix de outra cobrança',async({page})=>{
  await mockCashierBackend(page);await seedAdmin(page);
  let historical=false;
  await page.route('**/payments/direct-pix/billing-status',route=>route.fulfill({json:{
    status:'overdue',open_total:'79.90',due_at:'2026-12-30T03:00:00Z',new_sales_allowed:true,
    can_manage_billing:true,plan_label:'KÔMA Founders',expected_amount:'79.90',payment_provider:'asaas',
    payment_state:'pending',invoice_id:'new-invoice'
  }}));
  await page.route('**/api/subscription',route=>route.fulfill({json:{contractAccepted:true,subscription:{
    status:historical?'active':'past_due',provider:'asaas',billingCycle:'monthly',paymentMethodType:'pix',paidUntil:'2027-01-30T03:00:00Z',
    trialEndsAt:'2026-12-01T03:00:00Z',trialStartsAfterSetup:false,canCancel:true,nextDueAt:'2027-01-30T03:00:00Z',
    planLabel:'KÔMA Founders',expectedAmount:'79.90',hasPayerTaxId:true,paymentState:'pending',
    currentInvoice:historical?{id:'old-invoice',period:'2026-12',commercialPeriod:'2026-11',status:'paid',provider:'asaas',amount:'79.90'}:
      {id:'new-invoice',period:'2027-01',commercialPeriod:'2026-12',status:'open',provider:'asaas',amount:'79.90'}
  }}}));
  await page.route('**/api/subscription/access-policy',route=>route.fulfill({json:{delinquency:{restricted:false}}}));
  await page.route('**/api/subscription/asaas/charge',route=>route.fulfill({json:{invoiceId:'new-invoice',status:'pending',amount:'79.90',qrCode:'pix-test-only'}}));
  await page.goto('/?view=caixa');
  await page.getByTestId('koma-billing-trigger').click();
  await page.getByTestId('koma-billing-details').getByRole('button',{name:'Ver pagamento'}).click();
  const panel=page.getByTestId('subscription-control-panel');
  await panel.getByRole('button',{name:'Ver ou pagar cobrança'}).click();
  await expect(panel).toContainText('pix-test-only');
  historical=true;
  const refresh=page.waitForResponse(r=>r.url().endsWith('/api/subscription')&&r.status()===200);
  await page.evaluate(()=>window.dispatchEvent(new Event('koma:billing-updated')));
  await refresh;
  await expect(panel).toContainText('pix-test-only');
  await expect(panel).not.toContainText('Pagamento confirmado. Período atualizado');
});

test('sem identificador da cobrança não consulta fatura histórica',async({page})=>{
  await mockCashierBackend(page);await seedAdmin(page);
  let queries=0;
  await page.route('**/payments/direct-pix/billing-status',route=>route.fulfill({json:{
    status:'overdue',open_total:'79.90',due_at:'2026-12-30T03:00:00Z',new_sales_allowed:true,
    can_manage_billing:true,plan_label:'KÔMA Founders',expected_amount:'79.90',payment_provider:'asaas',payment_state:'pending'
  }}));
  await page.route('**/api/subscription',route=>route.fulfill({json:{contractAccepted:true,subscription:{
    status:'past_due',provider:'asaas',billingCycle:'monthly',paymentMethodType:'pix',paidUntil:'2027-01-30T03:00:00Z',
    trialEndsAt:'2026-12-01T03:00:00Z',trialStartsAfterSetup:false,canCancel:true,nextDueAt:'2027-01-30T03:00:00Z',
    planLabel:'KÔMA Founders',expectedAmount:'79.90',hasPayerTaxId:true,paymentState:'pending',
    currentInvoice:{id:'old-invoice',period:'2026-12',status:'open',provider:'asaas',amount:'79.90'}
  }}}));
  await page.route('**/api/subscription/access-policy',route=>route.fulfill({json:{delinquency:{restricted:false}}}));
  await page.route('**/api/subscription/asaas/charge',route=>route.fulfill({json:{status:'pending',amount:'79.90',qrCode:'pix-test-only'}}));
  await page.route('**/api/subscription/asaas/status**',route=>{queries++;return route.fulfill({json:{status:'approved'}})});
  await page.goto('/?view=caixa');
  await page.getByTestId('koma-billing-trigger').click();
  await page.getByTestId('koma-billing-details').getByRole('button',{name:'Ver pagamento'}).click();
  const panel=page.getByTestId('subscription-control-panel');
  await panel.getByRole('button',{name:'Ver ou pagar cobrança'}).click();
  await expect(panel).toContainText('pix-test-only');
  await panel.getByRole('button',{name:'Verificar confirmação'}).click();
  await expect(panel).toContainText('Não foi possível identificar esta cobrança');
  expect(queries).toBe(0);
  await expect(panel).not.toContainText('Pagamento confirmado');
});

test('retentativa do Meu Plano termina quando a tela é desmontada',async({page})=>{
  await mockCashierBackend(page);await seedAdmin(page);
  let noticeReads=0;
  await page.route('**/payments/direct-pix/billing-status',route=>route.fulfill({json:{
    status:'overdue',open_total:'79.90',due_at:'2026-12-30T03:00:00Z',new_sales_allowed:true,
    can_manage_billing:true,plan_label:'KÔMA Founders',expected_amount:'79.90',payment_provider:'asaas',payment_state:'pending'
  }}));
  await page.route('**/api/subscription',route=>route.fulfill({json:{contractAccepted:true,subscription:{
    status:'active',provider:'asaas',billingCycle:'monthly',paymentMethodType:'pix',paidUntil:'2027-01-30T03:00:00Z',
    trialEndsAt:'2026-12-01T03:00:00Z',trialStartsAfterSetup:false,canCancel:true,nextDueAt:'2027-01-30T03:00:00Z',
    planLabel:'KÔMA Founders',expectedAmount:'79.90',hasPayerTaxId:true
  }}}));
  await page.route('**/api/subscription/access-policy',route=>route.fulfill({json:{delinquency:{restricted:false}}}));
  await page.route('**/api/subscription/cycle-realignment/notice',route=>{noticeReads++;return route.fulfill({status:503,json:{}})});
  await page.goto('/?view=caixa');
  await page.clock.install();
  await page.getByTestId('koma-billing-trigger').click();
  await page.getByTestId('koma-billing-details').getByRole('button',{name:'Ver pagamento'}).click();
  await expect(page.getByTestId('subscription-control-panel')).toBeVisible();
  await expect.poll(()=>noticeReads).toBeGreaterThan(0);
  await page.goto('/?view=caixa');
  const afterUnmount=noticeReads;
  await page.clock.fastForward(120001);
  expect(noticeReads).toBe(afterUnmount);
});

test('emissão autorizada torna a mensalidade corrigida pagável sem POST automático',async({page})=>{
  await mockCashierBackend(page);await seedAdmin(page);
  let authorized=false, charges=0;
  const due='2026-12-30T03:00:00Z';
  await page.route('**/payments/direct-pix/billing-status',route=>route.fulfill({json:{
    status:'overdue',open_total:'79.90',due_at:due,new_sales_allowed:true,can_manage_billing:true,
    plan_label:'KÔMA Founders',expected_amount:'79.90',payment_provider:'asaas',payment_state:'pending'
  }}));
  await page.route('**/api/subscription',route=>route.fulfill({json:{contractAccepted:true,subscription:{
    status:'past_due',provider:'asaas',billingCycle:'monthly',paymentMethodType:'pix',paidUntil:due,
    trialEndsAt:'2026-12-01T03:00:00Z',trialStartsAfterSetup:false,canCancel:true,nextDueAt:due,
    graceDays:5,planLabel:'KÔMA Founders',expectedAmount:'79.90',hasPayerTaxId:true,
    cycleRealignment:{commercialPeriod:'2026-12',dueAt:due,graceUntil:'2027-01-07T04:04:12Z',
      nextCycleDueAt:'2027-01-30T03:00:00Z',amount:'79.90',status:authorized?'authorized_pending_emission':'pending_emission'},
    currentInvoice:{id:'old-invoice',period:'2026-12',commercialPeriod:'2026-11',status:'paid',provider:'asaas',amount:'79.90'}
  }}}));
  await page.route('**/api/subscription/access-policy',route=>route.fulfill({json:{delinquency:{restricted:false}}}));
  await page.route('**/api/subscription/cycle-realignment/notice',route=>route.fulfill({json:{notice:{...notice,activated_at:'2027-01-02T04:05:00Z'}}}));
  await page.route('**/api/subscription/asaas/charge',route=>{
    charges++;return route.fulfill({json:{invoiceId:'qa-corrected',status:'pending',amount:'79.90',qrCode:'pix-sintetico-corrigido'}})
  });
  await page.route('**/api/subscription/asaas/status**',route=>{
    expect(new URL(route.request().url()).searchParams.get('invoice_id')).not.toBe('old-invoice');
    return route.fulfill({json:{status:'pending'}})
  });
  await page.goto('/?view=caixa');
  await page.clock.install();
  await page.getByTestId('koma-billing-trigger').click();
  await page.getByTestId('koma-billing-details').getByRole('button',{name:'Ver pagamento'}).click();
  const panel=page.getByTestId('subscription-control-panel');
  await expect(panel).toContainText('Aguardando autorização de emissão');
  await expect(panel.getByRole('button',{name:'Ver ou pagar cobrança'})).toHaveCount(0);
  authorized=true;
  await page.clock.fastForward(31000);
  await expect(panel).toContainText('Emissão autorizada.');
  expect(charges).toBe(0);
  await panel.getByRole('button',{name:'Ver ou pagar cobrança'}).click();
  await expect(panel).toContainText('pix-sintetico-corrigido');
  expect(charges).toBe(1);
});

test('aviso corretivo aparece no início sem impor ciência ou alterar prazo',async({page},info)=>{
  await mockCashierBackend(page);await seedAdmin(page);
  await page.addInitScript(()=>{sessionStorage.setItem('koma_active_tab','inicio');sessionStorage.setItem('koma_active_subtab','resumo');});
  let displayed=false,ackCalls=0;
  const corrected={...notice,correction:true,message:'Retificação: a tolerância padrão é de cinco dias após vencimento. Prazo novo: 04/01/2027 às 00:00. Até a aplicação da retificação, permanece o prazo anterior.',grace_until:'2027-01-07T03:00:00Z'};
  await page.route('**/api/subscription/cycle-realignment/notice',route=>route.fulfill({json:{notice:{...corrected,displayed_at:displayed?seenAt:null,evidence_type:displayed?'displayed':null}}}));
  await page.route('**/api/subscription/cycle-realignment/notice/*/displayed',route=>{
    expect(route.request().postDataJSON()).toEqual({revision,displayed:true});displayed=true;
    return route.fulfill({json:{id:'qa-correction-evidence',seen_at:seenAt,evidence_type:'displayed'}});
  });
  await page.route('**/api/subscription/cycle-realignment/notice/*/acknowledged',route=>{ackCalls++;return route.fulfill({json:{acknowledged:true,acknowledged_at:seenAt,displayed_at:seenAt}})});
  await page.goto('/?view=caixa');
  const banner=page.getByTestId('koma-cycle-realignment-notice');
  await expect(banner).toContainText('Retificação da tolerância da mensalidade');
  await expect(banner).toContainText('04/01/2027');
  await expect.poll(()=>displayed).toBe(true);
  await expect(banner).toContainText('A carência original continua vigente');
  await expect(banner.getByRole('button',{name:'Marcar como lido'})).toBeEnabled();
  expect(ackCalls).toBe(0);
  await page.screenshot({path:info.outputPath('retificacao-inicio.png')});
});
