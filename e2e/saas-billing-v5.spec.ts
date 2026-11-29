import { expect, test, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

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
  await expect(notice).toContainText('Hoje é o último dia do seu período grátis');
  await expect(notice).toContainText(/KÔMA Founders — R\$\s*79,90/);
  await page.screenshot({ path: evidencePath(testInfo, 'notice-last-free-day') });

  // Nunca cria cobrança automaticamente antes do clique explícito
  expect(autoChargeCalled).toBe(0);

  await notice.getByRole('button', { name: 'Ir para Meu Plano' }).click();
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
  const notice = page.getByTestId('koma-billing-notice');
  await expect(notice).toBeVisible();
  await expect(notice).toContainText('Novas vendas temporariamente restringidas');
  await expect(notice).not.toContainText('79,90');
  await expect(notice.getByRole('button', { name: /Meu Plano/ })).toHaveCount(0);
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
  await page.getByRole('button', { name: /Financeiro KÔMA Recebimentos e custos/ }).click();
  const billingPanel = page.getByTestId('super-admin-billing-v5');
  await expect(billingPanel).toBeVisible();
  await expect(billingPanel).toContainText('Restaurante Founder Sintético');
  await expect(billingPanel).toContainText('KÔMA Founders');
  await expect(billingPanel).toContainText(/Líq\.\s*R\$\s*78,91/);
  await page.screenshot({ path: evidencePath(testInfo, 'super-admin-billing') });
});
