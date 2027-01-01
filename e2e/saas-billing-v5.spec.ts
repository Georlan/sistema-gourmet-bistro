import { expect, test, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function openFinanceiroTab(page: import('@playwright/test').Page) {
  const isMobile = (page.viewportSize()?.width ?? 1366) < 768;
  if (isMobile) {
    const menuBtn = page.getByRole('button', { name: /Abrir menu lateral/i });
    await expect(menuBtn).toBeVisible();
    await menuBtn.click();
  }
  await page.getByRole('button', { name: /^Financeiro$/i }).first().click();
}

function evidencePath(testInfo: TestInfo, name: string) {
  const customDir = process.env.BILLING_V5_EVIDENCE_DIR;
  if (customDir) {
    fs.mkdirSync(customDir, { recursive: true });
    return path.join(customDir, `${name}-${testInfo.project.name}.png`);
  }
  return testInfo.outputPath(`${name}-${testInfo.project.name}.png`);
}

test('admin visualiza aviso de último dia grátis Founder, abre Meu Plano e gera cobrança Asaas sem auto-POST', async ({ page }, testInfo) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);

  let autoChargeCalled = 0;
  let paymentConfirmed = false;

  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({
      json: paymentConfirmed
        ? {
            status: 'current',
            open_total: '0.00',
            due_at: '2026-12-31T02:59:59+00:00',
            new_sales_allowed: true,
            invoice_id: 'inv-founder-1',
            can_manage_billing: true,
            plan_label: 'KÔMA Founders',
            expected_amount: '79.90',
            is_founder: true,
            payment_provider: 'asaas',
            payment_state: 'confirmed',
            recently_confirmed: true,
          }
        : {
            status: 'due_soon',
            open_total: '79.90',
            due_at: '2026-12-01T02:59:59+00:00',
            grace_until: '2026-12-06T02:59:59+00:00',
            due_today: false,
            last_trial_day: true,
            new_sales_allowed: true,
            invoice_id: null,
            can_manage_billing: true,
            plan_label: 'KÔMA Founders',
            expected_amount: '79.90',
            is_founder: true,
            payment_provider: 'asaas',
            payment_state: 'none',
          },
    }),
  );

  await page.route('**/api/subscription', route =>
    route.fulfill({
      json: {
        subscription: {
          status: paymentConfirmed ? 'active' : 'trialing',
          provider: 'asaas',
          billingCycle: 'monthly',
          paymentMethodType: 'pix',
          paidUntil: paymentConfirmed ? '2026-12-31T02:59:59+00:00' : '2026-12-01T02:59:59+00:00',
          trialEndsAt: '2026-12-01T02:59:59+00:00',
          trialStartsAfterSetup: false,
          canCancel: true,
          planLabel: 'KÔMA Founders',
          expectedAmount: '79.90',
          isFounder: true,
        },
      },
    }),
  );

  await page.route('**/api/subscription/access-policy', route =>
    route.fulfill({
      json: {
        delinquency: {
          restricted: false,
          restricted_scopes: [],
          preserved_scopes: ['existing_orders', 'cash_shift_close'],
        },
      },
    }),
  );

  await page.route('**/api/subscription/asaas/charge', route => {
    autoChargeCalled += 1;
    return route.fulfill({
      json: {
        invoiceId: 'inv-founder-1',
        status: 'pending',
        provider: 'asaas',
        providerStatus: 'PENDING',
        paymentId: 'pay_sandbox_founder_1',
        hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_sandbox_founder_1',
        amount: '79.90',
        dueAt: '2026-12-01T02:59:59+00:00',
        qrCode: '00020101021226830014br.gov.bcb.pix2561sandbox.asaas.com/pay_sandbox_founder_1',
        qrCodeBase64: '',
        expiresAt: '2026-12-02 23:59:59',
        planLabel: 'KÔMA Founders',
        isFounder: true,
      },
    });
  });

  await page.route('**/api/subscription/asaas/status**', route => {
    paymentConfirmed = true;
    return route.fulfill({
      json: {
        status: 'approved',
        invoiceId: 'inv-founder-1',
        providerStatus: 'RECEIVED',
        paidUntil: '2026-12-31T02:59:59+00:00',
        hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_sandbox_founder_1',
      },
    });
  });

  await page.goto('/?view=caixa');
  const notice = page.getByTestId('koma-billing-notice');
  await expect(notice).toBeVisible();
  await page.getByTestId('koma-billing-trigger').click();
  const details = page.getByTestId('koma-billing-details');
  await expect(details).toContainText('Hoje é o último dia do seu período grátis');
  await expect(details).toContainText(/KÔMA Founders — R\$\s*79,90/);
  await page.screenshot({ path: evidencePath(testInfo, 'notice-last-free-day') });

  // Nunca cria cobrança automaticamente antes do clique explícito
  expect(autoChargeCalled).toBe(0);

  await details.getByRole('button', { name: 'Ir para Meu Plano' }).click();
  const panel = page.getByTestId('subscription-control-panel');
  await expect(panel).toBeVisible();
  expect(autoChargeCalled).toBe(0);

  await panel.getByRole('button', { name: 'Ver ou pagar cobrança' }).click();
  expect(autoChargeCalled).toBe(1);
  await expect(panel.getByRole('link', { name: /Abrir fatura hospedada/ })).toHaveAttribute(
    'href',
    'https://sandbox.asaas.com/i/pay_sandbox_founder_1',
  );
  await expect(panel.getByLabel('Pix Copia e Cola')).toContainText('sandbox.asaas.com');
  await page.screenshot({ path: evidencePath(testInfo, 'meu-plano-asaas-charge') });

  await panel.getByRole('button', { name: 'Verificar confirmação' }).click();
  await expect(panel).toContainText('Pagamento confirmado');
});

test('funcionário não-admin não vê valores financeiros nem botão de cobrança no aviso', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);

  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({
      json: {
        status: 'restricted',
        open_total: null,
        due_at: null,
        new_sales_allowed: false,
        invoice_id: null,
        can_manage_billing: false,
      },
    }),
  );

  await page.goto('/?view=caixa');
  const operational = page.getByTestId('koma-sales-restriction');
  const notice = page.getByTestId('koma-billing-notice');
  if (page.viewportSize()!.width >= 1024) {
    // The operational restriction banner is the desktop source of truth;
    // the duplicate chip is intentionally hidden on the orders workspace.
    await expect(operational).toBeVisible({timeout:15000});
    await expect(operational).toContainText('Novas vendas bloqueadas por falta de pagamento');
    await expect(operational).toContainText('Pedidos em andamento, recebimentos e fechamento de caixa continuam disponíveis');
    await expect(operational).toContainText('Procure o administrador do restaurante');
    await expect(operational).not.toContainText('79,90');
    await expect(operational.getByRole('button', { name: /Conta & assinatura|Meu Plano/ })).toHaveCount(0);
    await expect(notice).toHaveCount(0);
    await expect(page.getByTestId('koma-billing-trigger')).toHaveCount(0);
  } else {
    // Mobile keeps the compact expandable notice and hides redundant banner.
    await expect(notice).toBeVisible({timeout:15000});
    await expect(notice).toContainText('Novas vendas bloqueadas · Avise o admin');
    await expect(operational).toBeHidden();
    await page.getByTestId('koma-billing-trigger').click();
    const details = page.getByTestId('koma-billing-details');
    await expect(details).toContainText('Novas vendas temporariamente restringidas');
    await expect(details).not.toContainText('79,90');
    await expect(details.getByRole('button', { name: /Meu Plano|Conta & assinatura/ })).toHaveCount(0);
  }
});

test('Super Admin exibe painel Asaas com assinaturas, bruto/taxa/líquido e webhooks', async ({ page }, testInfo) => {
  await page.addInitScript(() => sessionStorage.setItem('koma_super_admin_token', 'qa-token'));
  await page.route('**/health/live', route => route.fulfill({ json: { status: 'ok' } }));
  await page.route('**/api/super-admin/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/super-admin/billing/overview') {
      return route.fulfill({
        json: {
          activeProvider: 'asaas',
          asaas: {
            enabled: true,
            asaasEnv: 'sandbox',
            apiKeyConfigured: true,
            webhookTokenConfigured: true,
            webhookPath: '/api/integrations/saas-billing/asaas/webhook',
          },
          counts: { total: 1, asaas: 1, mercado_pago: 0, overdue: 0, restricted: 0, founders: 1, integrationAlerts: 0 },
          tenants: [
            {
              restaurantId: '98701',
              restaurantName: 'Restaurante Founder Sintético',
              plan: 'pocket',
              planLabel: 'KÔMA Founders',
              isFounder: true,
              expectedAmount: '79.90',
              provider: 'asaas',
              subscriptionStatus: 'active',
              noticeStatus: 'current',
              newSalesAllowed: true,
              dueAt: '2026-12-01T02:59:59+00:00',
              latestInvoice: {
                id: 'inv-1',
                period: '2026-11',
                status: 'paid',
                provider: 'asaas',
                providerStatus: 'RECEIVED',
                grossAmount: '79.90',
                providerFeeAmount: '0.99',
                netAmount: '78.91',
              },
            },
          ],
        },
      });
    }
    if (pathname === '/api/super-admin/billing/pricing-simulation') {
      const query = new URL(route.request().url()).searchParams;
      expect(route.request().method()).toBe('GET');
      expect(query.get('plan')).toBe('founders');
      expect(query.get('cycle')).toBe('monthly');
      return route.fulfill({ json: {
        total: '79.90', installments: ['79.90'], gatewayFeeEstimate: '1.59',
        netAfterGatewayEstimate: '78.31', feeAbsorbedEstimate: '1.59', differenceVsPix: '0.00',
        settlementDays: null, feeEffectiveUntil: null, feeSource: 'Painel Asaas',
      } });
    }
    if (pathname === '/api/super-admin/billing/webhooks') {
      return route.fulfill({
        json: {
          events: [
            {
              id: 'ev-1',
              provider: 'asaas',
              providerEventId: 'evt_sandbox_1',
              eventType: 'PAYMENT_RECEIVED',
              providerPaymentId: 'pay_sandbox_1',
              restauranteId: 98701,
              processingStatus: 'processed',
              processingReason: 'settled:PAYMENT_RECEIVED',
            },
          ],
        },
      });
    }
    if (pathname === '/api/super-admin/finance') {
      return route.fulfill({
        json: {
          period: '2026-11',
          received: '79.90',
          net_received: '79.90',
          gateway_fees_total: '0.99',
          net_received_after_gateway: '78.91',
          outstanding: '0.00',
          costs: { chatgpt: '0', database: '0', railway: '0', tools: '0', taxes: '0', other: '0' },
          known_costs: '0.00',
          unknown_costs: [],
          recorded_result: '79.90',
          coverage: 'Recebimentos KÔMA consolidados.',
          tenants: [{ tenant_id: '98701', received: '79.90', outstanding: '0.00' }],
        },
      });
    }
    if (pathname === '/api/super-admin/founders') {
      return route.fulfill({ json: { cohortCode: 'founders_5', maxBeneficiaries: 5, activeCount: 1, totalHistoricalBeneficiaries: 1, remainingSlots: 4, monthlyPrice: '79.90', grants: [] } });
    }
    return route.fulfill({ json: pathname.endsWith('/restaurantes') ? [] : { items: [], pendingCount: 0 } });
  });

  await page.goto('/super-admin');
  await openFinanceiroTab(page);
  const billingPanel = page.getByTestId('super-admin-billing-v5');
  await expect(billingPanel).toBeVisible();
  await expect(billingPanel).toContainText('Restaurante Founder Sintético');
  await expect(billingPanel).toContainText('KÔMA Founders');
  await expect(billingPanel).toContainText(/Líq\.\s*R\$\s*78,91/);
  await billingPanel.getByText('Simular preços e tarifas', { exact: true }).click();
  await billingPanel.getByLabel('Plano', { exact: true }).selectOption('founders');
  await expect(billingPanel.getByLabel('Ciclo', { exact: true })).toBeDisabled();
  await billingPanel.getByRole('button', { name: 'Simular', exact: true }).click();
  await expect(billingPanel.getByRole('status').filter({ hasText: 'Cliente paga' })).toContainText(/R\$\s*79,90/);
  await expect(billingPanel.getByRole('status').filter({ hasText: 'Cliente paga' })).toContainText(/Tarifa estimada R\$\s*1,59/);
  await page.screenshot({ path: evidencePath(testInfo, 'super-admin-billing') });
});

test('Super Admin abre gerenciador completo de assinatura, pré-visualiza, aplica, emite e cancela fatura não paga', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('koma_super_admin_token', 'qa-token'));
  await page.route('**/health/live', route => route.fulfill({ json: { status: 'ok' } }));

  let applied = false;
  let emitted = false;
  let canceled = false;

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
      status: applied ? 'active' : 'trialing',
      provider: 'asaas',
      billingCycle: 'monthly',
      paymentMethodType: 'pix',
      onboardingCompletedAt: { utc: '2026-11-24T03:00:00+00:00', fortalezaDate: '2026-11-24' },
      trialStartedAt: { utc: '2026-11-24T03:00:00+00:00', fortalezaDate: '2026-11-24' },
      trialEndsAt: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
      lastFreeDay: '2026-11-30',
      firstChargeEligibleAt: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
      nextEmissionAt: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
      nextDueAt: { utc: applied ? '2026-12-10T03:00:00+00:00' : '2026-12-01T03:00:00+00:00', fortalezaDate: applied ? '2026-12-10' : '2026-12-01' },
      currentPeriodStart: { utc: '2026-11-24T03:00:00+00:00', fortalezaDate: '2026-11-24' },
      currentPeriodEnd: { utc: applied ? '2026-12-10T03:00:00+00:00' : '2026-12-01T03:00:00+00:00', fortalezaDate: applied ? '2026-12-10' : '2026-12-01' },
      billingDueDay: 10,
      paymentTermDays: 0,
      graceDays: applied ? 7 : 5,
      graceUntil: { utc: null, fortalezaDate: null },
      refundedPeriodStart: { utc: null, fortalezaDate: null },
      refundedPeriodEnd: { utc: null, fortalezaDate: null },
      lastPaidAt: { utc: null, fortalezaDate: null },
    },
    workerReadiness: { eligible: true, reason: 'eligible', meta: {} },
    invoices: emitted
      ? [
          {
            id: 'inv-e2e-1',
            period: '2026-12',
            status: canceled ? 'canceled' : 'open',
            provider: 'asaas',
            providerStatus: canceled ? 'DELETED' : 'PENDING',
            providerPaymentId: 'pay_e2e_1',
            hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_e2e_1',
            paymentMethodType: 'pix',
            fees: '0.00',
            subscriptionAmount: '79.90',
            totalAmount: '79.90',
            dueAt: { utc: '2026-12-10T03:00:00+00:00', fortalezaDate: '2026-12-10' },
            paidAt: { utc: null, fortalezaDate: null },
          },
        ]
      : [],
    auditLogs: [],
  });

  await page.route('**/api/super-admin/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/super-admin/billing/overview') {
      return route.fulfill({
        json: {
          activeProvider: 'asaas',
          asaas: { enabled: true, asaasEnv: 'sandbox', apiKeyConfigured: true, webhookTokenConfigured: true, webhookPath: '/api/integrations/saas-billing/asaas/webhook' },
          counts: { total: 1, asaas: 1, mercado_pago: 0, overdue: 0, restricted: 0, founders: 1, integrationAlerts: 0 },
          tenants: [
            {
              restaurantId: '98701',
              restaurantName: 'Restaurante Founder Sintético',
              plan: 'pocket',
              planLabel: 'KÔMA Founders',
              isFounder: true,
              expectedAmount: '79.90',
              provider: 'asaas',
              subscriptionStatus: 'trialing',
              noticeStatus: 'due_soon',
              newSalesAllowed: true,
              dueAt: '2026-12-01T03:00:00+00:00',
              latestInvoice: null,
            },
          ],
        },
      });
    }
    if (pathname === '/api/super-admin/billing/restaurants/98701/subscription' && route.request().method() === 'GET') {
      return route.fulfill({ json: buildDetail() });
    }
    if (pathname === '/api/super-admin/billing/restaurants/98701/subscription/preview') {
      return route.fulfill({
        json: {
          mode: 'preview',
          applied: false,
          canApply: true,
          divergences: [],
          warnings: ['Carência atualizada para 7 dia(s).'],
          after: {
            expectedAmount: '79.90',
            dueDateChanged: true,
            invoiceSyncActions: [],
            subscription: {
              status: 'active',
              provider: 'asaas',
              billingCycle: 'monthly',
              paymentMethodType: 'pix',
              lastFreeDay: '2026-11-30',
              firstChargeEligibleAt: { utc: '2026-12-01T03:00:00+00:00', fortalezaDate: '2026-12-01' },
              nextEmissionAt: { utc: '2026-12-10T03:00:00+00:00', fortalezaDate: '2026-12-10' },
              nextDueAt: { utc: '2026-12-10T03:00:00+00:00', fortalezaDate: '2026-12-10' },
              graceDays: 7,
            },
          },
        },
      });
    }
    if (pathname === '/api/super-admin/billing/restaurants/98701/subscription' && route.request().method() === 'PUT') {
      applied = true;
      return route.fulfill({ json: { mode: 'applied', applied: true, divergences: [], warnings: [], detail: buildDetail() } });
    }
    if (pathname === '/api/super-admin/billing/restaurants/98701/subscription/emit-invoice') {
      emitted = true;
      return route.fulfill({ json: { invoiceId: 'inv-e2e-1', status: 'pending', paymentId: 'pay_e2e_1' } });
    }
    if (pathname === '/api/super-admin/billing/restaurants/98701/invoices/inv-e2e-1/cancel') {
      canceled = true;
      return route.fulfill({ json: { canceled: true, providerDeleted: true, invoiceId: 'inv-e2e-1' } });
    }
    if (pathname === '/api/super-admin/billing/webhooks') {
      return route.fulfill({ json: { events: [] } });
    }
    if (pathname === '/api/super-admin/finance') {
      return route.fulfill({
        json: {
          period: '2026-12', received: '0.00', net_received: '0.00', gateway_fees_total: '0.00',
          net_received_after_gateway: '0.00', outstanding: '0.00',
          costs: { chatgpt: '0', database: '0', railway: '0', tools: '0', taxes: '0', other: '0' },
          known_costs: '0.00', unknown_costs: [], recorded_result: '0.00', coverage: 'OK', tenants: [],
        },
      });
    }
    if (pathname === '/api/super-admin/founders') {
      return route.fulfill({ json: { cohortCode: 'founders_5', maxBeneficiaries: 5, activeCount: 1, totalHistoricalBeneficiaries: 1, remainingSlots: 4, monthlyPrice: '79.90', grants: [] } });
    }
    return route.fulfill({ json: pathname.endsWith('/restaurantes') ? [] : { items: [], pendingCount: 0 } });
  });

  await page.goto('/super-admin');
  await openFinanceiroTab(page);
  const panel = page.getByTestId('super-admin-billing-v5');
  await expect(panel).toBeVisible();

  await panel.getByRole('button', { name: 'Gerenciar assinatura' }).last().click();
  const modal = page.getByTestId('super-admin-subscription-manager-modal');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('30/11/2026');

  await modal.getByLabel('Carência após vencimento (dias)').fill('7');
  await modal.getByLabel(/Motivo auditável/).fill('Ajuste comercial homologado');
  await modal.getByRole('button', { name: 'Pré-visualizar impacto' }).click();
  await expect(modal.getByTestId('subscription-preview-box')).toContainText('10/12/2026');

  await modal.getByRole('button', { name: 'Aplicar alterações' }).click();
  await expect(modal).toContainText('Assinatura atualizada e registrada na auditoria.');

  await modal.getByLabel(/Motivo auditável/).fill('Emitir cobrança de teste');
  await modal.getByRole('button', { name: 'Emitir cobrança elegível' }).click();
  await expect(modal).toContainText('pay_e2e_1');

  await modal.getByLabel(/Motivo auditável/).fill('Cancelar cobrança aberta');
  await modal.getByRole('button', { name: 'Cancelar não paga' }).click();
  await modal.getByRole('button', { name: 'Confirmar ação' }).click();
  await expect(modal).toContainText('cancelada e removida no Asaas');
});

test('jornada pública /planos e /contratar/pro exibe opções calculadas pelo servidor sem campos MP', async ({ page }) => {
  await page.route('**/api/contracts/payment-methods-v2', route =>
    route.fulfill({
      json: {
        provider: 'asaas',
        checkoutVersion: 'v5',
        credit_card: false,
        pix: true,
        boleto: false,
        pixAutomatic: false,
        account_money: false,
        publicKey: '',
        trialDays: 7,
        upfrontPaymentAllowed: false,
        pixMode: 'universal_qr',
      },
    }),
  );
  await page.route('**/api/contracts/payment-options*', route =>
    route.fulfill({
      json: {
        catalogVersion: '2026-11-asaas-v1',
        provider: 'asaas',
        plan: 'pro',
        billingCycle: 'mensal',
        trialDays: 7,
        chargeToday: '0.00',
        baseMonthlyPrice: '179.90',
        annualDiscountRate: '0.10',
        annualDiscountAmount: '215.88',
        annualTotal: '1942.92',
        renewalTerms: 'Renovação mensal; cancelável a qualquer momento antes do próximo ciclo.',
        options: [
          {
            id: 'pix-monthly-1x',
            method: 'pix',
            label: 'Pix mensal',
            description: 'Um novo QR Code/Copia e Cola a cada vencimento mensal',
            cycle: 'monthly',
            installments: 1,
            installmentAmount: '179.90',
            totalAmount: '179.90',
            surchargeAmount: '0.00',
            differenceVsPix: '0.00',
            settlementDays: 0,
            available: true,
            availabilityStatus: 'available',
            availabilityReason: null,
          },
          {
            id: 'credit_card-monthly-unavailable',
            method: 'credit_card',
            label: 'Cartão de crédito',
            available: false,
            availabilityStatus: 'pending_homologation',
            availabilityReason: 'Em homologação sem captura antecipada no Asaas.',
          },
        ],
      },
    }),
  );
  await page.route('**/api/signups/current', route => route.fulfill({ status: 404, json: { detail: 'not_found' } }));

  // /planos no domínio público abre a vitrine de planos em vez do login operacional
  await page.goto('/planos');
  await expect(page.locator('#planos')).toBeVisible();
  await expect(page.locator('#planos')).toContainText('Esses valores são da assinatura KÔMA.');
  await expect(page.locator('#planos')).toContainText('As tarifas do provedor dos pedidos do restaurante são separadas.');

  await page.goto('/contratar/pro?cobranca=mensal');
  await expect(page.getByText('Escolha o KÔMA certo para sua operação.')).toBeVisible();
  await expect(page.locator('body')).not.toContainText('SuperAdmin KÔMA');

  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByLabel(/Nome do restaurante/).fill('Restaurante Asaas V5');
  await page.getByLabel(/Tipo de operação/).selectOption('generic');
  await page.getByLabel(/E-mail de acesso do administrador/).fill('admin@asaasv5.test');
  await page.getByLabel(/Seu nome/).fill('Responsavel Teste');
  await page.getByLabel(/WhatsApp/).fill('85999998888');

  await page.route('**/api/signups', route =>
    route.fulfill({
      status: 201,
      json: {
        id: '11111111-1111-4111-8111-111111111111',
        token: 'fixture',
        message: 'Inscrição salva.',
      },
    }),
  );
  await page.getByRole('button', { name: 'Salvar e continuar' }).click();

  const paymentOptionsCard = page.getByTestId('checkout-payment-options');
  await expect(paymentOptionsCard).toBeVisible();
  await expect(paymentOptionsCard).toContainText('Escolha como pagar');
  await expect(paymentOptionsCard).toContainText(/Pix mensal — R\$\s*179,90 por mês/);
  await expect(paymentOptionsCard).toContainText(/Cartão de crédito.*em homologação/);
  await expect(paymentOptionsCard).toContainText('o KÔMA absorve a tarifa do Pix da assinatura');
  await expect(paymentOptionsCard).not.toContainText(/R\$\s*184,05|R\$\s*4,15/);
  await expect(page.getByLabel('Número do cartão')).toHaveCount(0);
});

test('Super Admin controla bloqueio por ID e confirma pagamento por fora no gerenciador', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('koma_super_admin_token', 'qa-token'));
  await page.route('**/health/live', route => route.fulfill({ json: { status: 'ok' } }));

  let blockEnabled = false;
  let paidExternal = false;

  const buildDetail = () => ({
    timezone: 'America/Fortaleza',
    restaurant: { id: 6, name: 'Quentinha Caseira', plan: 'pocket', billingMode: 'subscription', saasStatus: 'active' },
    payerReadiness: { hasEmail: true, emailPreview: 'quentinhas@test.local', name: 'Quentinha Caseira', hasTaxId: false },
    contract: null,
    founders: { cohortCode: 'founders_5', monthlyPrice: '79.90', isBeneficiary: true, usedHistoricalSlots: 1, activeSlots: 1, maxSlots: 5, tenantInHistory: true },
    resolvedPrice: { amount: '79.90', monthlyEquivalent: '79.90', billingCycle: 'monthly', source: 'founders_grant', planCode: 'pocket', planLabel: 'KÔMA Founders', isFounder: true, contractProtocol: null },
    priceConflict: null,
    subscription: {
      status: 'active',
      provider: 'manual_pix',
      billingCycle: 'monthly',
      paymentMethodType: 'pix',
      onboardingCompletedAt: { utc: '2026-11-01T03:00:00+00:00', fortalezaDate: '2026-11-01' },
      trialStartedAt: { utc: '2026-11-01T03:00:00+00:00', fortalezaDate: '2026-11-01' },
      trialEndsAt: { utc: '2026-11-30T03:00:00+00:00', fortalezaDate: '2026-11-30' },
      lastFreeDay: '2026-11-29',
      firstChargeEligibleAt: { utc: '2026-11-30T03:00:00+00:00', fortalezaDate: '2026-11-30' },
      nextEmissionAt: { utc: '2026-11-30T03:00:00+00:00', fortalezaDate: '2026-11-30' },
      nextDueAt: { utc: paidExternal ? '2026-12-30T03:00:00+00:00' : '2026-11-30T03:00:00+00:00', fortalezaDate: paidExternal ? '2026-12-30' : '2026-11-30' },
      currentPeriodStart: { utc: '2026-11-30T03:00:00+00:00', fortalezaDate: '2026-11-30' },
      currentPeriodEnd: { utc: paidExternal ? '2026-12-30T03:00:00+00:00' : '2026-11-30T03:00:00+00:00', fortalezaDate: paidExternal ? '2026-12-30' : '2026-11-30' },
      billingDueDay: 30,
      paymentTermDays: 0,
      graceDays: 5,
      graceUntil: { utc: null, fortalezaDate: null },
      delinquencyBlockEnabled: blockEnabled,
      delinquencyBlockAfterAt: { utc: null, fortalezaDate: null },
      refundedPeriodStart: { utc: null, fortalezaDate: null },
      refundedPeriodEnd: { utc: null, fortalezaDate: null },
      lastPaidAt: { utc: paidExternal ? '2026-12-01T19:00:00+00:00' : null, fortalezaDate: paidExternal ? '2026-12-01' : null },
    },
    workerReadiness: { eligible: false, reason: 'provider_not_asaas:manual_pix', meta: {} },
    invoices: paidExternal
      ? [
          {
            id: 'inv-ext-1',
            period: '2026-11',
            status: 'paid',
            provider: 'manual_pix',
            providerStatus: 'RECEIVED',
            providerPaymentId: null,
            hostedInvoiceUrl: null,
            paymentMethodType: 'pix',
            fees: '0.00',
            subscriptionAmount: '79.90',
            totalAmount: '79.90',
            dueAt: { utc: '2026-11-30T03:00:00+00:00', fortalezaDate: '2026-11-30' },
            paidAt: { utc: '2026-12-01T19:00:00+00:00', fortalezaDate: '2026-12-01' },
          },
        ]
      : [],
    auditLogs: [],
  });

  await page.route('**/api/super-admin/**', async route => {
    const pathname = new URL(route.request().url()).pathname;
    if (pathname === '/api/super-admin/billing/overview') {
      return route.fulfill({
        json: {
          activeProvider: 'asaas',
          asaas: { enabled: true, asaasEnv: 'production', apiKeyConfigured: true, webhookTokenConfigured: true, webhookPath: '/api/integrations/saas-billing/asaas/webhook' },
          counts: { total: 1, asaas: 0, mercado_pago: 0, overdue: 1, restricted: 0, founders: 1, integrationAlerts: 0 },
          tenants: [
            {
              restaurantId: '6',
              restaurantName: 'Quentinha Caseira',
              plan: 'pocket',
              planLabel: 'KÔMA Founders',
              isFounder: true,
              expectedAmount: '79.90',
              provider: 'manual_pix',
              subscriptionStatus: 'active',
              noticeStatus: 'overdue',
              newSalesAllowed: true,
              dueAt: '2026-11-30T03:00:00+00:00',
              delinquencyBlockEnabled: false,
              delinquencyBlockAfterAt: null,
              delinquencyBlockSuppressed: true,
              latestInvoice: null,
            },
          ],
        },
      });
    }
    if (pathname === '/api/super-admin/billing/restaurants/6/subscription' && route.request().method() === 'GET') {
      return route.fulfill({ json: buildDetail() });
    }
    if (pathname === '/api/super-admin/billing/restaurants/6/subscription/confirm-external-payment') {
      paidExternal = true;
      return route.fulfill({ json: { confirmed: true, detail: buildDetail() } });
    }
    if (pathname === '/api/super-admin/billing/webhooks') {
      return route.fulfill({ json: { events: [] } });
    }
    if (pathname === '/api/super-admin/finance') {
      return route.fulfill({
        json: {
          period: '2026-12', received: '0.00', net_received: '0.00', gateway_fees_total: '0.00',
          net_received_after_gateway: '0.00', outstanding: '0.00',
          costs: { chatgpt: '0', database: '0', railway: '0', tools: '0', taxes: '0', other: '0' },
          known_costs: '0.00', unknown_costs: [], recorded_result: '0.00', coverage: 'OK', tenants: [],
        },
      });
    }
    if (pathname === '/api/super-admin/founders') {
      return route.fulfill({ json: { cohortCode: 'founders_5', maxBeneficiaries: 5, activeCount: 1, totalHistoricalBeneficiaries: 1, remainingSlots: 4, monthlyPrice: '79.90', grants: [] } });
    }
    return route.fulfill({ json: pathname.endsWith('/restaurantes') ? [] : { items: [], pendingCount: 0 } });
  });

  await page.goto('/super-admin');
  await openFinanceiroTab(page);
  const panel = page.getByTestId('super-admin-billing-v5');
  await expect(panel).toContainText('Somente aviso (sem bloqueio)');

  await panel.getByRole('button', { name: 'Gerenciar assinatura' }).last().click();
  const modal = page.getByTestId('super-admin-subscription-manager-modal');
  await expect(modal).toBeVisible();
  await expect(modal.getByLabel('Permitir bloqueio automático por inadimplência')).not.toBeChecked();

  await modal.getByLabel('Referência / comprovante').fill('PIX-FORA-30');
  await modal.getByLabel(/Motivo auditável/).fill('Recebimento externo confirmado dia 30');
  await modal.getByRole('button', { name: 'Confirmar pagamento por fora' }).click();
  await expect(modal).toContainText('30/12/2026');
});
