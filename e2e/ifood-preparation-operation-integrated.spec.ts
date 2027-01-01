import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const merchant = '6cf96ed2-08fd-4d90-9e06-53966897f2af';
const requestId = '8cf96ed2-08fd-4d90-9e06-53966897f2af';
const bindingId = '9cf96ed2-08fd-4d90-9e06-53966897f2af';
const base = '**/api/integracoes/canais/ifood';
const baseSnapshot = {
  checked_at:'2027-01-01T20:00:00Z',worker_status:'not_proven',evidence_environment:'unverified',
  binding_environment:'production',
};
const inactive = {...baseSnapshot,authorization_state:'authorized_inactive',queue:null,window_metrics:null,
  last_received_at:null,last_acknowledged_at:null,last_reference_at:null,last_linked_order_at:null};
const active = {...baseSnapshot,authorization_state:'authorized',binding_environment:'test',
  last_received_at:'2027-01-01T19:00:00Z',last_acknowledged_at:'2027-01-01T19:00:01Z',
  last_reference_at:'2027-01-01T19:00:03Z',last_linked_order_at:'2027-01-01T19:00:02Z',
  queue:{pending_count:17,retry_pending_count:2,processing_count:1,needs_review_count:1,dead_letter_count:0,oldest_pending_age_seconds:90000},
  window_metrics:{sampled_count:20,sample_limit:500,sample_truncated:false,window_hours:24}
};

test('preparação comercial inativa e sincronização local ficam separadas, sem operações',async ({page},info)=>{
  await mockCashierBackend(page);
  await seedCashierSession(page,{preserveNavigationOnReload:true});
  let activeBinding=false;
  let operationalStatus=403;
  let holdOperation=false;
  let releaseOperation=()=>{};
  let gate=new Promise<void>(resolve=>releaseOperation=resolve);
  const ifoodRequests: {method:string,path:string}[]=[];
  page.on('request',request=>{
    const path=new URL(request.url()).pathname;
    if(path.startsWith('/api/integracoes/canais/ifood')) ifoodRequests.push({method:request.method(),path});
  });
  await page.route(base,route=>route.fulfill({json:{
    provider:'ifood',connection:{state:activeBinding?'conectado':'nao_conectado',activity_state:'active_recent',
      merchant_id:activeBinding?merchant:null,merchant_name:activeBinding?'Loja QA':null,
      environment:activeBinding?'test':'production',authorization_status:'authorized',authorized_modules:{events:true,order:true},
      last_event_at:activeBinding?'2027-01-01T19:00:00Z':null,last_error:'ERRO_BRUTO_PRIVADO_NAO_EXIBIR',
      module_limitations:[],auto_accept:false,server_managed_credentials:true},
    payment_mappings:{prepaid:[],collect_on_delivery:[],review:[]},internal_methods:[]
  }}));
  await page.route(base+'/onboarding',route=>route.fulfill({json:activeBinding?{id:null,status:'not_started',binding:null}:{
    id:requestId,status:'verified_ready_for_test',merchant_id:merchant,
    binding:{id:bindingId,merchant_id:merchant,environment:'production',active:false,auto_accept:false,
      authorization_status:'authorized',authorized_modules:{events:true,order:true}}
  }}));
  await page.route(base+'/catalogo/pendencias?*',route=>route.fulfill({json:{pending_items:[],links:[],local_products:[],local_modifiers:[]}}));
  await page.route(base+'/operacao',async route=>{
    expect(route.request().method()).toBe('GET');
    if(holdOperation) await gate;
    await route.fulfill({status:operationalStatus,json:operationalStatus===200?(activeBinding?active:inactive):{detail:'DADO_PRIVADO_PROVEDOR'}});
  });
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab',{name:'Canais'}).click();
  const nav=page.getByRole('navigation',{name:'Configurações do iFood'});
  await expect(page.getByText('Autorizado · inativo',{exact:true})).toBeVisible();
  await nav.getByRole('button',{name:'Sincronização'}).click();
  await expect(page.getByRole('alert')).toContainText('Não foi possível consultar');
  await expect(page.getByText(/DADO_PRIVADO_PROVEDOR|ERRO_BRUTO_PRIVADO_NAO_EXIBIR/)).toHaveCount(0);
  operationalStatus=200;
  await page.getByRole('button',{name:'Atualizar situação dos pedidos'}).click();
  await expect(page.getByText('Autorizado, vínculo inativo',{exact:true})).toBeVisible();
  await expect(page.getByText('Motor não comprovado')).toBeVisible();
  await expect(page.getByText('Fila local de eventos',{exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Conferir prévia de preparação'}).click();
  await expect(page.getByRole('region',{name:'Prévia de preparação do catálogo'})).toBeVisible();
  await expect(nav.getByRole('button',{name:'Produtos'})).toHaveAttribute('aria-pressed','true');
  await expect(page.getByRole('button',{name:/aplicar|liberar|ativar|publicar/i})).toHaveCount(0);
  activeBinding=true;
  await page.getByRole('button',{name:'Atualizar situação do iFood'}).click();
  await expect(page.getByText('Ambiente de teste',{exact:true})).toBeVisible();
  await nav.getByRole('button',{name:'Sincronização'}).click();
  await expect(page.getByText('Fila local de eventos',{exact:true})).toBeVisible();
  await expect(page.getByText('17',{exact:true})).toBeVisible();
  await expect(page.getByRole('button',{name:'Conferir prévia de preparação'})).toHaveCount(0);
  await page.screenshot({path:info.outputPath('sincronizacao-integrada.png'),fullPage:true});
  const lastObservation=page.getByText(/Consultado em .*hora local/);
  await lastObservation.scrollIntoViewIfNeeded();
  expect(await lastObservation.evaluate(el=>{
    const r=el.getBoundingClientRect();
    const point=document.elementFromPoint(r.left+r.width/2,r.top+r.height/2);
    return point===el || el.contains(point);
  })).toBeTruthy();
  await page.screenshot({path:info.outputPath('sincronizacao-registros.png')});

  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBeTruthy();
  // Parent reload invalidates the old snapshot on binding change before re-reading.
  activeBinding=false;
  holdOperation=true;
  await page.getByRole('button',{name:'Atualizar situação do iFood'}).click();
  await expect(page.getByText('Consultando registros locais…')).toBeVisible();
  await expect(page.getByText('17',{exact:true})).toHaveCount(0);
  holdOperation=false;
  releaseOperation();
  await expect(page.getByText('Autorizado, vínculo inativo',{exact:true})).toBeVisible();
  await expect(page.getByText('Fila local de eventos',{exact:true})).toHaveCount(0);
  // Browser reload must not recover a stale operational result or skip the authorization read.
  await page.reload();
  await page.getByRole('tab',{name:'Canais'}).click();
  await nav.getByRole('button',{name:'Sincronização'}).click();
  await expect(page.getByText('Autorizado, vínculo inativo',{exact:true})).toBeVisible();
  await expect(page.getByText('17',{exact:true})).toHaveCount(0);
  await expect(page.getByText(/DADO_PRIVADO_PROVEDOR|ERRO_BRUTO_PRIVADO_NAO_EXIBIR/)).toHaveCount(0);
  expect(ifoodRequests.every(request=>request.method==='GET')).toBeTruthy();
  expect(ifoodRequests.every(request=>[
    '/api/integracoes/canais/ifood','/api/integracoes/canais/ifood/onboarding',
    '/api/integracoes/canais/ifood/operacao','/api/integracoes/canais/ifood/catalogo/pendencias',
  ].includes(request.path))).toBeTruthy();
});
