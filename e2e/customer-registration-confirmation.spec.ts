import { expect, test } from '@playwright/test';

test('confirmação sem token orienta o cliente em vez de esperar indefinidamente', async ({ page }) => {
  const app = 'http://127.0.0.1:' + (process.env.KOMA_E2E_PORT || '4173');
  await page.route('**/*', route => new URL(route.request().url()).origin === app ? route.continue() : route.abort());
  await page.goto('/confirmar-cadastro');
  await expect(page.getByRole('alert')).toContainText('Abra o link de confirmação enviado ao seu e-mail.');
  await expect(page.getByText('Validando seu link com segurança…')).toHaveCount(0);
});

test('confirmação em outra aba recupera a sessão via cookie somente no restaurante correspondente', async ({ page, context }) => {
  const app = 'http://127.0.0.1:' + (process.env.KOMA_E2E_PORT || '4173');
  const api = 'http://127.0.0.1:8000';
  const profile = {id:'qa-customer',nome:'Cliente QA',telefone:'88999990001',email:'qa@example.test',email_verificado:true};
  const { publicMenuPayload } = await import('./fixtures/menu-parity');
  let confirmed = false;
  let restoredProfile = profile;
  let restores = 0;
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.origin === app) return route.continue();
    if (url.origin !== api) return route.abort();
    if (url.pathname.endsWith('/public')) {
      const rid = Number(url.searchParams.get('restaurante_id'));
      return route.fulfill({json:{...publicMenuPayload,restaurante:{...publicMenuPayload.restaurante,id:rid}}});
    }
    if (url.pathname.endsWith('/cadastro/solicitar')) return route.fulfill({status:202,json:{}});
    if (url.pathname.endsWith('/cadastro/confirmar')) {
      confirmed=true;
      restoredProfile = route.request().postDataJSON().token.includes('wrong')
        ? {...profile,id:'other-customer',email:'other@example.test'}
        : profile;
      return route.fulfill({json:{access_token:'synthetic',restaurante_id:2,cliente:restoredProfile}});
    }
    if (url.pathname.endsWith('/sessao')) {
      if (confirmed && url.searchParams.get('restaurante_id')==='2') {
        restores++;
        return route.fulfill({json:{access_token:'synthetic',cliente:restoredProfile}});
      }
      return route.fulfill({status:204});
    }
    if (url.pathname.endsWith('/me')) return route.fulfill({json:profile});
    return route.fulfill({json:{}});
  });
  const openMenu = async (tab: typeof page, id: number) => {
    await tab.goto('/cardapio?restaurante_id='+id);
    await expect(tab.locator('#btn-login-trigger:visible,#mobile-nav-account:visible').first()).toBeVisible();
  };
  await openMenu(page,2);
  await page.locator('#btn-login-trigger:visible,#mobile-nav-account:visible').first().click();
  await page.getByRole('button',{name:'Criar Conta',exact:true}).click();
  await page.getByLabel('Nome completo',{exact:true}).fill('Cliente QA');
  await page.locator('#auth-register-form input[type=email]').fill('qa@example.test');
  await page.getByLabel('Celular / WhatsApp (com DDD)',{exact:true}).fill('88999990001');
  await page.getByLabel('Criar senha',{exact:true}).fill('senha-sintetica');
  await page.locator('#auth-register-form button[type=submit]').click();
  await expect(page.locator('#auth-modal-card')).toContainText('Confira seu e-mail');
  const other=await context.newPage();
  await openMenu(other,3);
  const link=await context.newPage();
  await link.goto('/confirmar-cadastro#token=2.synthetic-wrong-account-token');
  await expect(link.getByText('Conta confirmada. Você já pode continuar no cardápio.')).toBeVisible();
  await expect.poll(()=>restores).toBeGreaterThan(0);
  await expect(page.locator('#auth-modal-card')).toContainText('Confira seu e-mail');
  expect(await page.evaluate(()=>sessionStorage.getItem('koma_customer_session:2'))).toBeNull();
  await link.goto('/confirmar-cadastro#token=2.synthetic-registration-token');
  await expect(link.getByText('Conta confirmada. Você já pode continuar no cardápio.')).toBeVisible();
  await expect(page.locator('#auth-modal-card')).toHaveCount(0);
  await expect.poll(()=>page.evaluate(()=>!!sessionStorage.getItem('koma_customer_session:2'))).toBe(true);
  expect(restores).toBeGreaterThan(0);
  expect(await other.evaluate(()=>sessionStorage.getItem('koma_customer_session:3'))).toBeNull();
  expect(await other.evaluate(()=>sessionStorage.getItem('koma_customer_session:2'))).toBeNull();
});

test('telefone existente: etapa segura tem reenvio e retorno ao cardápio se página recarregar', async ({ page }) => {
  const app = 'http://127.0.0.1:' + (process.env.KOMA_E2E_PORT || '4173');
  let sends=0;
  let confirmations=0;
  await page.route('**/*', route => {
    const url=new URL(route.request().url());
    if(url.origin===app) return route.continue();
    if(url.pathname.endsWith('/cadastro/confirmar')) { confirmations++; return route.fulfill({json:{status:'phone_verification_required',restaurante_id:2,registration_token:'2.synthetic-phone-capability',detail:'Seu e-mail foi confirmado. Confirme também o número.'}}); }
    if(url.pathname.endsWith('/telefone/solicitar')) { sends++; return route.fulfill({status:202,json:{detail:'Código enviado ao WhatsApp informado.'}}); }
    return route.abort();
  });
  await page.goto('/confirmar-cadastro#token=2.synthetic-registration-token');
  await expect(page.getByText(/Seu e-mail foi confirmado/)).toBeVisible();
  expect(await page.evaluate(()=>sessionStorage.getItem('koma_customer_session:2'))).toBeNull();
  await page.getByRole('button',{name:'Confirmar meu telefone'}).click();
  await expect(page.getByRole('textbox',{name:'Código recebido'})).toBeVisible();
  await page.getByRole('button',{name:'Reenviar código'}).click();
  expect(sends).toBe(2);
  await page.reload();
  await expect(page.getByRole('alert')).toContainText('Abra o link de confirmação enviado ao seu e-mail.');
  await expect(page.getByRole('button',{name:'Voltar ao cardápio'})).toBeVisible();
  expect(confirmations).toBe(1);
  expect(await page.evaluate(()=>sessionStorage.getItem('koma_customer_session:2'))).toBeNull();
});
