import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const publicationId='090e98b4-e2ba-4cef-b262-b941bbf68c65';
const revision='a'.repeat(64);
const seenAt='2027-01-01T15:00:00Z';
const notice = {
  publication_id:publicationId,approval_id:'190e98b4-e2ba-4cef-b262-b941bbf68c65',
  message:'Correção do calendário da mensalidade. O pagamento anterior permanece registrado. O próximo vencimento é 30/12/2026, competência 2026-12, valor R$ 79,90. Você terá cinco dias após a confirmação da apresentação deste aviso, sem cobrança automática. A carência dos próximos ciclos permanece cinco dias.',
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
  await page.addInitScript(()=>{
    let visibility='hidden';
    Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visibility});
    Object.defineProperty(window,'qaSetVisibility',{value:(value:string)=>{visibility=value;document.dispatchEvent(new Event('visibilitychange'));}});
  });
  let displayed=false, reads=0;
  const postBodies:unknown[]=[];
  await page.route('**/api/subscription/cycle-realignment/notice',route=>{
    reads++;
    return route.fulfill({json:{notice:{...notice,displayed_at:displayed?seenAt:null,evidence_type:displayed?'displayed':null}}});
  });
  await page.route('**/api/subscription/cycle-realignment/notice/*/displayed',route=>{
    expect(route.request().method()).toBe('POST');
    expect(route.request().url()).toContain(publicationId);
    postBodies.push(route.request().postDataJSON());displayed=true;
    return route.fulfill({json:{id:'qa-evidence',seen_at:seenAt,evidence_type:'displayed'}});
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
  await page.reload();
  await expect(banner).toContainText('Exibição registrada');
  await page.evaluate(()=>{(window as unknown as {qaSetVisibility:(v:string)=>void}).qaSetVisibility('visible')});
  await expect.poll(()=>reads).toBeGreaterThan(2);
  expect(postBodies).toHaveLength(1);
});

test('usuário caixa não lê nem registra aviso reservado ao administrador',async({page})=>{
  await mockCashierBackend(page);await seedCashierSession(page);
  let reads=0,writes=0;
  await page.route('**/api/subscription/cycle-realignment/notice',route=>{reads++;return route.fulfill({json:{notice}})});
  await page.route('**/api/subscription/cycle-realignment/notice/*/displayed',route=>{writes++;return route.fulfill({json:{}})});
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await expect(page.getByTestId('koma-cycle-realignment-notice')).toHaveCount(0);
  expect(reads).toBe(0);expect(writes).toBe(0);
});
