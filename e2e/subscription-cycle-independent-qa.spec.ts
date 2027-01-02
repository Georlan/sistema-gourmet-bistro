import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const revision='a'.repeat(64), pub='090e98b4-e2ba-4cef-b262-b941bbf68c65';
const notice={publication_id:pub,approval_id:'190e98b4-e2ba-4cef-b262-b941bbf68c65',revision,
  message:'Correção do calendário da mensalidade: seu pagamento de R$ 79,90 em 16/12/2026 permanece reconhecido para a referência comercial de 11/2026, vencimento de 30/11/2026, com comprovante original preservado. A mensalidade de 12/2026, vencida em 30/12/2026, corresponde ao novo ciclo até 30/01/2027, no valor de R$ 79,90. Não haverá cobrança duplicada nem bloqueio antes de cinco dias contados da exibição deste aviso. Nenhuma nova cobrança foi emitida por este aviso. Os próximos ciclos seguem o dia 30 e carência padrão de cinco dias.',
  published_at:'2027-01-01T22:33:23Z',displayed_at:null,evidence_type:null,activated_at:null,grace_until:null,acknowledged_at:null};

test('fluxo realista preserva histórico e mostra a mensalidade pendente sem cobrar',async({page},info)=>{
  await mockCashierBackend(page);await seedCashierSession(page);
  await page.addInitScript(()=>{
    sessionStorage.setItem('koma_caixa_role','admin');
    sessionStorage.setItem('koma_active_tab','inicio');
    sessionStorage.setItem('koma_active_subtab','resumo');
    sessionStorage.setItem('koma_operator_session_caixa',JSON.stringify({token:'playwright-e2e-token',expiresAt:Date.now()+86400000,user:{id:'qa-admin',nome:'Admin QA',role:'admin',restaurante_id:99001}}));
  });
  let displayed=false, acknowledged=false, posts=0, charges=0;
  const seen='2027-01-02T04:04:12.452932Z';
  await page.route('**/api/subscription/cycle-realignment/notice',route=>route.fulfill({json:{notice:{...notice,displayed_at:displayed?seen:null,evidence_type:displayed?'displayed':null,acknowledged_at:acknowledged?seen:null,activated_at:displayed?'2027-01-02T04:10:00Z':null,grace_until:displayed?'2027-01-07T04:04:12.452932Z':null}}}));
  await page.route('**/api/subscription/cycle-realignment/notices/read',route=>route.fulfill({json:{notices:acknowledged?[{publication_id:pub,message:notice.message,published_at:notice.published_at,acknowledged_at:seen}]:[]}}));
  await page.route('**/api/subscription/cycle-realignment/notice/*/displayed',route=>{posts++;displayed=true;return route.fulfill({json:{seen_at:seen,evidence_type:'displayed'}})});
  await page.route('**/api/subscription/cycle-realignment/notice/*/acknowledged',route=>{acknowledged=true;return route.fulfill({json:{acknowledged:true,acknowledged_at:seen,displayed_at:seen}})});
  await page.route('**/payments/direct-pix/billing-status',route=>route.fulfill({json:{status:'overdue',open_total:'79.90',due_at:'2026-12-30T03:00:00Z',grace_until:'2027-01-07T04:04:12Z',new_sales_allowed:true,can_manage_billing:true,plan_label:'KÔMA Founders',expected_amount:'79.90',is_founder:true,payment_provider:'asaas',payment_state:'pending'}}));
  await page.route('**/api/subscription',route=>route.fulfill({json:{contractAccepted:true,subscription:{status:'past_due',provider:'asaas',billingCycle:'monthly',paymentMethodType:'pix',trialEndsAt:'2026-12-01T03:00:00Z',firstChargeEligibleAt:'2026-12-01T03:00:00Z',lastFreeDay:'2026-11-30',trialStartsAfterSetup:false,nextDueAt:'2026-12-30T03:00:00Z',graceDays:5,graceUntil:'2027-01-07T04:04:12Z',planLabel:'KÔMA Founders',expectedAmount:'79.90',isFounder:true,hasPayerTaxId:true,cycleRealignment:{commercialPeriod:'2026-12',dueAt:'2026-12-30T03:00:00Z',graceUntil:'2027-01-07T04:04:12Z',nextCycleDueAt:'2027-01-30T03:00:00Z',amount:'79.90',status:'pending_emission'},currentInvoice:{id:'qa-historical',period:'2026-12',commercialPeriod:'2026-11',commercialDueAt:'2026-11-30T03:00:00Z',dueAt:'2026-12-01T03:00:00Z',status:'paid',provider:'asaas',amount:'79.90',paidAt:'2026-12-16T15:00:00Z'}}}}));
  await page.route('**/api/subscription/access-policy',route=>route.fulfill({json:{delinquency:{restricted:false,restricted_scopes:[]}}}));
  await page.route('**/api/subscription/asaas/charge',route=>{charges++;return route.fulfill({status:500})});
  await page.goto('/?view=caixa');
  const card=page.getByTestId('koma-cycle-realignment-notice');
  await expect(card).toBeVisible({timeout:20000});
  await card.scrollIntoViewIfNeeded();
  await expect.poll(()=>posts,{timeout:12000}).toBe(1);
  await expect(card).toContainText('Exibição registrada');
  await page.screenshot({path:info.outputPath('qa-aviso.png')});
  await card.getByRole('button',{name:'Marcar como lido'}).click();
  await expect(page.getByTestId('koma-cycle-realignment-history')).toBeVisible();
  await page.reload();
  const history=page.getByTestId('koma-cycle-realignment-history');
  await expect(history).toBeVisible();
  await history.getByText('Histórico de avisos').click();
  await expect(history).toContainText('Lido em');
  await page.getByTestId('koma-billing-trigger').click();
  await page.getByTestId('koma-billing-details').getByRole('button',{name:'Ver pagamento'}).click();
  const panel=page.getByTestId('subscription-control-panel');
  await expect(panel).toBeVisible();
  await expect(panel).toContainText('Mensalidade 2026-12 em aberto');
  await expect(panel).toContainText('30/12/2026');
  await expect(panel).toContainText('07/01/2027, 01:04:12');
  await expect(panel).toContainText('30/01/2027');
  await expect(panel).toContainText('Cobrança ainda não emitida');
  await expect(panel).toContainText('Referência comercial 2026-11 quitada');
  await expect(panel).not.toContainText('Referência comercial 2026-12 quitada');
  await expect(panel).not.toContainText('Fatura 2026-12 paga');
  expect(charges).toBe(0);expect(posts).toBe(1);
  await panel.scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('qa-plano.png')});
});
