import {expect,test} from '@playwright/test';

const receipt = {
  protocol:'KOMA-QA-CANCEL',
  acceptedAtBrasilia:'2027-01-01T12:00:00-03:00',
  contractingParty:{name:'QA',taxId:'52998224725',taxIdKind:'cpf',restaurantName:'Loja QA',email:'qa@example.test',phone:'85999999999'},
  representative:{name:'QA',taxId:'52998224725',role:'Titular'},
  commercial:{plan:'pocket',billingCycle:'mensal',fixedMonthlyPrice:'99.90',billingAmount:'99.90',marketplaceRate:'0.000000'},
  documents:{version:'3.8.1',terms:{hash:'qa'},commercial:{hash:'qa'}},evidence:{sourceIp:'127.0.0.1'},
};
const data={plan:'pocket',billing_cycle:'mensal',restaurant_name:'Loja QA',operation_profile:'generic',responsible_name:'QA',email:'qa@example.test',phone:'85999999999'};
test('novo checkout prospectivo e cancelamento pré-tenant persistido',async({page})=>{
  const prospective=process.env.VITE_KOMA_LEGAL_PF_381_ENABLED==='true';
  await page.route('**/api/contracts/payment-methods-v2',r=>r.fulfill({json:{checkoutVersion:'v5',pix:true,credit_card:false}}));
  await page.route('**/api/contracts/payment-options?**',r=>r.fulfill({json:{plan:'pocket',billingCycle:'mensal',options:[{method:'pix',available:true,totalAmount:'99.90',surchargeAmount:'0.00'}]}}));
  let cancelled=false, posts=0;
  await page.route('**/api/signups/current',r=>r.fulfill({json:{id:'signup-qa',data,receipt,activation:{status:'awaiting_release'},preActivationCancelled:cancelled}}));
  await page.route('**/api/signups/current/cancel',r=>{
    posts++;
    expect(r.request().method()).toBe('POST');
    expect(r.request().headers()['x-signup-token']).toBe('qa-synthetic-resume');
    cancelled=true;return r.fulfill({json:{status:'cancelled',cancelled:true}});
  });
  await page.route('**/api/contracts/*/billing/**',r=>{throw Error('Não deve selecionar pagamento nem emitir na prova de cancelamento: '+r.request().method());});
  await page.goto('/contratar/pocket');
  if(prospective){
    await expect(page.getByText(/7 dias grátis completos desde o aceite comercial/).first()).toBeVisible();
    await expect(page.getByText(/implantação não reinicia nem adia/).first()).toBeVisible();
    await expect(page.getByText(/5 dias de carência/)).toBeVisible();
  }else{
    await expect(page.getByText(/7 dias grátis começam após os quatro itens essenciais/).first()).toBeVisible();
    await expect(page.getByText(/7 dias grátis completos desde o aceite comercial/)).toHaveCount(0);
  }
  await page.evaluate(()=>localStorage.setItem('koma_signup_resume','qa-synthetic-resume'));
  await page.reload();
  const cancel=page.getByTestId('pre-activation-cancel');
  await expect(cancel).toBeVisible();
  await page.getByRole('button',{name:'Retomar inscrição'}).click();
  await expect(page.getByRole('heading',{name:'Recebemos sua contratação.'})).toBeVisible();
  await cancel.getByRole('button',{name:'Cancelar contratação',exact:true}).click();
  expect(posts).toBe(0);
  await cancel.getByRole('button',{name:'Confirmar cancelamento'}).click();
  await expect(page.getByTestId('pre-activation-cancelled')).toBeVisible();
  await expect(page.getByRole('radio',{name:/Pix/})).toHaveCount(0);
  expect(posts).toBe(1);
  await page.reload();
  await expect(page.getByTestId('pre-activation-cancelled')).toBeVisible();
  expect(posts).toBe(1);
});

test('checkout vinculado não promete novo prazo sem prova de primeira contratação',async({page})=>{
  await page.route('**/api/contracts/payment-methods-v2',r=>r.fulfill({json:{checkoutVersion:'v5',pix:true,credit_card:false}}));
  await page.goto('/contratar/pocket?vincular=1');
  await expect(page.getByText(/Na vinculação ou reaceite, o calendário existente é preservado/).first()).toBeVisible();
  await expect(page.getByText(/7 dias grátis completos desde o aceite comercial/)).toHaveCount(0);
  await expect(page.getByTestId('pre-activation-cancel')).toHaveCount(0);
});


test('cancelamento 409 já vinculado não reenvia nem promete cancelamento',async({page})=>{
  await page.addInitScript(()=>localStorage.setItem('koma_signup_resume','qa-409-resume'));
  await page.route('**/api/contracts/payment-methods-v2',r=>r.fulfill({json:{checkoutVersion:'v5',pix:true,credit_card:false}}));
  await page.route('**/api/signups/current',r=>r.fulfill({json:{id:'signup-qa',data,receipt,activation:{status:'awaiting_release'},preActivationCancelled:false}}));
  let posts=0;
  await page.route('**/api/signups/current/cancel',r=>{posts++;return r.fulfill({status:409,json:{detail:'Já vinculado'}});});
  await page.goto('/contratar/pocket');
  const cancel=page.getByTestId('pre-activation-cancel');
  await cancel.getByRole('button',{name:'Cancelar contratação',exact:true}).click();
  await cancel.getByRole('button',{name:'Confirmar cancelamento'}).click();
  await expect(cancel.getByRole('alert')).toContainText('Meu Plano');
  await expect(cancel.getByRole('button',{name:'Cancelar contratação',exact:true})).toHaveCount(0);
  await expect(page.getByTestId('pre-activation-cancelled')).toHaveCount(0);
  expect(posts).toBe(1);
});
