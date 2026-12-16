import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const channel of ['nesta sessão', 'em outra sessão']) {
  test(`aceite ${channel} libera somente a ação de pagar, sem recarga nem liberação das vendas`, async ({ page }) => {
    if (channel === 'em outra sessão') await page.clock.install();
    await page.route('https://fonts.googleapis.com/**', route =>
      route.fulfill({ contentType: 'text/css', body: '' }));
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));

    let accepted = false;
    let chargePosts = 0;
    let navigations = 0;
    page.on('framenavigated', frame => {
      if (frame === page.mainFrame()) navigations++;
    });
    await page.route('**/payments/direct-pix/billing-status', route => route.fulfill({ json: {
      status: 'restricted', open_total: '79.90', new_sales_allowed: false,
      can_manage_billing: true, contract_acceptance_pending: !accepted,
    } }));
    await page.route('**/api/subscription/access-policy', route => route.fulfill({ json: {
      delinquency: { restricted: true, restricted_scopes: ['new_orders'] },
    } }));
    await page.route('**/api/subscription', route => route.fulfill({ json: {
      subscription: {
        status: 'past_due', provider: accepted ? 'asaas' : 'manual_pix',
        billingCycle: 'monthly', expectedAmount: '79.90', planLabel: 'KÔMA Founders',
        paymentState: 'overdue', hasPayerTaxId: accepted,
      },
      contractAccepted: channel === 'em outra sessão' ? accepted : undefined,
      pendingContractOffer: accepted ? null : {
        required: true, canAccept: true, plan: 'founders', planLabel: 'KÔMA Founders',
        billingCycle: 'mensal', expectedAmount: '79.90', trialEnded: true,
        prefill: { restaurantName: 'Restaurante QA', contractingPartyName: 'Responsável QA',
          email: 'qa@exemplo.test', phone: '85999998888' },
      },
    } }));
    await page.route('**/api/contracts/self-accept', route => {
      accepted = true;
      return route.fulfill({ status: 201, json: {
        protocol: 'QA-ACEITE', paymentRequired: true, message: 'Contrato vinculado.',
      } });
    });
    await page.route('**/api/subscription/asaas/charge', route => {
      chargePosts++;
      return route.fulfill({ json: {
        invoiceId: 'qa-asaas', provider: 'asaas', status: 'pending',
        qrCode: 'pix-sintetico', amount: '79.90',
      } });
    });

    await page.goto('/?view=caixa');
    await page.getByTestId('koma-billing-trigger').click();
    await page.getByTestId('koma-billing-details')
      .getByRole('button', { name: 'Revisar e aceitar contrato' }).click();
    const panel = page.getByTestId('subscription-control-panel');
    const offer = panel.getByTestId('pending-contract-offer-card');
    await expect(offer).toBeVisible();
    const pay = panel.getByTestId('subscription-pay-or-view-btn');
    await expect(pay).toHaveCount(0);
    if (channel === 'nesta sessão') {
      await offer.getByLabel('CPF ou CNPJ', { exact: true }).fill('52998224725');
      await offer.getByRole('checkbox').last().check();
      await offer.getByRole('button', { name: 'Confirmar aceite contratual' }).click();
    } else {
      accepted = true;
      await page.clock.fastForward(8100);
    }

    await expect(panel.getByText('Termos aceitos', { exact: true })).toBeVisible();
    await expect(offer).toHaveCount(0);
    await expect(pay).toBeEnabled();
    expect(navigations).toBe(1);
    expect(chargePosts).toBe(0);
    await pay.click();
    await expect(panel.getByLabel('Pix Copia e Cola')).toHaveValue('pix-sintetico');
    await expect(panel).toContainText('novas vendas, campanhas de cupons');
    await expect(panel).not.toContainText('Pagamento confirmado');
    await expect(panel.getByText('Termos aceitos', { exact: true })).toBeVisible();
    expect(chargePosts).toBe(1);
  });
}

test('falha ambígua mostra Verificando cobrança, reconcilia sem novo POST e libera após confirmação sem F5', async ({ page }) => {
  await page.clock.install();
  await page.route('https://fonts.googleapis.com/**', route =>
    route.fulfill({ contentType: 'text/css', body: '' }));
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));

  let phase: 'initial' | 'verifying' | 'recovered' | 'approved' = 'initial';
  let chargePosts = 0;

  await page.route('**/payments/direct-pix/billing-status', route => route.fulfill({ json: {
    status: phase === 'approved' ? 'regular' : 'restricted',
    open_total: phase === 'approved' ? '0.00' : '79.90',
    new_sales_allowed: phase === 'approved',
    can_manage_billing: true,
    contract_acceptance_pending: false,
  } }));
  await page.route('**/api/subscription/access-policy', route => route.fulfill({ json: {
    delinquency: {
      restricted: phase !== 'approved',
      restricted_scopes: phase === 'approved' ? [] : ['new_orders'],
    },
  } }));
  await page.route('**/api/subscription', route => route.fulfill({ json: {
    subscription: {
      status: phase === 'approved' ? 'active' : 'past_due',
      provider: 'asaas',
      billingCycle: 'monthly',
      expectedAmount: '79.90',
      planLabel: 'KÔMA Founders',
      paymentState: phase === 'approved' ? 'paid' : 'overdue',
      hasPayerTaxId: true,
      currentInvoice: {
        id: 'inv-amb-1',
        period: '2026-12',
        status: phase === 'approved' ? 'paid' : 'open',
        provider: 'asaas',
        providerStatus: phase === 'verifying' ? 'UNCERTAIN' : phase === 'recovered' ? 'PENDING' : phase === 'approved' ? 'CONFIRMED' : null,
        operatorStatus: phase === 'verifying' ? 'verificando' : phase === 'approved' ? 'pago' : 'pendente',
        amount: '79.90',
      },
    },
    contractAccepted: true,
    pendingContractOffer: null,
  } }));
  await page.route('**/api/subscription/asaas/charge', route => {
    chargePosts++;
    phase = 'verifying';
    return route.fulfill({ json: {
      invoiceId: 'inv-amb-1',
      status: 'verifying',
      provider: 'asaas',
      providerStatus: 'UNCERTAIN',
      amount: '79.90',
      reconciling: true,
      message: 'Verificando cobrança no provedor.',
    } });
  });
  await page.route('**/api/subscription/asaas/status**', route => {
    if (phase === 'verifying') {
      phase = 'recovered';
      return route.fulfill({ json: {
        invoiceId: 'inv-amb-1',
        status: 'pending',
        provider: 'asaas',
        providerStatus: 'PENDING',
        paymentId: 'pay_amb_e2e_1',
        qrCode: 'pix-recuperado-e2e',
        amount: '79.90',
        reconciled: true,
      } });
    }
    phase = 'approved';
    return route.fulfill({ json: {
      invoiceId: 'inv-amb-1',
      status: 'approved',
      provider: 'asaas',
      providerStatus: 'CONFIRMED',
      paymentId: 'pay_amb_e2e_1',
      reconciled: true,
      paidUntil: '2027-01-16T03:00:00Z',
    } });
  });

  await page.goto('/?view=caixa');
  await page.getByTestId('koma-billing-trigger').click();
  await page.getByTestId('koma-billing-details').getByRole('button').last().click();

  const panel = page.getByTestId('subscription-control-panel');
  const payBtn = panel.getByTestId('subscription-pay-or-view-btn');
  await expect(payBtn).toBeEnabled();
  await payBtn.click();

  await expect(panel.getByTestId('subscription-verifying-charge')).toContainText('Verificando cobrança');
  await expect(payBtn).toBeDisabled();
  await expect(payBtn).toContainText('Verificando cobrança');
  expect(chargePosts).toBe(1);

  // First poll recovers the existing charge without a second POST
  await page.clock.fastForward(8100);
  await expect(panel.getByLabel('Pix Copia e Cola')).toHaveValue('pix-recuperado-e2e');
  expect(chargePosts).toBe(1);

  // Second poll confirms payment and unlocks access without F5
  await page.clock.fastForward(8100);
  await expect(panel).toContainText('Pagamento confirmado');
  await expect(panel).not.toContainText('Recursos restringidos por atraso');
  expect(chargePosts).toBe(1);
});
