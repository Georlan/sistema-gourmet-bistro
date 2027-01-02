import {expect,test,type Page} from '@playwright/test';

const rid=98701,base='/api/super-admin/billing/restaurants/'+rid+'/cycle-realignment';
const due='2026-12-30T03:00:00Z',shown='2027-01-01T21:00:00Z',grace='2027-01-06T21:00:00Z';
const approval={id:'approval-qa',revision:'a'.repeat(64),historical_invoice_id:'inv-cycle-qa',first_due:due,first_competence:'2027-01',amount:'79.90'};
const proposal={tenant_id:rid,historical_invoice_id:'inv-cycle-qa',historical_start:'2026-12-01T03:00:00Z',historical_end:'2027-01-30T03:00:00Z',
  historical_period:'2026-12',historical_commercial_period:'2026-11',first_commercial_period:'2026-12',historical_paid_at:'2026-12-16T03:00:00Z',first_due:due,first_competence:'2027-01',
  amount:'79.90',contract_protocol:'KOMA-CTR-QA-SYNTHETIC',grace_days:5,revision:'a'.repeat(64),applied:false};
const notice={approval_id:approval.id,message:'Correção do calendário da mensalidade: pagamento preservado. Nenhuma nova cobrança foi emitida por este aviso.',revision:'b'.repeat(64),sent:false};
const activation={approval_id:approval.id,notice_at:shown,first_due:due,grace_deadline:grace,first_competence:'2027-01',commercial_period:'2026-12',amount:'79.90',revision:'c'.repeat(64)};

async function fixture(page:Page,permissions:string[],graceCorrection=false){
  await page.addInitScript(()=>sessionStorage.setItem('koma_super_admin_token','qa-token'));
  await page.route('**/health/live',route=>route.fulfill({json:{status:'ok'}}));
  const correction={approval_id:approval.id,revision:'e'.repeat(64),message:'Retificação do aviso anterior: cinco dias após o vencimento, até 04/01/2027 às 00:00.',first_due:due,original_grace_until:grace,corrected_grace_until:'2027-01-04T03:00:00Z',publication_id:null,published_at:null,displayed_at:null,applied_at:null};
  let state:any=graceCorrection?{approval,publication:{id:'publication-qa',published_at:'2027-01-01T20:00:00Z'},display:{at:shown,evidence_type:'displayed'},activation:{at:'2027-01-01T22:00:00Z',grace_until:grace},release:{at:'2027-01-01T22:01:00Z',manual_only:false},correction}:{approval:null};
  const calls:{route:string;method:string;body:any}[]=[];
  let invalidPreview=false, rejectPublish=false;
  const buildDetail = () => ({
    timezone: 'America/Fortaleza',
    restaurant: { id: 98701, name: 'Restaurante Founder Sintético', plan: 'pocket', billingMode: 'subscription', saasStatus: 'active' },
    payerReadiness: { hasEmail: true, emailPreview: 'founder@sintetico.test', name: 'Founder', hasTaxId: true },
    contract: {
      protocol: 'KOMA-CTR-20261201-AAA111BBB222',
      plan: 'pocket',
      billingCycle: 'monthly',
      fixedMonthlyPrice: '79.90',
      billingAmount: '79.90',
      legalVersion: 'v3.7',
      acceptedAt: { utc: '2026-11-24T03:00:00+00:00', fortalezaDate: '2026-11-24' },
    },
    founders: { cohortCode: 'founders_5', monthlyPrice: '79.90', isBeneficiary: true, usedHistoricalSlots: 1, activeSlots: 1, maxSlots: 5, tenantInHistory: true },
    resolvedPrice: { amount: '79.90', monthlyEquivalent: '79.90', billingCycle: 'monthly', source: 'founders_grant', planCode: 'pocket', planLabel: 'KÔMA Founders', isFounder: true, contractProtocol: 'KOMA-CTR-20261201-AAA111BBB222' },
    priceConflict: null,
    subscription: {
      status: 'active',
      provider: 'asaas',
      billingCycle: 'monthly',
      paymentMethodType: 'pix',
      onboardingCompletedAt: { utc: '2026-11-24T03:00:00+00:00', fortalezaDate: '2026-11-24' },
      trialStartedAt: { utc: '2026-11-24T03:00:00+00:00', fortalezaDate: '2026-11-24' },
      trialEndsAt: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
      lastFreeDay: '2026-11-30',
      firstChargeEligibleAt: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
      nextEmissionAt: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
      nextDueAt: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
      currentPeriodStart: { utc: '2026-11-24T03:00:00+00:00', fortalezaDate: '2026-11-24' },
      currentPeriodEnd: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
      billingDueDay: 10,
      paymentTermDays: 0,
      graceDays: 5,
      graceUntil: { utc: null, fortalezaDate: null },
      refundedPeriodStart: { utc: null, fortalezaDate: null },
      refundedPeriodEnd: { utc: null, fortalezaDate: null },
      lastPaidAt: { utc: null, fortalezaDate: null },
    },
    workerReadiness: { eligible: true, reason: 'eligible', meta: {} },
    invoices: [
      {id:'inv-cycle-qa',period:'2026-12',status:'paid',provider:'asaas',providerStatus:'RECEIVED',providerPaymentId:'qa-synthetic',paymentMethodType:'pix',
       fees:'0.00',subscriptionAmount:'79.90',totalAmount:'79.90',dueAt:{utc:'2026-12-01T03:00:00Z',fortalezaDate:'2026-12-01'},paidAt:{utc:'2026-12-16T03:00:00Z',fortalezaDate:'2026-12-16'}},
      {id:'inv-unpaid-qa',period:'2027-01',status:'open',provider:'asaas',fees:'0.00',subscriptionAmount:'79.90',totalAmount:'79.90',
       dueAt:{utc:'2027-01-30T03:00:00Z',fortalezaDate:'2027-01-30'},paidAt:{utc:null,fortalezaDate:null}}
    ],auditLogs:[],
  });
  await page.route('**/api/super-admin/**',async route=>{
    const url=new URL(route.request().url()),p=url.pathname,m=route.request().method();
    if(p==='/api/super-admin/operators/me')return route.fulfill({json:{permissions}});
    if(p==='/api/super-admin/billing/overview')return route.fulfill({json:{activeProvider:'asaas',asaas:{enabled:true,asaasEnv:'sandbox',apiKeyConfigured:true,webhookTokenConfigured:true},counts:{founders:1,overdue:0,restricted:0,integrationAlerts:0},tenants:[{restaurantId:String(rid),restaurantName:'Restaurante Founder Sintético',plan:'pocket',planLabel:'KÔMA Founders',isFounder:true,expectedAmount:'79.90',provider:'asaas',subscriptionStatus:'active',noticeStatus:'current',newSalesAllowed:true}] }});
    if(p==='/api/super-admin/billing/restaurants/'+rid+'/subscription')return route.fulfill({json:buildDetail()});
    if(p.startsWith(base)){
      const suffix=p.slice(base.length),body=m==='POST'?route.request().postDataJSON():null;
      calls.push({route:suffix,method:m,body});
      expect(route.request().headers()['authorization']).toBe('Bearer qa-token');
      if(suffix==='/status')return route.fulfill({json:state});
      if(suffix==='/grace-correction-preview')return route.fulfill({json:state.correction});
      if(suffix==='/grace-correction-publish'){
        expect(body).toEqual({revision:correction.revision,confirm_explicit:true,reason:'Retificação sintética'});
        state={...state,correction:{...correction,publication_id:'correction-pub',published_at:'2027-01-02T06:00:00Z'}};
        return route.fulfill({json:state.correction});
      }
      if(suffix==='/grace-correction-apply'){
        expect(body).toEqual({revision:correction.revision,confirm_explicit:true,reason:'Aplicação sintética'});
        expect(state.correction.displayed_at).toBeTruthy();
        state={...state,correction:{...state.correction,applied_at:'2027-01-02T06:05:00Z'}};
        return route.fulfill({json:state.correction});
      }
      if(suffix==='/preview')return route.fulfill({json:invalidPreview?{...proposal,tenant_id:rid+1}:proposal});
      if(suffix==='/approve'){
        expect(body).toEqual({invoice_id:'inv-cycle-qa',first_due_date:'2026-12-30',revision:proposal.revision,confirm_explicit:true,reason:'Aprovação sintética'});
        state={approval,publication:null,display:null,activation:null,release:null};return route.fulfill({json:{id:approval.id,applied:false}});
      }
      if(suffix.endsWith('/notice-preview'))return route.fulfill({json:notice});
      if(suffix.endsWith('/publish')){
        expect(body).toEqual({revision:notice.revision,confirm_explicit:true,reason:'Publicação sintética'});
        if(rejectPublish)return route.fulfill({status:409,json:{detail:'Prévia alterada; confira novamente.'}});
        state={...state,publication:{id:'publication-qa',published_at:'2027-01-01T20:00:00Z'}};
        return route.fulfill({json:{id:'publication-qa',delivered:false}});
      }
      if(suffix.endsWith('/activation-preview'))return route.fulfill({json:activation});
      if(suffix.endsWith('/activate')){
        expect(body).toEqual({revision:activation.revision,confirm_explicit:true,reason:'Ativação sintética'});
        state={...state,activation:{at:'2027-01-01T22:00:00Z',grace_until:grace}};
        return route.fulfill({json:{...activation,applied:true,emission_released:false}});
      }
      if(suffix==='/release-preview'){
        expect(url.searchParams.get('automatic_allowed')).toBe('true');
        return route.fulfill({json:{...activation,revision:'d'.repeat(64),competence:'2027-01',automatic_allowed:true,manual_only:false}});
      }
      if(suffix==='/release'){
        expect(body).toEqual({revision:'d'.repeat(64),confirm_explicit:true,reason:'Emissão automática sintética',automatic_allowed:true});
        state={...state,release:{at:'2027-01-01T22:01:00Z',manual_only:false}};
        return route.fulfill({json:{manual_only:false}});
      }
      throw Error('Rota mutável indevida '+suffix);
    }
    if(p.endsWith('/webhooks'))return route.fulfill({json:{events:[]}});
    if(p.endsWith('/founders'))return route.fulfill({json:{cohortCode:'founders_5',maxBeneficiaries:5,activeCount:1,totalHistoricalBeneficiaries:1,remainingSlots:4,monthlyPrice:'79.90',grants:[]}});
    if(m!=='GET')throw Error('Rota externa à realocação '+m+' '+p);
    return route.fulfill({json:p.endsWith('/restaurantes')?[]:{items:[],pendingCount:0}});
  });
  await page.goto('/super-admin');
  if((page.viewportSize()?.width??1366)<768)await page.getByRole('button',{name:/Abrir menu lateral/i}).click();
  await page.getByRole('button',{name:/^Financeiro$/i}).first().click();
  const billing=page.getByTestId('super-admin-billing-v5');
  await billing.getByRole('button',{name:'Gerenciar assinatura'}).last().click();
  const panel=page.getByTestId('superadmin-cycle-realignment');
  await panel.getByText('Realinhar calendário da mensalidade',{exact:true}).click();
  return {panel,calls,markCorrectionDisplayed:()=>{state={...state,correction:{...state.correction,displayed_at:'2027-01-02T06:01:00Z'}}},markDisplayed:()=>{state={...state,display:{at:shown,evidence_type:'displayed'}};},invalid:()=>{invalidPreview=true;},denyPublication:()=>{rejectPublish=true;},allowPublication:()=>{rejectPublish=false;}};
}

test('realinhamento exige prévias, confirmação distinta e exibição registrada sem emissão',async({page},info)=>{
  const {panel,calls,markDisplayed,denyPublication,allowPublication}=await fixture(page,['billing:read','billing:manage']);
  await expect(panel.getByText('1. Prévia sem alterações')).toBeVisible();
  const select=panel.getByLabel('Fatura paga de referência');
  await expect(select.locator('option')).toHaveCount(2);
  await select.selectOption('inv-cycle-qa');
  await panel.getByLabel('Novo vencimento').fill('2026-12-30');
  await panel.getByRole('button',{name:'Conferir prévia do calendário'}).click();
  await expect(panel.getByTestId('cycle-realignment-preview')).toContainText('2026-12 / 2027-01');
  await expect(panel.getByTestId('cycle-realignment-preview')).toContainText('Pagamento preservado · referência comercial 2026-11 (registro original 2026-12)');
  await panel.getByTestId('cycle-realignment-preview').scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('01-previsao.png')});
  const approve=panel.getByRole('button',{name:'Aprovar calendário'});
  await expect(approve).toBeDisabled();
  await panel.getByLabel('Motivo auditável do realinhamento').fill('Aprovação sintética');
  await expect(approve).toBeDisabled();
  await panel.getByRole('checkbox').check();
  await approve.click();
  await expect(panel.getByText('1. Aprovação registrada')).toBeVisible();
  await expect(panel).toContainText('competência interna 2027-01');
  await expect(panel.getByRole('button',{name:'Publicar aviso no aplicativo'})).toHaveCount(0);
  await panel.getByRole('button',{name:'Conferir texto do aviso'}).click();
  await expect(panel.getByTestId('cycle-notice-preview')).toContainText('pagamento preservado');
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await panel.getByLabel('Motivo auditável do realinhamento').fill('Publicação sintética');
  await panel.getByRole('checkbox').check();
  denyPublication();
  await panel.getByRole('button',{name:'Publicar aviso no aplicativo'}).click();
  await expect(panel.getByRole('alert')).toContainText('Confira o estado antes de tentar novamente');
  await expect(panel.getByRole('button',{name:'Publicar aviso no aplicativo'})).toHaveCount(0);
  expect(calls.filter(c=>c.route.endsWith('/publish'))).toHaveLength(1);
  allowPublication();
  await panel.getByRole('button',{name:'Conferir estado do realinhamento'}).click();
  await panel.getByRole('button',{name:'Conferir texto do aviso'}).click();
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await panel.getByLabel('Motivo auditável do realinhamento').fill('Publicação sintética');
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button',{name:'Publicar aviso no aplicativo'}).click();
  await expect(panel.getByText(/Aguardando exibição registrada/)).toBeVisible();
  await expect(panel.getByRole('button',{name:'Conferir prévia da ativação'})).toHaveCount(0);
  await panel.getByText(/Aguardando exibição registrada/).scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('02-publicado.png')});
  markDisplayed();
  await panel.getByRole('button',{name:'Conferir estado do realinhamento'}).click();
  await expect(panel.getByText(/Não comprova leitura/)).toBeVisible();
  await panel.getByRole('button',{name:'Conferir prévia da ativação'}).click();
  await expect(panel.getByTestId('cycle-activation-preview')).toContainText('06/01/2027');
  await panel.getByTestId('cycle-activation-preview').scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('03-ativacao.png')});
  await expect(panel.getByRole('checkbox')).not.toBeChecked();
  await panel.getByLabel('Motivo auditável do realinhamento').fill('Ativação sintética');
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button',{name:'Ativar novo calendário'}).click();
  await expect(panel.getByText('4. Autorizar emissão desta mensalidade')).toBeVisible();
  expect(calls.filter(c=>c.method==='POST').map(c=>c.route)).toEqual(['/preview','/approve','/approval-qa/publish','/approval-qa/publish','/approval-qa/activate']);
  await expect(panel.getByRole('button',{name:'Autorizar emissão',exact:true})).toHaveCount(0);
  await panel.getByRole('button',{name:'Conferir prévia da emissão'}).click();
  await expect(panel.getByTestId('cycle-release-preview')).toContainText('Automática (worker)');
  const release=panel.getByRole('button',{name:'Autorizar emissão',exact:true});
  await expect(release).toBeDisabled();
  await panel.getByLabel('Motivo auditável do realinhamento').fill('Emissão automática sintética');
  await expect(release).toBeDisabled();
  await panel.getByRole('checkbox').check();
  await release.click();
  await expect(panel.getByText(/Emissão automática autorizada/)).toBeVisible();
  expect(calls.filter(c=>c.method==='POST' && c.route==='/release')).toHaveLength(1);
});

test('realinhamento leitura apenas e prévia divergente falha fechada',async({page})=>{
  const {panel,calls,invalid}=await fixture(page,['billing:read']);
  await expect(panel.getByText(/Somente leitura/)).toBeVisible();
  await panel.getByLabel('Fatura paga de referência').selectOption('inv-cycle-qa');
  await panel.getByLabel('Novo vencimento').fill('2026-12-30');
  await panel.getByRole('button',{name:'Conferir prévia do calendário'}).click();
  await expect(panel.getByTestId('cycle-realignment-preview')).toBeVisible();
  await expect(panel.getByRole('button',{name:'Aprovar calendário'})).toHaveCount(0);
  invalid();
  await panel.getByRole('button',{name:'Conferir prévia do calendário'}).click();
  await expect(panel.getByRole('alert')).toContainText('Prévia inconsistente');
  await expect(panel.getByRole('button',{name:'Aprovar calendário'})).toHaveCount(0);
  expect(calls.filter(c=>c.method==='POST').map(c=>c.route)).toEqual(['/preview','/preview']);
});


test('retificação da carência preserva emissão e exige exibição antes de aplicar',async({page},info)=>{
  await page.clock.setFixedTime(new Date('2027-01-02T06:00:00Z'));
  const {panel,calls,markCorrectionDisplayed}=await fixture(page,['billing:read','billing:manage'],true);
  await expect(panel.getByText('Retificar carência excepcional',{exact:true})).toBeVisible();
  await expect(panel).toContainText('04/01/2027');
  await expect(panel.getByText(/Emissão automática autorizada/)).toBeVisible();
  await panel.getByRole('button',{name:'Conferir prévia da retificação'}).click();
  await panel.getByLabel('Motivo auditável',{exact:true}).fill('Retificação sintética');
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button',{name:'Publicar aviso corretivo'}).click();
  await expect(panel).toContainText('Aguardando exibição do aviso corretivo');
  await expect(panel.getByRole('button',{name:'Aplicar retificação'})).toHaveCount(0);
  markCorrectionDisplayed();
  await panel.getByRole('button',{name:'Conferir estado do realinhamento'}).click();
  await panel.getByRole('button',{name:'Conferir prévia da retificação'}).click();
  await panel.getByLabel('Motivo auditável',{exact:true}).fill('Aplicação sintética');
  await panel.getByRole('checkbox').check();
  await panel.getByRole('button',{name:'Aplicar retificação'}).click();
  await expect(panel).toContainText('Retificação aplicada em');
  await expect(panel.getByText(/Emissão automática autorizada/)).toBeVisible();
  expect(calls.filter(c=>c.method==='POST').map(c=>c.route)).toEqual(['/grace-correction-publish','/grace-correction-apply']);
  await panel.getByText('Retificar carência excepcional',{exact:true}).scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('retificacao-aplicada.png')});
});
