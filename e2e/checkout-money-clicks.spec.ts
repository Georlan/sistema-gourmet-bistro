import { expect, test } from '@playwright/test';

// Simulação integral do checkout público, com backend e gateway isolados.
// Nenhuma cobrança/mandato real; Pix pós-trial é o caminho atualmente homologável.
const cases = [
  { plan: 'pocket', cycle: 'mensal', method: 'pix', amount: '99.90' },
  { plan: 'pocket', cycle: 'anual', method: 'pix', amount: '1078.92' },
  { plan: 'pro', cycle: 'mensal', method: 'pix', amount: '179.90' },
  { plan: 'pro', cycle: 'anual', method: 'pix', amount: '1942.92' },
  { plan: 'premium', cycle: 'mensal', method: 'pix', amount: '299.90' },
  { plan: 'premium', cycle: 'anual', method: 'pix', amount: '3238.92' },
] as const;

for (const scenario of cases) {
  test(`${scenario.plan} ${scenario.cycle}: simula inscrição, escolha de ${scenario.method} e convite pós-liberação`, async ({ page }) => {
    const protocol = 'KOMA-CTR-20261015-ABCDEF123456';
    const mobile = scenario.plan === 'pocket' && scenario.cycle === 'mensal';
    if (mobile) await page.setViewportSize({ width: 390, height: 844 });
    let acceptanceSeen = false;
    let billingSeen = false;

    await page.route('**/api/contracts/payment-methods-v2', route => route.fulfill({
      json: { provider: 'asaas', checkoutVersion: 'v5', credit_card: false, pix: true, boleto: false, pixAutomatic: false, account_money: false, publicKey: '', pixMode: 'manual_post_trial' },
    }));
    await page.route('**/api/signups', route => route.fulfill({
      status: 201,
      json: { id: 'signup-checkout-e2e', token: 'resume-checkout-e2e', message: 'Inscrição salva.' },
    }));
    await page.route('**/api/signups/current', route => route.fulfill({
      json: { id: 'signup-checkout-e2e', token: 'resume-checkout-e2e', message: 'Inscrição atualizada.' },
    }));
    await page.route('**/api/contracts/accept', async route => {
      const data = route.request().postDataJSON();
      expect(data.plan).toBe(scenario.plan);
      expect(data.billing_cycle).toBe(scenario.cycle);
      expect(data.legal_version).toBe('3.7');
      expect(data.email).toBe('ana@example.com');
      acceptanceSeen = true;
      await route.fulfill({ status: 201, json: { receipt: {
        protocol,
        commercial: {
          plan: scenario.plan,
          billingCycle: scenario.cycle,
          fixedMonthlyPrice: scenario.plan === 'pocket' ? '99.90' : scenario.plan === 'pro' ? '179.90' : '299.90',
          billingAmount: scenario.amount,
          marketplaceRate: '0.000000',
        },
        documents: { version: '3.7' },
      } } });
    });
    await page.route(`**/api/contracts/${protocol}/billing/status`, route => route.fulfill({
      json: { billingStatus: 'pending', isActivated: false },
    }));
    await page.route('https://api.mercadopago.com/**', route => {
      throw new Error('Checkout SaaS tentou acessar Mercado Pago');
    });
    await page.route('**/api/contracts/payment-options?**', route => route.fulfill({json: {
      provider: 'asaas', plan: scenario.plan, billingCycle: scenario.cycle,
      options: [
        {id: 'pix', method:'pix', label:'Pix', installments:1, installmentAmount:scenario.amount, totalAmount:scenario.amount, surchargeAmount:'0.00', available:true, description:'Pix pós-teste'},
        {id:'card', method:'credit_card', label:'Cartão de crédito', installments:1, installmentAmount:scenario.amount, totalAmount:scenario.amount, differenceVsPix:'0.00', available:false, description:'Em homologação'},
        {id:'boleto', method:'boleto', label:'Boleto', installments:1, installmentAmount:scenario.amount, totalAmount:scenario.amount, differenceVsPix:'0.00', available:false, description:'Em homologação'},
      ],
    }}));
    await page.route('**/api/contracts/*/billing/setup', route => {
      throw new Error('Nova assinatura tentou usar setup legado');
    });
    await page.route('**/api/contracts/'+protocol+'/billing/pix/select', async route => {
      expect(route.request().postData()).toBeNull();
      billingSeen = true;
      await route.fulfill({ status: 200, json: {
        status: 'awaiting_release',
        paymentMethodType: scenario.method,
        amountDueToday: 0,
        trialDays: 7,
        message: 'Inscrição simulada sem cobrança. Aguarde a liberação KÔMA.',
      } });
    });

    await page.goto(`/contratar/${scenario.plan}?cobranca=${scenario.cycle}`);
    await page.getByRole('button', { name: 'Continuar', exact: true }).click();
    await page.getByLabel('Nome do restaurante', { exact: true }).fill('Bistrô Simulado');
    await page.getByLabel('Tipo de operação').selectOption('generic');
    await page.getByLabel('Seu nome', { exact: true }).fill('Ana Silva');
    await page.getByLabel('E-mail de acesso do administrador').fill('ana@example.com');
    await page.getByLabel('WhatsApp', { exact: true }).fill('85999999999');
    await page.getByRole('button', { name: 'Salvar e continuar' }).click();

    await expect(page.getByRole('heading', { name: 'Ative seu restaurante.' })).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(80);
    await expect(page.getByRole('radio', { name: /Saldo Mercado Pago/ })).toHaveCount(0);

    await page.getByLabel('CPF / CNPJ').fill('52998224725');
    await expect(page.getByRole('radio', { name: /^Cartão de crédito/ })).toBeDisabled();
    await expect(page.getByRole('radio', { name: /^Boleto/ })).toBeDisabled();
    await expect(page.getByRole('radio', { name: /^Pix/ })).toContainText('o KÔMA absorve a tarifa do Pix da assinatura');
    await expect(page.getByLabel('Número do cartão')).toHaveCount(0);
    await page.getByRole('radio', { name: /^Pix/ }).click();
    await page.locator('#legal-acceptance').check();
    await page.getByRole('button', { name: 'Aceitar e registrar contratação' }).click();
    await expect(page.getByText('Inscrição simulada sem cobrança. Aguarde a liberação KÔMA.')).toBeVisible();
    await expect(page.getByText(/Assim que a equipe KÔMA liberar seu acesso/)).toBeVisible();
    await expect.poll(() => page.evaluate(() => window.scrollY)).toBeLessThan(80);
    expect(acceptanceSeen).toBe(true);
    expect(billingSeen).toBe(true);
    const actions = await page.evaluate(() => (window.__KOMA_ANALYTICS_EVENTS__ || [])
      .filter(event => event.event === 'operational_action').map(event => event.properties));
    expect(actions).toEqual([
      { action: 'signup_checkout', target: scenario.method, outcome: 'requested' },
      { action: 'signup_checkout', target: scenario.method, outcome: 'succeeded' },
    ]);
    expect(JSON.stringify(actions)).not.toMatch(/ana@|411111|529982|tok_simulated|resume-checkout/);
  });
}

test('novo frontend preserva checkout de cartão do backend publicado sem marcador V5', async ({ page }) => {
  const protocol = 'KOMA-CTR-20261015-CDEFABCDEF12';
  await page.route('**/api/contracts/payment-methods-v2', route => route.fulfill({
    json: { credit_card: true, pix: true, publicKey: 'TEST-fixture', pixMode: 'universal_qr' },
  }));
  await page.route('**/api/contracts/payment-options?**', () => {
    throw new Error('O frontend compatível não consulta o catálogo V5 no backend anterior');
  });
  await page.route('**/api/signups', route => route.fulfill({
    status: 201, json: { id: 'checkout-v4-fixture', token: 'checkout-v4-test', message: 'Inscrição salva.' },
  }));
  await page.route('**/api/signups/current', route => route.fulfill({
    json: { id: 'checkout-v4-fixture', token: 'checkout-v4-test', message: 'Inscrição atualizada.' },
  }));
  await page.route('**/api/contracts/accept', route => route.fulfill({
    status: 201, json: { receipt: { protocol, commercial: {
      plan: 'pocket', billingCycle: 'mensal', fixedMonthlyPrice: '99.90', billingAmount: '99.90', marketplaceRate: '0.000000',
    }, documents: { version: '3.7' } } },
  }));
  await page.route('**/api/contracts/*/billing/status', route => route.fulfill({
    json: { billingStatus: 'pending', isActivated: false },
  }));
  let tokenizeCalls = 0;
  await page.route('https://api.mercadopago.com/v1/card_tokens?*', route => {
    tokenizeCalls += 1;
    return route.fulfill({
      headers: { 'access-control-allow-origin': '*' },
      json: { id: 'synthetic-card-token' },
    });
  });
  let setupCalls = 0;
  await page.route(`**/api/contracts/${protocol}/billing/setup`, route => {
    setupCalls += 1;
    expect(route.request().postDataJSON()).toEqual({
      payment_method_type: 'credit_card', payer_email: 'ana@example.com', card_token_id: 'synthetic-card-token',
    });
    return route.fulfill({
      json: { status: 'awaiting_release', trialDays: 7, amountDueToday: 0, message: 'Autorização sintética, sem captura.' },
    });
  });
  await page.route('**/api/contracts/*/billing/pix/select', () => {
    throw new Error('Cartão legado não pode cair silenciosamente para Pix');
  });

  await page.goto('/contratar/pocket?cobranca=mensal');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByLabel('Nome do restaurante', { exact: true }).fill('Bistrô Sintético');
  await page.getByLabel('Tipo de operação').selectOption('generic');
  await page.getByLabel('Seu nome', { exact: true }).fill('Ana Silva');
  await page.getByLabel('E-mail de acesso do administrador').fill('ana@example.com');
  await page.getByLabel('WhatsApp', { exact: true }).fill('85999999999');
  await page.getByRole('button', { name: 'Salvar e continuar' }).click();
  await page.getByRole('radio', { name: /^Cartão de crédito/ }).click();
  await page.getByLabel('CPF / CNPJ').fill('52998224725');
  await page.getByLabel('Número do cartão').fill('4111111111111111');
  await page.getByLabel('Nome impresso no cartão').fill('Ana Silva');
  await page.getByLabel('Validade', { exact: true }).fill('12/30');
  await page.getByLabel('CVV', { exact: true }).fill('123');
  await page.locator('#legal-acceptance').check();
  await page.getByRole('button', { name: 'Aceitar e registrar contratação' }).click();
  await expect(page.getByText('Autorização sintética, sem captura.')).toBeVisible();
  expect(tokenizeCalls).toBe(1);
  expect(setupCalls).toBe(1);
});

test('frontend não permite aceitar cobrança quando o corte V5 não anuncia Pix disponível', async ({ page }) => {
  await page.route('**/api/contracts/payment-methods-v2', route => route.fulfill({
    json: { checkoutVersion: 'v5', credit_card: false, pix: false, publicKey: '', pixMode: 'unavailable' },
  }));
  await page.route('**/api/contracts/payment-options?**', route => route.fulfill({ status: 503, json: {} }));
  await page.route('**/api/signups', route => route.fulfill({
    status: 201, json: { id: 'checkout-v5-fixture', token: 'checkout-v5-test', message: 'Inscrição salva.' },
  }));
  await page.route('**/api/signups/current', route => route.fulfill({
    json: { id: 'checkout-v5-fixture', token: 'checkout-v5-test', message: 'Inscrição atualizada.' },
  }));
  await page.route('https://api.mercadopago.com/**', () => {
    throw new Error('Indisponibilidade V5 não autoriza acesso ao provedor antigo');
  });
  await page.goto('/contratar/pocket?cobranca=mensal');
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByLabel('Nome do restaurante', { exact: true }).fill('Bistrô Sintético');
  await page.getByLabel('Tipo de operação').selectOption('generic');
  await page.getByLabel('Seu nome', { exact: true }).fill('Ana Silva');
  await page.getByLabel('E-mail de acesso do administrador').fill('ana@example.com');
  await page.getByLabel('WhatsApp', { exact: true }).fill('85999999999');
  await page.getByRole('button', { name: 'Salvar e continuar' }).click();
  await page.getByLabel('CPF / CNPJ').fill('52998224725');
  await expect(page.locator('#legal-acceptance')).toBeDisabled();
  await expect(page.getByLabel('Número do cartão')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Aceitar e registrar contratação' })).toBeDisabled();
});
