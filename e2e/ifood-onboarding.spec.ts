import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const MERCHANT_ID = '6cf96ed2-08fd-4d90-9e06-53966897f2af';
const RESUME_TOKEN = 'qa'.repeat(18);

async function captureQa(page: Page, projectName: string, name: string) {
  if (process.env.KOMA_CAPTURE_IFOOD_ONBOARDING !== 'true') return;
  const dir = path.join(process.cwd(), 'qa-ifood-onboarding');
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, `${projectName}-${name}.png`), fullPage: true });
}

test('já vendo no iFood: cria solicitação curta e mostra o próximo passo', async ({ page }, testInfo) => {
  let postedBody: Record<string, unknown> | null = null;
  await page.route('**/api/ifood-onboarding/requests/current', route =>
    route.fulfill({
      json: {
        id: 'req-e2e-42',
        status: 'received',
        source: 'new',
        restaurant_name: 'Pizzaria Don Romano',
        contact_name: 'João Romano',
        contact_email: 'joao@example.test',
        cnpj_masked: '11.***.***/0001-81',
        merchant_id: null,
        merchant_name: null,
        expires_at: '2027-01-05T00:00:00Z',
        next_step: 'Solicitação recebida.',
      },
    }),
  );
  let finishPost!: () => void;
  const waiting = new Promise<void>(resolve => { finishPost = resolve; });
  await page.route('**/api/ifood-onboarding/requests', async route => {
    await waiting;
    expect(route.request().headers().authorization).toBeUndefined();
    postedBody = route.request().postDataJSON() as Record<string, unknown>;
    return route.fulfill({
      status: 201,
      json: {
        id: 'req-e2e-42',
        status: 'received',
        resume_token: RESUME_TOKEN,
        expires_at: '2027-01-05T00:00:00Z',
        next_step: 'Solicitação recebida.',
      },
    });
  });

  await page.goto('/comecar');
  // Caminho do zero intacto como padrão.
  await expect(page.getByRole('tab', { name: /Começando do zero/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByLabel(/Nome do restaurante/)).toBeVisible();
  await captureQa(page, testInfo.project.name, 'comecar-do-zero');

  if (testInfo.project.use.hasTouch) {
    await page.getByRole('tab', { name: /Já vendo no iFood/ }).tap();
  } else {
    await page.getByRole('tab', { name: /Começando do zero/ }).press('ArrowRight');
    await expect(page.getByRole('tab', { name: /Já vendo no iFood/ })).toBeFocused();
  }
  await expect(page.getByText(/Nunca pedimos sua senha do iFood/)).toBeVisible();
  await expect(page.getByText(/importação automática do cardápio está indisponível/)).toBeVisible();
  await expect(page.getByLabel(/Plano desejado/)).toHaveCount(0);
  await expect(page.getByText(/sem senha agora/)).toHaveCount(0);
  // Único campo de senha: a do KÔMA, nunca a do iFood.
  await expect(page.locator('input[type="password"]')).toHaveCount(1);
  await expect(page.getByLabel(/Senha para acessar o KÔMA depois/)).toBeVisible();
  await expect(page.getByText(/Use de 8 a 72 caracteres/)).toBeVisible();

  await page.getByLabel(/Nome da loja no iFood/).fill('Pizzaria Don Romano');
  await page.getByLabel(/Responsável pela loja/).fill('João Romano');
  await page.getByLabel(/E-mail do responsável/).fill('joao@example.test');
  await page.getByLabel(/Telefone \/ WhatsApp/).fill('(85) 99999-0000');
  await page.getByLabel(/CNPJ da loja/).fill('11222333000181');
  await page.getByLabel(/Senha para acessar o KÔMA depois/).fill('qa'.repeat(12));
  await captureQa(page, testInfo.project.name, 'comecar-ifood-formulario');

  const submit = page.getByRole('button', { name: 'Solicitar conexão com o iFood' });
  await submit.click();
  await expect(page.getByRole('tab', { name: /Começando do zero/ })).toBeDisabled();
  await expect(page.locator('button[type=submit]')).toBeDisabled();
  finishPost();
  await expect(page.getByRole('tab', { name: /Começando do zero/ })).toBeEnabled();

  await expect(page.getByText('Solicitação recebida', { exact: false }).first()).toBeVisible();
  await expect(page.getByText(/Nossa equipe vai solicitar a autorização/)).toBeVisible();
  await expect(page.getByText(/Esta solicitação não ativa o recebimento de pedidos/)).toBeVisible();
  await captureQa(page, testInfo.project.name, 'comecar-ifood-status');

  expect(postedBody).toMatchObject({
    contact_name: 'João Romano',
    contact_email: 'joao@example.test',
    contact_phone: '85999990000',
    restaurant_name: 'Pizzaria Don Romano',
    cnpj: '11222333000181',
    password: 'qa'.repeat(12),
  });
  expect(postedBody).not.toHaveProperty('plan');
  expect(await page.evaluate(() => window.localStorage.getItem('koma_ifood_onboarding_resume_token')))
    .toBe(RESUME_TOKEN);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test('retomada automática com token e correção do ID da unidade', async ({ page }) => {
  let patchedBody: Record<string, unknown> | null = null;
  let resumeHeader: string | undefined;
  await page.addInitScript((token) => {
    window.localStorage.setItem('koma_ifood_onboarding_resume_token', token);
  }, RESUME_TOKEN);
  await page.route('**/api/ifood-onboarding/requests/current', route => {
    resumeHeader = route.request().headers()['x-resume-token'];
    if (route.request().method() === 'PATCH') {
      patchedBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        json: {
          id: 'req-e2e-42',
          status: 'awaiting_store_approval',
          restaurant_name: 'Pizzaria Don Romano',
          cnpj_masked: '11.***.***/0001-81',
          merchant_id: MERCHANT_ID,
          next_step: 'Aguardando aprovação.',
        },
      });
    }
    return route.fulfill({
      json: {
        id: 'req-e2e-42',
        status: 'received',
        restaurant_name: 'Pizzaria Don Romano',
        cnpj_masked: '11.***.***/0001-81',
        merchant_id: null,
        next_step: 'Aguardando aprovação.',
      },
    });
  });

  await page.goto('/comecar');
  await expect(page.getByRole('tab', { name: /Já vendo no iFood/ })).toHaveAttribute('aria-selected', 'true');
  await expect(page.getByText(/Nossa equipe vai solicitar a autorização/)).toBeVisible();
  expect(resumeHeader).toBe(RESUME_TOKEN);

  await page.getByLabel(/ID da unidade no iFood/).fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Salvar ID da unidade' }).click();
  await expect(page.getByText(/ID da unidade salvo/)).toBeVisible();
  await expect(page.getByText(/Aprove a autorização no Portal do Parceiro/)).toBeVisible();
  await expect(page.getByLabel(/ID da unidade no iFood/)).toHaveCount(0);
  expect(patchedBody).toEqual({ merchant_id: MERCHANT_ID });
});

for (const scenario of [
  {
    status: 'rejected',
    title: 'recusada',
    expected: /solicitação foi recusada/,
  },
  {
    status: 'expired',
    title: 'expirada',
    expected: /solicitação expirou/,
  },
  {
    status: 'conflict',
    title: 'conflito',
    expected: /divergência/,
  },
] as const) {
  test(`saída clara para solicitação ${scenario.title}`, async ({ page }) => {
    await page.addInitScript((token) => {
      window.localStorage.setItem('koma_ifood_onboarding_resume_token', token);
    }, RESUME_TOKEN);
    await page.route('**/api/ifood-onboarding/requests/current', route =>
      route.fulfill({
        json: {
          id: 'req-e2e-42',
          status: scenario.status,
          restaurant_name: 'Pizzaria Don Romano',
          cnpj_masked: '11.***.***/0001-81',
          merchant_id: MERCHANT_ID,
          next_step: '',
        },
      }),
    );

    await page.goto('/comecar');
    await expect(page.getByText(scenario.expected)).toBeVisible();
    const restart = page.getByRole('button', { name: 'Enviar nova solicitação' });
    if (scenario.status === 'conflict') {
      await expect(restart).toHaveCount(0);
      await expect(page.getByLabel(/ID da unidade no iFood/)).toHaveCount(0);
    } else await expect(restart).toBeVisible();
    await page.getByRole('tab', { name: /Começando do zero/ }).click();
    await expect(page.getByLabel(/Nome do restaurante/)).toBeVisible();
  });
}

test('loja existente solicita conexão na seção Conexão sem quebrar o manual', async ({ page }, testInfo) => {
  await mockCashierBackend(page);
  let postedBody: Record<string, unknown> | null = null;
  const settings = {
    provider: 'ifood',
    connection: {
      state: 'nao_conectado',
      activity_state: 'idle_no_orders',
      merchant_id: null,
      merchant_name: null,
      environment: 'test',
      authorization_status: 'not_connected',
      authorized_modules: { events: false, order: false, catalog: false },
      module_limitations: [],
      last_event_at: null,
      last_error: null,
      auto_accept: false,
      server_managed_credentials: true,
    },
    payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] },
    internal_methods: [],
  };
  await page.route('**/api/integracoes/canais/ifood/onboarding', route => {
    if (route.request().method() === 'POST') {
      postedBody = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 201,
        json: {
          id: 'req-e2e-43',
          status: 'received',
          source: 'existing',
          cnpj: '11222333000181',
          merchant_id: MERCHANT_ID,
          merchant_name: null,
          binding: null,
          next_step: 'Solicitação recebida.',
        },
      });
    }
    return route.fulfill({
      json: {
        id: null,
        status: 'not_started',
        source: 'existing',
        cnpj: '11222333000181',
        merchant_id: null,
        merchant_name: null,
        binding: null,
        next_step: 'Informe o CNPJ.',
      },
    });
  });
  await page.route('**/api/integracoes/canais/ifood', route => route.fulfill({ json: settings }));

  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  const payments = page.getByRole('tabpanel', { name: 'Integrações de pagamento' });
  for (const bank of ['PagBank', 'Mercado Pago']) {
    const region = payments.getByRole('region', { name: bank, exact: true });
    await expect(region.locator('img')).toHaveJSProperty('complete', true);
    expect(await region.locator('img').evaluate(img => img instanceof HTMLImageElement ? img.naturalWidth : 0)).toBeGreaterThan(0);
  }
  const tab = page.getByRole('tab', { name: /Canais/ });
  if (testInfo.project.use.hasTouch) await tab.tap();
  else await page.getByRole('tab', { name: 'Pagamentos' }).press('ArrowRight');
  await expect(page.getByRole('heading', { name: 'iFood', exact: true })).toBeVisible();
  const logo = page.getByRole('region', { name: 'Resumo operacional iFood' }).locator('img');
  await expect.poll(() => logo.evaluate(img => img instanceof HTMLImageElement ? img.naturalWidth : 0)).toBeGreaterThan(0);
  await expect(page.getByText('Não conectado', { exact: true })).toBeVisible();
  await expect(page.getByText(/Conector ativo/)).toHaveCount(0);

  await expect(page.getByRole('heading', { name: 'Solicitar conexão' })).toBeVisible();
  // CNPJ pré-preenchido pela API.
  await expect(page.getByLabel(/CNPJ da loja/)).toHaveValue('11.222.333/0001-81');
  await page.getByLabel(/ID da unidade no iFood \(opcional\)/).fill(MERCHANT_ID);
  await captureQa(page, testInfo.project.name, 'caixa-conexao-onboarding');
  await page.getByText('Configuração manual da unidade').click();
  await expect(page.getByRole('button', { name: 'Salvar dados da loja' })).toBeVisible();
  await page.getByText('Configuração manual da unidade').click();
  await page.getByRole('button', { name: 'Solicitar conexão iFood' }).click();

  await expect(page.getByText(/Solicitação de conexão registrada/)).toBeVisible();
  await expect(page.getByText(/Nossa equipe vai solicitar a autorização/)).toBeVisible();
  expect(postedBody).toMatchObject({ cnpj: '11222333000181', merchant_id: MERCHANT_ID });

  // Em análise o fluxo manual não pode sobrescrever a unidade.
  await expect(page.getByRole('button', { name: 'Salvar dados da loja' })).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: 'Configurações do iFood' });
  await nav.getByRole('button', { name: 'Recebimentos' }).click();
  await expect(page.getByRole('heading', { name: 'Recebimentos do iFood' })).toBeVisible();
  await nav.getByRole('button', { name: 'Sincronização' }).click();
  await expect(page.getByRole('heading', { name: 'Histórico e estado de sincronização' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test('falha de retomada não oferece cadastro duplicado e vínculo verificado permanece inativo', async ({ page }) => {
  await page.addInitScript(token => localStorage.setItem('koma_ifood_onboarding_resume_token', token), RESUME_TOKEN);
  let fail = true;
  await page.route('**/api/ifood-onboarding/requests/current', route => fail
    ? route.fulfill({ status: 503, json: { detail: 'Consulta indisponível' } })
    : route.fulfill({ json: {
      id: 'qa-inativo', status: 'verified_ready_for_test', merchant_id: MERCHANT_ID,
      restaurant_name: 'Restaurante QA',
    } }));
  await page.goto('/comecar');
  await expect(page.getByRole('alert')).toContainText('Consulta indisponível');
  await expect(page.getByLabel('Nome da loja no iFood')).toHaveCount(0);
  fail = false;
  await page.getByRole('button', { name: 'Tentar novamente' }).click();
  await expect(page.getByText(/recebimento de pedidos continua desligado/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Salvar ID|Solicitar conexão|Liberar/ })).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});

test('canal e solicitação carregam juntos em paralelo, com falha recuperável e sem ação antecipada', async ({ page }, info) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let pending = true;
  let failure = true;
  const requested = new Set<string>();
  let release!: () => void;
  const slow = new Promise<void>(resolve => { release = resolve; });
  const delayed = info.project.use.hasTouch ? 'onboarding' : 'ifood';
  for (const name of ['ifood', 'onboarding']) {
    const path = '**/api/integracoes/canais/ifood' + (name === 'onboarding' ? '/onboarding' : '');
    await page.route(path, async route => {
      requested.add(name);
      if (pending && delayed === name) await slow;
      if (failure && name === delayed) return route.fulfill({ status: 503, json: {} });
      return route.fulfill({ json: name === 'ifood'
        ? { provider: 'ifood', connection: { state: 'nao_conectado', environment: 'test', authorized_modules: {} },
            payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [] }
        : { status: 'not_started', cnpj: '11222333000181' } });
    });
  }
  await page.goto('/?view=caixa&go=config_integracoes');
  const tab = page.getByRole('tab', { name: /Canais/ });
  await tab.click();
  await expect.poll(() => requested.size).toBe(2);
  await expect(page.getByText('Consultando a unidade e a solicitação…')).toBeVisible();
  const action = page.getByRole('button', { name: 'Solicitar conexão iFood' });
  await expect(action).toHaveCount(0);
  pending = false;
  release();
  await expect(page.getByRole('alert')).toContainText('Não foi possível consultar a integração');
  await expect(action).toHaveCount(0);
  failure = false;
  const started = performance.now();
  await page.getByRole('region', { name: 'Resumo operacional iFood' })
    .getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(action).toBeEnabled();
  await expect(page.getByLabel('CNPJ da loja')).toHaveValue('11.222.333/0001-81');
  info.annotations.push({ type: 'Tempo até solicitar depois de tentar novamente', description: Math.round(performance.now() - started) + ' ms' });
  failure = true;
  await page.getByRole('button', { name: 'Atualizar situação do iFood' }).click();
  await expect(page.getByRole('alert')).toContainText('desatualizados');
  await expect(action).toBeDisabled();
  await expect(page.getByLabel('CNPJ da loja')).toHaveValue('11.222.333/0001-81');
});

test('ambiguidade bloqueia ações e intenção única exige a mesma unidade sem antecipar aprovação', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let ambiguous = true;
  let status = 'not_started';
  const writes: unknown[] = [];
  await page.route('**/api/integracoes/canais/ifood', route => route.fulfill({ json: {
    provider: 'ifood',
    connection: {
      state: ambiguous ? 'acao_necessaria' : 'aguardando_autorizacao',
      merchant_id: ambiguous ? null : MERCHANT_ID,
      authorization_status: ambiguous ? 'not_connected' : 'pending',
      environment: 'test', authorized_modules: {}, module_limitations: [],
    },
    payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  await page.route('**/api/integracoes/canais/ifood/onboarding', route => {
    if (route.request().method() === 'POST') {
      writes.push(route.request().postDataJSON());
      status = 'received';
    }
    const started = status !== 'not_started';
    return route.fulfill({ json: { id: started ? 'qa-unidade' : null, status,
      merchant_id: started ? MERCHANT_ID : null, cnpj: '11222333000181' } });
  });
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  const panel = page.getByRole('tabpanel');
  const refresh = panel.getByRole('button', { name: 'Atualizar situação do iFood' });
  await expect(panel.getByRole('alert')).toContainText('Há mais de uma unidade');
  await expect(panel.locator('form')).toHaveCount(0);
  expect(writes).toEqual([]);
  ambiguous = false;
  await refresh.click();
  await expect(panel.getByText(/Nenhuma solicitação foi enviada ao portal/)).toBeVisible();
  const merchant = panel.getByLabel('ID da unidade no iFood');
  await expect(merchant).toHaveValue(MERCHANT_ID);
  await expect(merchant).not.toBeEditable();
  await expect(panel.getByLabel('CNPJ da loja')).not.toBeEditable();
  await panel.getByRole('button', { name: 'Solicitar conexão iFood' }).click();
  await expect(panel.getByText('Solicitação recebida', { exact: true })).toBeVisible();
  await expect(panel.getByText(/Nossa equipe vai solicitar/)).toBeVisible();
  await expect(panel.getByText('Desconectar loja')).toHaveCount(0);
  expect(writes).toMatchObject([{ cnpj: '11222333000181', merchant_id: MERCHANT_ID }]);
  status = 'verifying';
  await refresh.click();
  await expect(panel.getByText('Aprovação registrada', { exact: true })).toBeVisible();
  await expect(panel.getByText(/Aguarde a verificação manual/)).toBeVisible();
  await expect(panel.locator('form')).toHaveCount(0);
});

test('correção só confirma o ID se a resposta for da solicitação em edição', async ({ page }) => {
  await page.addInitScript(token => localStorage.setItem('koma_ifood_onboarding_resume_token', token), RESUME_TOKEN);
  await page.route('**/api/ifood-onboarding/requests/current', route => route.fulfill({
    json: route.request().method() === 'PATCH'
      ? { id: 'inesperada', status: 'received', merchant_id: MERCHANT_ID }
      : { id: 'qa-unidade', status: 'received', merchant_id: null },
  }));
  await page.goto('/comecar');
  await page.getByLabel(/ID da unidade no iFood/).fill(MERCHANT_ID);
  await page.getByRole('button', { name: 'Salvar ID da unidade' }).click();
  await expect(page.getByRole('alert')).toContainText('Não foi possível confirmar o ID');
  await expect(page.getByText(/ID da unidade salvo/)).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Salvar ID da unidade' })).toHaveCount(0);
});

test('resposta perdida usa a mesma chave após recarregar sem persistir os campos', async ({ page }) => {
  const keys: string[] = [];
  await page.route('**/api/ifood-onboarding/requests', async route => {
    keys.push(route.request().headers()['x-idempotency-key']);
    if (keys.length === 1) return route.abort('failed');
    return route.fulfill({ json: { id: 'qa-reenvio', status: 'received', resume_token: RESUME_TOKEN } });
  });
  async function fillAndSend() {
    await page.getByLabel(/Nome da loja no iFood/).fill('Bistrô de QA');
    await page.getByLabel(/Responsável pela loja/).fill('Ana QA');
    await page.getByLabel(/E-mail do responsável/).fill('ana@example.test');
    await page.getByLabel(/Telefone \/ WhatsApp/).fill('(85) 99999-0000');
    await page.getByLabel(/CNPJ da loja/).fill('11222333000181');
    await page.getByLabel(/Senha para acessar o KÔMA depois/).fill('qa'.repeat(12));
    await page.getByRole('button', { name: 'Solicitar conexão com o iFood' }).click();
  }
  await page.goto('/comecar');
  await page.getByRole('tab', { name: /Já vendo no iFood/ }).click();
  await fillAndSend();
  await expect(page.getByText(/Para retomar o envio nesta aba/)).toBeVisible();
  expect(keys[0]).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  expect(await page.evaluate(() => {
    const stored = JSON.stringify([sessionStorage, localStorage]);
    return ['qa'.repeat(12), 'ana@example.test', 'Bistrô de QA'].some(value => stored.includes(value));
  })).toBe(false);
  await page.reload();
  await expect(page.getByLabel(/Nome da loja no iFood/)).toHaveValue('');
  await fillAndSend();
  await expect(page.getByText(/Nossa equipe vai solicitar a autorização/)).toBeVisible();
  expect(keys).toEqual([keys[0], keys[0]]);
  expect(await page.evaluate(() => sessionStorage.getItem('koma_ifood_pending_submission'))).toBeNull();
});

test('abre o Portal do Parceiro somente na etapa de aprovação, sem escrever dados', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  let status = 'awaiting_store_approval';
  const writes: string[] = [];
  await page.addInitScript(token => localStorage.setItem('koma_ifood_onboarding_resume_token', token), RESUME_TOKEN);
  await page.route('**/api/ifood-onboarding/requests/current', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method());
    return route.fulfill({ json: { id: 'qa-aprovacao', status, merchant_id: MERCHANT_ID, restaurant_name: 'Loja QA' } });
  });
  await page.route('**/api/integracoes/canais/ifood/onboarding', route => {
    if (route.request().method() !== 'GET') writes.push(route.request().method());
    return route.fulfill({ json: { id: 'qa-aprovacao', status, merchant_id: MERCHANT_ID, cnpj: '11222333000181' } });
  });
  await page.route('**/api/integracoes/canais/ifood', route => route.fulfill({ json: {
    provider: 'ifood', connection: { state: 'nao_conectado', environment: 'test', authorized_modules: {} },
    payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  await page.goto('/comecar');
  const portal = page.getByRole('link', { name: 'Abrir Portal do Parceiro' });
  await expect(portal).toHaveAttribute('href', 'https://portal.ifood.com.br/');
  await expect(portal).toHaveAttribute('target', '_blank');
  status = 'verifying';
  await page.getByRole('button', { name: 'Atualizar status' }).click();
  await expect(portal).toHaveCount(0);
  status = 'awaiting_store_approval';
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await expect(portal).toHaveAttribute('href', 'https://portal.ifood.com.br/');
  await expect(portal).toHaveAttribute('target', '_blank');
  status = 'verifying';
  await page.getByRole('button', { name: 'Atualizar situação do iFood' }).click();
  await expect(portal).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBeTruthy();
});
