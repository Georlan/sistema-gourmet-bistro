import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const merchant = '6cf96ed2-08fd-4d90-9e06-53966897f2af';
const requestId = '8cf96ed2-08fd-4d90-9e06-53966897f2af';
const bindingId = '9cf96ed2-08fd-4d90-9e06-53966897f2af';
const itemId = '1cf96ed2-08fd-4d90-9e06-53966897f2af';
const manifest = [{ external_path_key: itemId, local_id: 'item-qa-1' }];

test('preparação comercial inativa: valida manifesto, recusa acesso e escopo, e mostra só prévia', async ({ page }, info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let status = 403;
  let eligible = true;
  let responseMode:'valid'|'conflict'|'unsafe'='valid';
  const posted: unknown[] = [];
  let liveQueueReads = 0;
  await page.route('**/api/integracoes/canais/ifood/catalogo/pendencias?merchant_id=*', route => {
    liveQueueReads++;
    return route.fulfill({json:{pending_items:[],links:[],local_products:[],local_modifiers:[]}});
  });
  await page.route('**/api/integracoes/canais/ifood', route => route.fulfill({json:{
    provider:'ifood', connection:{state:'nao_conectado',activity_state:'idle_no_orders',merchant_id:null,merchant_name:null,
      environment:'production',authorization_status:'authorized',authorized_modules:{events:true,order:true},
      module_limitations:[],last_event_at:null,last_error:null,auto_accept:false,server_managed_credentials:true},
    payment_mappings:{prepaid:[],collect_on_delivery:[],review:[]},internal_methods:[]
  }}));
  await page.route('**/api/integracoes/canais/ifood/onboarding', route => route.fulfill({json:{
    id:requestId,status:'verified_ready_for_test',merchant_id:merchant,
    binding:{id:bindingId,merchant_id:merchant,environment:'production',active:!eligible,auto_accept:false,
      authorization_status:'authorized',authorized_modules:{events:true,order:true}}
  }}));
  await page.route('**/api/integracoes/canais/ifood/onboarding/preparacao/previa', route => {
    expect(route.request().method()).toBe('POST');
    posted.push(route.request().postDataJSON());
    return route.fulfill({status,json:status!==200?{detail:'detalhe não confiável'}:{
      state:responseMode==='conflict'?'preparacao_com_conflitos':'preparacao_estrutural_previa',
      scope:{restaurant_id:99001,merchant_id:merchant,onboarding_id:requestId,binding_id:bindingId,binding_revision:'rev-local'},
      preview_id:'a'.repeat(64),source_verification:'declarada_nao_verificada_no_ifood',
      promotion:'blocked',commercial_ready:responseMode==='unsafe',applied:false,blockers:['manifest_source_unverified','catalog_completeness_unverified','operational_release_blocked',...(responseMode==='conflict'?['mapping_conflicts']:[])],
      new:responseMode==='conflict'?[]:manifest,existing:[],conflicts:responseMode==='conflict'?[{external_path_key:itemId,reason:'local_product_not_found'}]:[]
    }});
  });
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab',{name:'Canais'}).click();
  await page.getByRole('button',{name:'Preparar catálogo (prévia)'}).click();
  const panel = page.getByRole('region',{name:'Prévia de preparação do catálogo'});
  await expect(panel).toContainText('Não ativa');
  await expect(panel.getByLabel('ID da unidade iFood')).toHaveValue(merchant);
  await expect(panel.getByLabel('ID da unidade iFood')).not.toBeEditable();
  await panel.getByLabel('Referência da autorização').fill('ticket:123456');
  await panel.getByLabel('Manifesto autorizado (JSON)').fill('{"credentials":"nao-exibir"}');
  const preview = panel.getByRole('button',{name:'Gerar prévia'});
  await preview.click();
  await expect(panel.getByRole('alert')).toContainText(/manifesto inválido/i);
  expect(posted).toEqual([]);
  await panel.getByLabel('Manifesto autorizado (JSON)').fill(JSON.stringify(manifest));
  await preview.click();
  await expect(panel.getByRole('alert')).toContainText(/sem permissão/i);
  expect(posted).toHaveLength(1);
  status=409;
  await preview.click();
  await expect(panel.getByRole('alert')).toContainText(/situação da unidade mudou/i);
  status=200;
  await preview.click();
  await expect(panel.getByRole('status')).toContainText('Prévia gerada');
  await expect(panel).toContainText('1 novo vínculo proposto');
  await expect(panel).toContainText('Não verificada no iFood');
  await expect(panel).toContainText('Liberação comercial bloqueada');
  await expect(panel.getByRole('button',{name:/aplicar|liberar|ativar|publicar/i})).toHaveCount(0);
  expect(posted).toEqual(Array(3).fill({
    merchant_id:merchant,onboarding_id:requestId,binding_id:bindingId,
    source:'owner_authorized_manifest',evidence_reference:'ticket:123456',entries:manifest
  }));
  expect(liveQueueReads).toBe(0);
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBeTruthy();
  await panel.getByRole('status').scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('preview.png')});
  await panel.getByLabel('ID da unidade iFood').scrollIntoViewIfNeeded();
  await page.screenshot({path:info.outputPath('form.png')});
  responseMode='conflict';
  await preview.click();
  await expect(panel.getByRole('status')).toContainText('Prévia gerada com conflitos');
  await expect(panel).toContainText('Produto local não encontrado');
  await expect(panel.getByRole('button',{name:/aplicar|liberar|ativar|publicar/i})).toHaveCount(0);
  responseMode='unsafe';
  await preview.click();
  await expect(panel.getByRole('alert')).toContainText('não é somente leitura');
  await expect(panel.getByRole('status')).toHaveCount(0);
  responseMode='valid';
  await panel.getByLabel('Ou carregar arquivo JSON').setInputFiles({name:'invalido.json',mimeType:'application/json',buffer:Buffer.from('{}')});
  await expect(panel.getByRole('alert')).toContainText('Manifesto inválido');
  await panel.getByLabel('Ou carregar arquivo JSON').setInputFiles({name:'manifesto.json',mimeType:'application/json',buffer:Buffer.from(JSON.stringify({entries:manifest}))});
  await expect(panel.getByLabel('Manifesto autorizado (JSON)')).toHaveValue(JSON.stringify({entries:manifest}));
  await preview.click();
  await expect(panel.getByRole('status')).toContainText('Prévia gerada');
  await panel.getByLabel('Referência da autorização').fill('ticket:123457');
  await expect(panel.getByRole('status')).toHaveCount(0);
  eligible=false;
  await page.getByRole('button',{name:'Atualizar situação do iFood'}).click();
  await expect(panel).toHaveCount(0);
});
