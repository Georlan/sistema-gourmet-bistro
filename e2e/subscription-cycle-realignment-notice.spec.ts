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
  await expect(panel).toContainText('Fatura 2026-12 em aberto');
  await expect(panel).toContainText('com vencimento em 30/12/2026');
  const overview=panel.getByTestId('subscription-realignment-open');
  await expect(overview).toContainText('Mensalidade 2026-12 em aberto');
  await expect(overview).toContainText('07/01/2027, 01:04:12');
  await expect(overview).toContainText('30/01/2027');
  await expect(panel).not.toContainText('Fatura 2027-01 em aberto');
  expect(chargeCalls).toBe(0);
});
