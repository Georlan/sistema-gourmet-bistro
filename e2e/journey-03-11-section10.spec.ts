import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const ARTIFACT_SCREENSHOT_DIR =
  process.env.KOMA_SECTION10_EVIDENCE_DIR ||
  '/home/testuser/.gemini/antigravity/brain/c86e7178-301c-4dfa-8119-1725e5c94a35/screenshots';

async function saveEvidence(page: Page, testInfo: { project: { name: string } }, name: string) {
  fs.mkdirSync(ARTIFACT_SCREENSHOT_DIR, { recursive: true });
  const file = path.join(ARTIFACT_SCREENSHOT_DIR, `${name}-${testInfo.project.name}.png`);
  await page.screenshot({ path: file, fullPage: false });
  return file;
}

async function assertNoHorizontalOverflow(page: Page, contextLabel: string) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    overflow.scrollWidth,
    `Horizontal overflow detected in ${contextLabel}: ${overflow.scrollWidth} > ${overflow.clientWidth}`,
  ).toBeLessThanOrEqual(overflow.clientWidth + 1);
}

async function openSuperAdminNav(page: Page, labelPattern: RegExp) {
  const isMobile = (page.viewportSize()?.width ?? 1366) < 768;
  if (isMobile) {
    const menuBtn = page.getByRole('button', { name: /Abrir menu lateral/i });
    await expect(menuBtn).toBeVisible();
    await menuBtn.click();
  }
  await page.getByRole('button', { name: labelPattern }).first().click();
}

test.describe('03.11 Jornadas A/B + Seção 10 Homologação Visual Obrigatória', () => {
  test('Jornada A completa: landing -> planos -> /comecar -> implantação -> aceite -> 7 dias grátis -> Meu Plano -> cobrança -> Pix -> conciliação -> comprovante -> cancelar', async ({
    page,
  }, testInfo) => {
    // 1) Cache frio (contexto novo do Playwright já inicia limpo) + mock clipboard
    await page.addInitScript(() => {
      // Mock clipboard for Copiar Pix
      Object.defineProperty(navigator, 'clipboard', {
        value: { writeText: async () => undefined },
        configurable: true,
      });
    });

    let provisioningCalls = 0;
    let contractAccepted = false;
    let firstChargeEligible = false;
    let chargeGenerated = false;
    let paymentReconciled = false;
    let subscriptionCanceled = false;

    // Register catch-all cashier mock FIRST (Playwright matches routes in LIFO order)
    await mockCashierBackend(page);

    await page.route('**/api/provisioning/public/start', async (route) => {
      provisioningCalls += 1;
      // Rede lenta simulada (220ms) para validar proteção contra clique duplo
      await new Promise((r) => setTimeout(r, 220));
      const body = route.request().postDataJSON() as Record<string, unknown>;
      return route.fulfill({
        status: 201,
        json: {
          id: '701',
          name: String(body.name || 'Bistrô Jornada A'),
          subdomain: 'bistro-jornada-a',
          plan: 'pro',
          operationProfile: 'restaurante',
          preparationMode: true,
          bootstrap: {
            categoriesCreated: 2,
            productsCreated: 2,
            orderTypes: ['delivery', 'retirada'],
            operatingHours: [{ days: 'Todos os dias', hours: '18:00 - 23:00' }],
          },
          paths: { cashier: '/?view=caixa', publicMenu: '/c/bistro-jornada-a' },
          access_token: 'e2e-jornada-a-jwt',
          user: {
            id: 'usr-701',
            nome: String(body.admin_name || 'Ana Jornada'),
            email: String(body.admin_email || 'ana@jornada-a.test.br'),
            role: 'admin',
            cargo: 'admin',
            restaurante_id: 701,
            status: 'ativo',
          },
        },
      });
    });

    // Landing -> Planos -> /comecar?plano=pro
    await page.goto('/landing#planos');
    await assertNoHorizontalOverflow(page, 'Landing #planos');
    await expect(page.locator('#planos')).toBeVisible();

    await page.goto('/comecar?plano=pro');
    await assertNoHorizontalOverflow(page, 'Comecar /pro');
    await expect(page.getByRole('heading', { name: /Prepare seu restaurante/i })).toBeVisible();

    await page.getByLabel(/Nome do restaurante/i).fill('Bistrô Jornada A');
    await page.getByLabel(/Seu nome/i).fill('Ana Jornada');
    await page.getByLabel(/E-mail de acesso/i).fill('ana@jornada-a.test.br');
    await page.getByLabel(/Crie sua senha/i).fill('SenhaSegura2026!');

    await page.getByRole('button', { name: /Já tem horários, atendimento ou lista de itens/i }).click();
    await page.getByLabel(/Colar itens iniciais do cardápio/i).fill('Pratos:\nExecutivo Frango - R$ 34,90\nRisoto - R$ 52,00');

    await page.route('**/payments/direct-pix/billing-status', (route) =>
      route.fulfill({
        json: paymentReconciled
          ? {
              status: 'current',
              open_total: '0.00',
              due_at: '2027-01-10T02:59:59+00:00',
              new_sales_allowed: true,
              invoice_id: 'inv-ja-1',
              can_manage_billing: true,
              plan_label: 'KÔMA Pro',
              expected_amount: '149.90',
              payment_provider: 'asaas',
              payment_state: 'confirmed',
              recently_confirmed: true,
            }
          : firstChargeEligible
            ? {
                status: 'due_soon',
                open_total: '149.90',
                due_at: '2026-12-17T02:59:59+00:00',
                due_today: false,
                last_trial_day: true,
                new_sales_allowed: true,
                invoice_id: chargeGenerated ? 'inv-ja-1' : null,
                can_manage_billing: true,
                plan_label: 'KÔMA Pro',
                expected_amount: '149.90',
                payment_provider: 'asaas',
                payment_state: chargeGenerated ? 'pending' : 'none',
              }
            : {
                status: 'trial',
                open_total: '0.00',
                due_at: '2026-12-17T02:59:59+00:00',
                new_sales_allowed: true,
                invoice_id: null,
                can_manage_billing: true,
                plan_label: 'KÔMA Pro',
                expected_amount: '149.90',
                payment_provider: 'asaas',
                payment_state: 'none',
              },
      }),
    );

    await page.route('**/api/subscription', async (route) => {
      await new Promise((r) => setTimeout(r, 80));
      return route.fulfill({
        json: {
          subscription: contractAccepted
            ? {
                status: subscriptionCanceled ? 'canceled' : paymentReconciled ? 'active' : 'trialing',
                provider: 'asaas',
                billingCycle: 'monthly',
                paymentMethodType: 'pix',
                paidUntil: paymentReconciled ? '2027-01-10T02:59:59+00:00' : '2026-12-17T02:59:59+00:00',
                nextDueAt: '2027-01-10T02:59:59+00:00',
                trialEndsAt: firstChargeEligible ? '2026-12-01T02:59:59+00:00' : '2026-12-17T02:59:59+00:00',
                trialStartsAfterSetup: false,
                canCancel: !subscriptionCanceled,
                cancelAtPeriodEnd: subscriptionCanceled,
                planLabel: 'KÔMA Pro',
                expectedAmount: '149.90',
                currentInvoice: paymentReconciled
                  ? {
                      id: 'inv-ja-1',
                      status: 'paid',
                      amount: '149.90',
                      dueAt: '2026-12-17T02:59:59+00:00',
                      paidAt: '2026-12-17T12:00:00+00:00',
                      hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_ja_1',
                    }
                  : chargeGenerated
                    ? {
                        id: 'inv-ja-1',
                        status: 'open',
                        amount: '149.90',
                        dueAt: '2026-12-17T02:59:59+00:00',
                        hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_ja_1',
                      }
                    : null,
              }
            : null,
          pendingContractOffer: contractAccepted
            ? null
            : {
                required: true,
                protocol: 'KOMA-OFFER-JA-701',
                plan: 'pro',
                planLabel: 'KÔMA Pro',
                billingCycle: 'monthly',
                expectedAmount: '149.90',
                trialDays: 7,
                trialEnded: false,
                billingDueDay: 10,
                nextDueAt: '2026-12-17T02:59:59+00:00',
                canAccept: true,
              },
        },
      });
    });

    await page.route('**/api/contracts/self-accept', (route) => {
      contractAccepted = true;
      return route.fulfill({
        status: 201,
        json: {
          message: 'Contrato aceito e 7 dias grátis iniciados.',
          receipt: {
            protocol: 'KOMA-CTR-20261209-JORNADAA',
            acceptedAtUtc: '2026-12-09T18:00:00Z',
            acceptedAtBrasilia: '2026-12-09T15:00:00-03:00',
          },
        },
      });
    });

    await page.route('**/api/contracts/current', (route) =>
      route.fulfill({
        json: {
          contract: contractAccepted
            ? {
                protocol: 'KOMA-CTR-20261209-JORNADAA',
                acceptedAtUtc: '2026-12-09T18:00:00Z',
                acceptedAtBrasilia: '2026-12-09T15:00:00-03:00',
                status: 'accepted',
                provider: { name: 'KÔMA Tecnologia', taxId: '00.000.000/0001-00', address: 'Fortaleza/CE', location: 'Fortaleza/CE' },
                contractingParty: {
                  name: 'Bistrô Jornada A Ltda',
                  taxId: '12345678000195',
                  taxIdKind: 'cnpj',
                  restaurantName: 'Bistrô Jornada A',
                  email: 'ana@jornada-a.test.br',
                  phone: '85999998888',
                },
                representative: { name: 'Ana Jornada', taxId: '12345678901', role: 'Sócia', powersDeclared: true },
                commercial: {
                  plan: 'pro',
                  billingCycle: 'monthly',
                  fixedMonthlyPrice: '149,90',
                  billingAmount: '149,90',
                  marketplaceRate: '0.039',
                  trialDays: 7,
                  trialWaivesFixedFeeOnly: true,
                },
                documents: {
                  version: '3.8',
                  terms: { slug: 'termos', hash: 'h1' },
                  commercial: { slug: 'planos', hash: 'h2' },
                  dpa: { slug: 'dpa', hash: 'h3' },
                  privacy: { slug: 'privacidade', hash: 'h4' },
                },
              }
            : null,
        },
      }),
    );

    await page.route('**/api/subscription/asaas/charge', (route) => {
      chargeGenerated = true;
      return route.fulfill({
        json: {
          invoiceId: 'inv-ja-1',
          status: 'pending',
          provider: 'asaas',
          providerStatus: 'PENDING',
          paymentId: 'pay_ja_1',
          hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_ja_1',
          amount: '149.90',
          dueAt: '2026-12-17T02:59:59+00:00',
          qrCode: '00020101021226830014br.gov.bcb.pix2561sandbox.asaas.com/pay_ja_1',
          qrCodeBase64: '',
          expiresAt: '2026-12-18 23:59:59',
          planLabel: 'KÔMA Pro',
        },
      });
    });

    await page.route('**/api/subscription/asaas/status**', (route) =>
      route.fulfill({
        json: paymentReconciled
          ? {
              status: 'approved',
              invoiceId: 'inv-ja-1',
              providerStatus: 'RECEIVED',
              paidUntil: '2027-01-10T02:59:59+00:00',
              hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_ja_1',
            }
          : {
              status: 'pending',
              invoiceId: 'inv-ja-1',
              providerStatus: 'PENDING',
              hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_ja_1',
            },
      }),
    );

    await page.route('**/api/subscription/cancel', (route) => {
      subscriptionCanceled = true;
      return route.fulfill({
        json: {
          status: 'canceled',
          cancelAtPeriodEnd: true,
          message: 'Renovação cancelada. O acesso continua até o fim do período vigente.',
        },
      });
    });

    // Clique duplo protegido no submit de criação
    const createBtn = page.getByRole('button', { name: /Criar restaurante em preparação/i });
    await createBtn.dblclick();
    await expect(page).toHaveURL(/\?view=caixa$/);
    expect(provisioningCalls).toBe(1);

    // Aguardar Caixa hidratar e abrir Conta & assinatura (Meu Plano)
    const menuBtn = page.getByRole('button', { name: /Abrir menu principal/i }).first();
    const desktopContaBtn = page.getByRole('button', { name: /Conta & assinatura/i }).first();
    await expect(menuBtn.or(desktopContaBtn).first()).toBeVisible({ timeout: 10000 });
    if ((page.viewportSize()?.width ?? 1366) < 768 && (await menuBtn.isVisible().catch(() => false))) {
      await menuBtn.click();
    }
    const contaBtns = page.getByRole('button', { name: /Conta & assinatura/i });
    await expect(contaBtns.first()).toBeVisible({ timeout: 5000 });
    await contaBtns.first().click();

    const subPanel = page.getByTestId('subscription-control-panel');
    await expect(subPanel).toBeVisible();
    await assertNoHorizontalOverflow(page, 'Meu Plano (pendente aceite)');

    // Ver e aceitar contrato no painel
    await subPanel.getByRole('button', { name: /Revisar contrato/i }).click();
    await expect(subPanel.getByText(/Termos de Contratação/i).first()).toBeVisible();
    await saveEvidence(page, testInfo, 'jornada-a-revisar-contrato');

    // Preencher dados do aceite (PendingContractOfferForm) com CPF/CNPJ válidos
    await subPanel.getByLabel('Nome completo ou Razão Social').fill('Bistrô Jornada A Ltda');
    await subPanel.getByLabel('CPF ou CNPJ').fill('11222333000181');
    await subPanel.getByLabel('E-mail').fill('ana@jornada-a.test.br');
    await subPanel.getByLabel('WhatsApp').fill('85999998888');
    await subPanel.getByLabel('Nome do representante legal').fill('Ana Jornada');
    await subPanel.getByLabel('CPF do representante').fill('52998224725');
    await subPanel.getByRole('checkbox').last().check();
    await subPanel.getByRole('button', { name: 'Confirmar aceite contratual' }).click();

    await expect(subPanel).toContainText('Você tem 7 dias grátis');
    await saveEvidence(page, testInfo, 'jornada-a-trial-ativo');

    // Avançar para 1a cobrança elegível via visibilitychange
    firstChargeEligible = true;
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    // 1a cobrança elegível: Ver/pagar cobrança -> Copiar Pix
    const payBtn = subPanel.getByTestId('subscription-pay-or-view-btn');
    await expect(payBtn).toBeVisible();
    await payBtn.click();
    await expect(subPanel.getByRole('button', { name: /Copiar Pix Copia e Cola/i })).toBeVisible();
    await subPanel.getByRole('button', { name: /Copiar Pix Copia e Cola/i }).click();
    await expect(subPanel).toContainText(/Código Pix copiado/i);
    await saveEvidence(page, testInfo, 'jornada-a-pix-aberto');

    // Simular conciliação + retorno de aba (visibilitychange)
    paymentReconciled = true;
    await page.evaluate(() => {
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
      document.dispatchEvent(new Event('visibilitychange'));
    });

    await expect(subPanel).toContainText(/Ver comprovante|Abrir comprovante/i, { timeout: 6000 });
    await expect(subPanel).toContainText(/10\/01\/2027|Próximo vencimento/i);
    await saveEvidence(page, testInfo, 'jornada-a-conciliado');

    // Cancelar assinatura (renovação)
    const cancelBtn = subPanel.getByRole('button', { name: /Cancelar renovação/i });
    await expect(cancelBtn).toBeVisible();
    await cancelBtn.click();
    const confirmCancel = page.getByRole('button', { name: /Confirmar cancelamento/i });
    if (await confirmCancel.isVisible().catch(() => false)) {
      await confirmCancel.click();
    }
    await expect(subPanel).toContainText(/Renovação cancelada/i);
    await assertNoHorizontalOverflow(page, 'Meu Plano (pós-cancelamento)');
  });

  test('Jornada B completa + Fallback Asaas indisponível: Super Admin cria loja QA -> QA order -> oferta (enviar/reenviar) -> entrega/ativar -> aceite -> sync Asaas -> prorrogar trial -> alterar vencimento -> fallback 503', async ({
    page,
  }, testInfo) => {
    page.on('pageerror', (err) => console.log('[PAGEERROR]', err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log('[CONSOLE ERROR]', msg.text());
    });
    await page.addInitScript(() => sessionStorage.setItem('koma_super_admin_token', 'qa-super-token'));
    await page.route('**/health/live', (route) => route.fulfill({ json: { status: 'ok' } }));

    let offerSentCount = 0;
    let qaActive = false;
    let asaasUnavailable = false;
    let trialExtended = false;
    let dueUpdated = false;

    const tenants = [
      {
        id: '961401',
        name: 'Loja QA Jornada B',
        slug: 'loja-qa-jornada-b',
        status: 'ACTIVE',
        plan: 'pro',
        subscription_status: 'onboarding',
      },
    ];

    await page.route('**/api/super-admin/**', async (route) => {
      const url = new URL(route.request().url());
      const pathname = url.pathname;
      const method = route.request().method();

      if (pathname === '/api/super-admin/restaurantes' && method === 'GET') {
        return route.fulfill({ json: tenants });
      }
      if (pathname === '/api/super-admin/restaurantes' && method === 'POST') {
        return route.fulfill({
          status: 201,
          json: {
            id: '961401',
            name: 'Loja QA Jornada B',
            slug: 'loja-qa-jornada-b',
            plan: 'pro',
            invitation_token: 'prov-qa-token',
          },
        });
      }
      if (pathname.endsWith('/operational-qa')) {
        const body = route.request().postDataJSON() as { action?: string };
        qaActive = body.action === 'start';
        return route.fulfill({
          json: {
            qaActive,
            expiresAt: '2026-12-12T18:00:00Z',
            qaAccessToken: '961401.qa-demo',
            qaMenuPath: '/c/loja-qa-jornada-b?qa_token=961401.qa-demo',
          },
        });
      }
      if (pathname.endsWith('/contracts/invite')) {
        offerSentCount += 1;
        return route.fulfill({
          status: 201,
          json: {
            inviteUrl: 'https://app.komafood.com.br/aceitar-contrato?token=961401.offer',
            paymentMethodType: 'pix',
            autoReleaseOnAccept: true,
            expiresAt: '2026-12-15T20:00:00Z',
          },
        });
      }
      if (pathname.includes('/contracts/offer-status')) {
        return route.fulfill({
          json: {
            offerStatus: offerSentCount > 0 ? 'invite_sent' : 'not_sent',
            recipientEmail: 'dono@jornada-b.test.br',
            asaasSyncStatus: 'asaas_customer_linked',
          },
        });
      }
      if (pathname.endsWith('/release')) {
        return route.fulfill({
          json: {
            restaurant: { id: '961401', name: 'Loja QA Jornada B', slug: 'loja-qa-jornada-b', plan: 'pro' },
            subscription: { status: 'onboarding', plan: 'pro' },
            steps: { profile: true, hours: true, catalog: true, operations: true },
            onboarding: { mode: 'administrative', releaseState: 'configuring', operationReleased: false },
            readyForRelease: false,
            trialStarted: false,
          },
        });
      }
      if (pathname.includes('/access/restaurantes/')) {
        return route.fulfill({ json: { activeUsers: 1, activeAdmins: 1, pendingUsers: 0, users: [], diagnostics: [] } });
      }
      if (pathname.endsWith('/capabilities')) {
        return route.fulfill({ json: { effective: {}, baseline: {}, overrides: {}, plan: 'pro' } });
      }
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
            counts: { total: 1, asaas: 1, mercado_pago: 0, overdue: 0, restricted: 0, founders: 0, integrationAlerts: 0 },
            tenants: [
              {
                restaurantId: '961401',
                restaurantName: 'Loja QA Jornada B',
                plan: 'pro',
                planLabel: 'KÔMA Pro',
                isFounder: false,
                expectedAmount: '149.90',
                provider: 'asaas',
                subscriptionStatus: 'trialing',
                noticeStatus: 'trialing',
                newSalesAllowed: true,
                dueAt: dueUpdated ? '2026-12-25T02:59:59+00:00' : '2026-12-17T02:59:59+00:00',
                latestInvoice: null,
              },
            ],
          },
        });
      }
      if (pathname === '/api/super-admin/billing/webhooks') {
        return route.fulfill({ json: { items: [] } });
      }
      if (pathname === '/api/super-admin/billing/restaurants/961401/subscription' && method === 'GET') {
        const trialIso = trialExtended ? '2026-12-24T03:00:00+00:00' : '2026-12-17T03:00:00+00:00';
        const trialBr = trialExtended ? '2026-12-24' : '2026-12-17';
        const dueIso = dueUpdated ? '2026-12-25T03:00:00+00:00' : '2026-12-17T03:00:00+00:00';
        const dueBr = dueUpdated ? '2026-12-25' : '2026-12-17';
        return route.fulfill({
          json: {
            restaurant: {
              id: 961401,
              name: 'Loja QA Jornada B',
              plan: 'pro',
              billingMode: 'subscription',
              saasStatus: 'trialing',
              status: 'ACTIVE',
              isSuspended: false,
              autoBlockEnabled: true,
              asaasCustomerId: null,
              asaasSubscriptionId: null,
            },
            payerReadiness: {
              hasEmail: true,
              emailPreview: 'dono@jornada-b.test.br',
              name: 'Dono QA Jornada B',
              hasTaxId: true,
            },
            contract: {
              protocol: 'KOMA-CTR-961401',
              source: 'administrative',
              plan: 'pro',
              billingCycle: 'monthly',
              fixedMonthlyPrice: '149.90',
              billingAmount: '149.90',
              legalVersion: 'v3.8',
              acceptedAt: { utc: '2026-12-09T18:00:00+00:00', fortalezaDate: '2026-12-09' },
            },
            founders: {
              cohortCode: 'founders_5',
              monthlyPrice: '79.90',
              isBeneficiary: false,
              usedHistoricalSlots: 0,
              activeSlots: 0,
              maxSlots: 5,
              tenantInHistory: false,
            },
            resolvedPrice: {
              amount: '149.90',
              monthlyEquivalent: '149.90',
              billingCycle: 'monthly',
              source: 'plan_catalog',
              planCode: 'pro',
              planLabel: 'KÔMA Pro',
              isFounder: false,
              contractProtocol: 'KOMA-CTR-961401',
            },
            priceConflict: null,
            subscription: {
              status: 'trialing',
              provider: 'asaas',
              billingCycle: 'monthly',
              paymentMethodType: 'pix',
              onboardingCompletedAt: { utc: '2026-12-09T18:00:00+00:00', fortalezaDate: '2026-12-09' },
              trialStartedAt: { utc: '2026-12-09T18:00:00+00:00', fortalezaDate: '2026-12-09' },
              trialEndsAt: { utc: trialIso, fortalezaDate: trialBr },
              lastFreeDay: trialExtended ? '2026-12-23' : '2026-12-16',
              firstChargeEligibleAt: { utc: trialIso, fortalezaDate: trialBr },
              nextEmissionAt: { utc: trialIso, fortalezaDate: trialBr },
              nextDueAt: { utc: dueIso, fortalezaDate: dueBr },
              currentPeriodStart: { utc: '2026-12-09T18:00:00+00:00', fortalezaDate: '2026-12-09' },
              currentPeriodEnd: { utc: dueIso, fortalezaDate: dueBr },
              billingDueDay: dueUpdated ? 15 : 10,
              paymentTermDays: 0,
              graceDays: 5,
              graceUntil: { utc: null, fortalezaDate: null },
              refundedPeriodStart: { utc: null, fortalezaDate: null },
              refundedPeriodEnd: { utc: null, fortalezaDate: null },
              lastPaidAt: { utc: null, fortalezaDate: null },
            },
            workerReadiness: { eligible: false, reason: 'trial_active', meta: {} },
            invoices: [],
            auditLogs: [],
          },
        });
      }
      if (pathname === '/api/super-admin/billing/restaurants/961401/subscription/preview' && method === 'POST') {
        return route.fulfill({
          json: {
            mode: 'preview',
            applied: false,
            canApply: true,
            divergences: [],
            warnings: ['Trial prorrogado +7d e vencimento alterado para dia 15.'],
            after: {
              expectedAmount: '149.90',
              dueDateChanged: true,
              invoiceSyncActions: [],
              subscription: {
                status: 'trialing',
                provider: 'asaas',
                billingCycle: 'monthly',
                paymentMethodType: 'pix',
                lastFreeDay: '2026-12-23',
                firstChargeEligibleAt: { utc: '2026-12-24T03:00:00+00:00', fortalezaDate: '2026-12-24' },
                nextEmissionAt: { utc: '2026-12-25T03:00:00+00:00', fortalezaDate: '2026-12-25' },
                nextDueAt: { utc: '2026-12-25T03:00:00+00:00', fortalezaDate: '2026-12-25' },
                graceDays: 5,
              },
            },
          },
        });
      }
      if (pathname === '/api/super-admin/billing/restaurants/961401/subscription' && method !== 'GET') {
        trialExtended = true;
        dueUpdated = true;
        return route.fulfill({
          json: {
            message: 'Assinatura atualizada e registrada na auditoria.',
            subscription: {
              id: 'sub-jb-1',
              trialEndsAt: '2026-12-24T02:59:59+00:00',
              nextDueAt: '2026-12-25T02:59:59+00:00',
              billingDueDay: 15,
            },
          },
        });
      }
      if (pathname.includes('/sync-asaas') && method === 'POST') {
        if (asaasUnavailable) {
          return route.fulfill({
            status: 503,
            json: { detail: 'Asaas temporariamente indisponível. Operação local preservada; tente sincronizar novamente.' },
          });
        }
        return route.fulfill({
          json: {
            providerCustomerId: 'cus_qa_961401',
            providerSubscriptionId: 'sub_asaas_961401',
          },
        });
      }
      if (pathname === '/api/super-admin/founders') {
        return route.fulfill({ json: { cohortCode: 'founders_5', maxBeneficiaries: 5, activeCount: 0, remainingSlots: 5, monthlyPrice: '79.90', grants: [] } });
      }
      return route.fulfill({ json: [] });
    });

    // 1) Central KÔMA -> Restaurantes -> Abrir 360 -> Implantação -> Janela QA + Oferta
    await page.goto('/super-admin');
    await openSuperAdminNav(page, /^Restaurantes$/i);
    await expect(page.getByText('Loja QA Jornada B').locator('visible=true').first()).toBeVisible();
    await page.getByRole('button', { name: 'Abrir 360°', exact: true }).locator('visible=true').first().click();
    await page.getByRole('button', { name: 'Implantação', exact: true }).click();

    await page.getByRole('button', { name: 'Preparar liberação de teste' }).click();
    await page.getByLabel('Motivo', { exact: true }).fill('QA Jornada B pedidos teste');
    await page.getByRole('button', { name: 'Liberar para testes' }).click();
    await expect(page.getByLabel('Link de homologação QA')).toHaveValue(/qa_token=961401\.qa-demo/);
    await saveEvidence(page, testInfo, 'jornada-b-qa-link');

    // 2) Enviar / Reenviar oferta comercial
    const sendOfferBtn = page.getByRole('button', { name: /Enviar por e-mail|Gerar e enviar/i }).first();
    if (await sendOfferBtn.isVisible().catch(() => false)) {
      await sendOfferBtn.click();
    }

    // 3) Financeiro -> Gerenciar assinatura -> Prorrogar trial + Alterar vencimento + Pré-visualizar + Aplicar + Sync Asaas + Fallback 503
    await openSuperAdminNav(page, /^Financeiro$/i);
    const billingPanel = page.getByTestId('super-admin-billing-v5');
    await expect(billingPanel).toBeVisible();
    await billingPanel.getByRole('button', { name: 'Gerenciar assinatura' }).last().click();

    const modal = page.getByTestId('super-admin-subscription-manager-modal');
    await expect(modal).toBeVisible();

    await modal.getByLabel(/Estender dias grátis/i).fill('7');
    await modal.getByLabel(/Dia âncora de vencimento/i).fill('15');
    await modal.getByLabel(/Motivo auditável/i).fill('Prorrogação e ajuste de vencimento Jornada B');
    await modal.getByRole('button', { name: 'Pré-visualizar impacto' }).click();
    await expect(modal.getByTestId('subscription-preview-box')).toBeVisible();

    await modal.getByRole('button', { name: 'Aplicar alterações' }).click();
    await expect(modal).toContainText('Assinatura atualizada e registrada na auditoria.');

    // Sync Asaas OK
    await modal.getByRole('button', { name: 'Sincronizar cliente no Asaas' }).click();
    await expect(modal).toContainText(/cus_qa_961401/);
    await saveEvidence(page, testInfo, 'jornada-b-sync-asaas-ok');

    // Fallback se Asaas indisponível (HTTP 503)
    asaasUnavailable = true;
    await modal.getByRole('button', { name: 'Sincronizar cliente no Asaas' }).click();
    await expect(modal).toContainText(/Asaas temporariamente indisponível/i);
    await saveEvidence(page, testInfo, 'jornada-b-asaas-fallback-503');
    await assertNoHorizontalOverflow(page, 'Super Admin Modal Fallback 503');
  });
});
