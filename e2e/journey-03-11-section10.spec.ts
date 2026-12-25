import { openCashierArea } from './fixtures/cashier';
import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { mockCashierBackend } from './fixtures/cashier';

const ARTIFACT_SCREENSHOT_DIR =
  process.env.KOMA_SECTION10_EVIDENCE_DIR ||
  path.join(os.tmpdir(), 'koma-section10-evidence');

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
    // Fixtures model a contract accepted on 09/12/2026. Pin only Date, not timers.
    await page.clock.setFixedTime(new Date('2026-12-10T15:00:00Z'));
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
                trialEndsAt: '2026-12-17T02:59:59+00:00',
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
    await openCashierArea(page, 'account');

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
    await page.clock.setFixedTime(new Date('2026-12-17T15:00:00Z'));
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

  test('Jornada B completa + Fallback Asaas indisponível: criar loja QA -> cadastrar produto -> pedido QA -> preparar/enviar oferta -> owner-handoff -> ativar senha definitiva -> revogar provisório -> aceitar contrato -> trial + sync Asaas -> Caixa/Meu Plano/Central -> cancelar lembretes -> fallback 503', async ({
    page,
  }, testInfo) => {
    test.setTimeout(60_000);
    await page.clock.setFixedTime(new Date('2026-12-10T15:00:00Z'));
    page.on('pageerror', (err) => console.log('[PAGEERROR]', err.message));
    page.on('console', (msg) => {
      if (msg.type() === 'error') console.log('[CONSOLE ERROR]', msg.text());
    });
    const ownerEmail = process.env.KOMA_QA_TEST_EMAIL || 'georlanjunior+koma-qa@gmail.com';
    const ownerName = 'Dono QA Jornada B';
    const provisionalEmail = 'qa-provisorio@koma.test.br';

    await page.addInitScript(() => sessionStorage.setItem('koma_super_admin_token', 'qa-super-token'));

    let storeCreated = false;
    let qaActive = false;
    let testOrderCount = 0;
    let offerInviteGenerated = false;
    let offerSentCount = 0;
    let offerAllowTestSent = false;
    let handoffCompleted = false;
    let provisionalRevoked = false;
    let ownerActivated = false;
    let contractAccepted = false;
    let remindersCanceled = false;
    const subscriptionAuthAfterAcceptance: string[] = [];
    let asaasCustomerId: string | null = null;
    let asaasUnavailable = false;
    let trialExtended = false;
    let dueUpdated = false;
    const products: Array<Record<string, unknown>> = [];

    const tenants: Array<Record<string, unknown>> = [];

    await page.route('**/health/live', (route) => route.fulfill({ json: { status: 'ok' } }));
    await mockCashierBackend(page);

      await page.route('**/auth/ativar', async (route) => {
        const body = route.request().postDataJSON() as Record<string, unknown>;
        expect(body.token_convite).toBe('961401.handoff-invite');
        expect(String(body.email || '').toLowerCase()).toBe(ownerEmail.toLowerCase());
        expect(String(body.senha || '').length).toBeGreaterThanOrEqual(8);
        ownerActivated = true;
        return route.fulfill({
          json: {
            access_token: 'owner-definitive-jwt',
            usuario: {
              id: 'usr-owner-961401',
              nome: ownerName,
              email: ownerEmail,
              role: 'admin',
              cargo: 'admin',
              restaurante_id: 961401,
              status: 'ativo',
            },
          },
        });
      });

      await page.route('**/caixa/configuracoes', async (route) => {
        const auth = route.request().headers()['authorization'] || '';
        if (provisionalRevoked && auth.includes('provisional-qa-jwt')) {
          return route.fulfill({ status: 401, json: { detail: 'Sessão revogada após entrega ao proprietário.' } });
        }
        return route.fulfill({
          json: {
            plano: 'pro',
            plano_efetivo: 'pro',
            entitlements: { printing: true, kds: true, waiter_app: true },
          },
        });
      });

      await page.route('**/produtos/', async (route) => {
        if (!['fetch', 'xhr'].includes(route.request().resourceType())) {
          return route.fallback();
        }
        const method = route.request().method();
        if (method === 'GET') {
          return route.fulfill({ json: products });
        }
        if (method === 'POST') {
          const body = route.request().postDataJSON() as Record<string, unknown>;
          const createdProduct = {
            id: `prod-qa-${products.length + 1}`,
            nome: String(body.nome || 'Pizza Margherita QA'),
            preco: Number(body.preco || 49.9),
            categoria: String(body.categoria || 'Pizzas'),
            disponivel: true,
            ativo: true,
          };
          products.push(createdProduct);
          return route.fulfill({ status: 201, json: createdProduct });
        }
        return route.fulfill({ json: {} });
      });

      await page.route('**/api/cardapio-digital/public**', async (route) => {
        return route.fulfill({
          json: {
            restaurante: {
              id: 961401,
              nome: 'Loja QA Jornada B',
              slug: 'loja-qa-jornada-b',
              aberto: true,
              qa_mode: qaActive,
            },
            categorias: [{ id: 'cat-pizzas', nome: 'Pizzas', ordem: 1 }],
            produtos: [
              {
                id: 'prod-qa-1',
                nome: 'Pizza Margherita QA',
                preco: 49.9,
                categoria_id: 'cat-pizzas',
                disponivel: true,
                ativo: true,
              },
            ],
            modo_homologacao_qa: qaActive,
          },
        });
      });

      await page.route('**/cardapio/**', async (route) => {
        if (!['fetch', 'xhr'].includes(route.request().resourceType())) {
          return route.fallback();
        }
        const url = new URL(route.request().url());
        const method = route.request().method();
        if (url.pathname === '/cardapio/pedidos' && method === 'POST') {
          testOrderCount += 1;
          return route.fulfill({
            status: 201,
            json: { comanda_id: 'cmd-qa-961401', numero_pedido: 101, total: 49.9, qa_mode: true },
          });
        }
        if (url.pathname.includes('/cardapio/loja-qa-jornada-b') || url.pathname.endsWith('/cardapio')) {
          return route.fulfill({
            json: {
              restaurante: {
                id: 961401,
                nome: 'Loja QA Jornada B',
                slug: 'loja-qa-jornada-b',
                aberto: true,
                qa_mode: qaActive,
              },
              categorias: ['Pizzas'],
              produtos: products.length
                ? products
                : [{ id: 'prod-qa-1', nome: 'Pizza Margherita QA', preco: 49.9, categoria: 'Pizzas', disponivel: true }],
              modificadores: [],
            },
          });
        }
        return route.fulfill({ json: {} });
      });

      await page.route('**/api/contracts/invite**', async (route) => {
        const url = new URL(route.request().url());
        const method = route.request().method();
        if (url.pathname === '/api/contracts/invite' && method === 'GET') {
          return route.fulfill({
            json: {
              restaurantId: 961401,
              restaurantName: 'Loja QA Jornada B',
              plan: 'pro',
              planLabel: 'KÔMA Pro',
              billingCycle: 'mensal',
              monthlyAmount: '149.90',
              nextDueAt: '2026-12-17T03:00:00+00:00',
              paymentMethodType: 'pix',
              autoReleaseOnAccept: true,
            },
          });
        }
        if (url.pathname === '/api/contracts/invite/accept' && method === 'POST') {
          contractAccepted = true;
          remindersCanceled = true;
          asaasCustomerId = 'cus_qa_961401';
          if (tenants[0]) {
            tenants[0].subscription_status = 'trialing';
          }
          return route.fulfill({
            json: {
              accepted: true,
              protocol: 'KOMA-CTR-961401',
              restaurantId: 961401,
              restaurantName: 'Loja QA Jornada B',
              plan: 'pro',
              billingCycle: 'mensal',
              message: 'Aceite registrado e operação comercial liberada.',
              subscriptionStatus: 'trialing',
              asaasCustomerId: 'cus_qa_961401',
              autoReleased: true,
              trialStarted: true,
              qaEnded: true,
              paymentRequired: false,
              remindersCanceled: true,
            },
          });
        }
        return route.fulfill({ json: {} });
      });

      await page.route('**/payments/direct-pix/billing-status', (route) =>
        route.fulfill({
          json: {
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

      await page.route('**/api/subscription', (route) => {
        if (contractAccepted) subscriptionAuthAfterAcceptance.push(route.request().headers()['authorization'] || '');
        return route.fulfill({
          json: {
            plan: 'pro',
            plan_label: 'KÔMA Pro',
            status: contractAccepted ? 'trialing' : 'onboarding',
            trial: { active: contractAccepted, daysRemaining: 7, endsAt: '2026-12-17T02:59:59+00:00' },
            contract: contractAccepted ? { protocol: 'KOMA-CTR-961401', accepted: true } : null,
            // The Meu Plano owner consumes the nested subscription contract.
            subscription: contractAccepted ? {
              status: 'trialing',
              provider: 'asaas',
              billingCycle: 'monthly',
              paymentMethodType: 'pix',
              paidUntil: '2026-12-17T02:59:59+00:00',
              trialEndsAt: '2026-12-17T02:59:59+00:00',
              nextDueAt: '2026-12-17T03:00:00+00:00',
              canCancel: true,
              planLabel: 'KÔMA Pro',
              expectedAmount: '149.90',
              currentInvoice: null,
            } : null,
          },
        });
      });

      await page.route('**/api/subscription/account**', async (route) => {
        return route.fulfill({
          json: {
            restaurant: { id: 961401, name: 'Loja QA Jornada B', plan: 'pro', saasStatus: contractAccepted ? 'trialing' : 'onboarding' },
            subscription: {
              status: contractAccepted ? 'trialing' : 'onboarding',
              provider: 'asaas',
              billingCycle: 'monthly',
              paymentMethodType: 'pix',
              trialEndsAt: trialExtended ? '2026-12-24T03:00:00+00:00' : '2026-12-17T03:00:00+00:00',
              nextDueAt: dueUpdated ? '2026-12-25T03:00:00+00:00' : '2026-12-17T03:00:00+00:00',
              daysRemaining: 7,
            },
            contract: contractAccepted
              ? { protocol: 'KOMA-CTR-961401', acceptedAt: '2026-12-09T18:00:00+00:00', plan: 'pro' }
              : null,
            invoices: [],
          },
        });
      });

      await page.route('**/api/provisioning/**', async (route) => {
        const url = new URL(route.request().url());
        const method = route.request().method();
        if (url.pathname === '/api/provisioning/tenants/961401/owner-handoff' && method === 'POST') {
          const body = route.request().postDataJSON() as Record<string, unknown>;
          expect(body.owner_name).toBe(ownerName);
          expect(String(body.owner_email || '').toLowerCase()).toBe(ownerEmail.toLowerCase());
          handoffCompleted = true;
          provisionalRevoked = true;
          qaActive = false;
          return route.fulfill({
            json: { id: '961401', inviteQueued: true, idempotentReplay: false },
          });
        }
        return route.fulfill({ json: {} });
      });

      await page.route('**/api/super-admin/**', async (route) => {
        const url = new URL(route.request().url());
        const pathname = url.pathname;
        const method = route.request().method();

        if (pathname === '/api/super-admin/restaurantes' && method === 'GET') {
          return route.fulfill({ json: tenants });
        }
        if (pathname === '/api/super-admin/restaurantes/id-eligibility') {
          return route.fulfill({ json: { suggestedId: 961401, eligible: true } });
        }
        if ((pathname === '/api/super-admin/restaurantes' || pathname === '/api/super-admin/restaurantes/provisionar') && method === 'POST') {
          storeCreated = true;
          tenants.splice(0, tenants.length, {
            id: '961401',
            name: 'Loja QA Jornada B',
            slug: 'loja-qa-jornada-b',
            status: 'ACTIVE',
            plan: 'pro',
            accountType: 'test',
            subscription_status: 'onboarding',
          });
          return route.fulfill({
            status: 201,
            json: {
              id: '961401',
              name: 'Loja QA Jornada B',
              subdomain: 'loja-qa-jornada-b',
              slug: 'loja-qa-jornada-b',
              plan: 'pro',
              operationProfile: 'restaurante',
              accountType: 'test',
              admin: {
                id: 'usr-qa-961401',
                nome: 'Operador QA',
                email: provisionalEmail,
              },
              invitation_token: 'prov-qa-token',
              trial: { status: 'pending_setup', daysRemaining: 7, endsAt: null },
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
          offerInviteGenerated = true;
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
        if (pathname === '/api/super-admin/contracts/offer/961401/send' && method === 'POST') {
          const body = route.request().postDataJSON() as Record<string, unknown>;
          offerAllowTestSent = Boolean(body.allow_test);
          offerSentCount += 1;
          return route.fulfill({
            json: {
              offerStatus: 'invite_sent',
              recipientEmail: ownerEmail,
              recipientName: ownerName,
              asaasSyncStatus: 'asaas_sync_pending',
              lastSentAt: '2026-12-09T18:05:00Z',
              reminders: { sent24h: false, sent72h: false },
            },
          });
        }
        if (pathname.includes('/contracts/offer-status')) {
          return route.fulfill({
            json: {
              offerStatus: contractAccepted ? 'accepted' : offerSentCount > 0 ? 'invite_sent' : 'awaiting_acceptance',
              recipientEmail: ownerEmail,
              recipientName: ownerName,
              protocol: contractAccepted ? 'KOMA-CTR-961401' : null,
              acceptedAt: contractAccepted ? '2026-12-09T18:10:00Z' : null,
              asaasSyncStatus: asaasCustomerId ? 'asaas_customer_linked' : 'asaas_sync_pending',
              providerCustomerId: asaasCustomerId,
              reminders: { sent24h: false, sent72h: false },
            },
          });
        }
        if (pathname.endsWith('/release')) {
          return route.fulfill({
            json: {
              restaurant: { id: '961401', name: 'Loja QA Jornada B', slug: 'loja-qa-jornada-b', plan: 'pro', accountType: 'test' },
              subscription: { status: contractAccepted ? 'trialing' : 'onboarding', plan: 'pro' },
              steps: { profile: true, hours: true, catalog: products.length > 0, operations: true },
              readiness: { configurationComplete: true },
              operationalQa: { active: qaActive, expiresAt: qaActive ? '2026-12-12T18:00:00Z' : null, hasToken: qaActive },
              onboarding: { mode: 'administrative', releaseState: contractAccepted ? 'released' : 'configuring', operationReleased: contractAccepted },
              readyForRelease: true,
              trialStarted: contractAccepted,
            },
          });
        }
        if (pathname.includes('/access/restaurantes/')) {
          return route.fulfill({ json: { activeUsers: 1, activeAdmins: 1, pendingUsers: handoffCompleted && !ownerActivated ? 1 : 0, users: [], diagnostics: [] } });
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
                  subscriptionStatus: contractAccepted ? 'trialing' : 'onboarding',
                  noticeStatus: contractAccepted ? 'trialing' : 'onboarding',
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
                asaasCustomerId,
                asaasSubscriptionId: null,
              },
              payerReadiness: {
                hasEmail: true,
                emailPreview: ownerEmail,
                name: ownerName,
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
          asaasCustomerId = 'cus_qa_961401';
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

    // 1) Central KÔMA -> Criar loja QA pelo modal oficial
    await page.goto('/super-admin');
    await openSuperAdminNav(page, /^Restaurantes$/i);
    await page.getByRole('button', { name: 'Novo restaurante', exact: true }).first().click();
    const newTenantDialog = page.getByTestId('superadmin-new-tenant-dialog');
    await expect(newTenantDialog).toBeVisible();
    await newTenantDialog.getByLabel(/Nome do restaurante/i).fill('Loja QA Jornada B');
    await newTenantDialog.getByLabel(/Nome do responsável/i).fill('Operador QA');
    await newTenantDialog.getByLabel(/E-mail de acesso/i).fill(provisionalEmail);
    await newTenantDialog.locator('#new-tenant-temp-password').fill('SenhaQA2026!');
    await newTenantDialog.getByRole('radio', { name: /Atendimento presencial/ }).check();
    await newTenantDialog.getByRole('button', { name: 'Criar restaurante', exact: true }).click();
    const createdDialog = page.getByTestId('superadmin-new-tenant-created-dialog');
    await expect(createdDialog).toBeVisible();
    expect(storeCreated).toBe(true);
    await createdDialog.getByRole('button', { name: 'Concluir', exact: true }).click();

    // 2) Cadastrar produto no Caixa como acesso provisório
    // Seed the provisional operator exactly once. The generic helper installs a
    // persistent init script which would overwrite the definitive owner's aliases
    // on every new document after handoff.
    await page.addInitScript(() => {
      if (sessionStorage.getItem('koma_e2e_jornada_b_provisional_seeded')) return;
      if (new URLSearchParams(location.search).get('view') !== 'caixa') return;
      sessionStorage.setItem('koma_e2e_jornada_b_provisional_seeded', '1');
      const token = 'provisional-qa-jwt';
      const user = { id: 'usr-provisorio-961401', nome: 'Operador QA', role: 'admin', restaurante_id: 961401 };
      sessionStorage.setItem('koma_operator_session_caixa', JSON.stringify({ token, user, expiresAt: Date.now() + 30 * 86400000 }));
      sessionStorage.setItem('koma_caixa_token', token);
      sessionStorage.setItem('koma_caixa_id', user.id);
      sessionStorage.setItem('koma_caixa_name', user.nome);
      sessionStorage.setItem('koma_caixa_role', user.role);
      sessionStorage.setItem('koma_active_operational_portal', 'caixa');
      sessionStorage.setItem('koma_active_tab', 'operacao');
      sessionStorage.setItem('koma_active_subtab', 'pedidos');
    });
    await page.goto('/?view=caixa');
    const caixaMenuBtnForCatalog = page.getByRole('button', { name: /Abrir menu principal/i }).first();
    const desktopCardapioBtn = page.getByRole('button', { name: 'Cardápio', exact: true }).first();
    await expect(caixaMenuBtnForCatalog.or(desktopCardapioBtn).first()).toBeVisible({ timeout: 10000 });
    if ((page.viewportSize()?.width ?? 1366) < 768 && (await caixaMenuBtnForCatalog.isVisible().catch(() => false))) {
      await caixaMenuBtnForCatalog.click();
    }
    await page.getByRole('button', { name: 'Cardápio', exact: true }).first().click();
    await page.getByRole('button', { name: 'Novo produto', exact: true }).click();
    const productDialog = page.getByRole('dialog', { name: 'Novo produto' });
    await expect(productDialog).toBeVisible();
    await productDialog.locator('#product-name').fill('Pizza Margherita QA');
    await productDialog.locator('#product-price').fill('4990');
    await productDialog.getByRole('button', { name: 'Criar produto', exact: true }).click();
    await expect.poll(() => products.length > 0).toBe(true);

    // 3) Central KÔMA -> Abrir 360 -> Implantação -> Liberar janela QA -> Executar pedido de teste
    await page.goto('/super-admin');
    await openSuperAdminNav(page, /^Restaurantes$/i);
    const showTestBtn = page.getByRole('button', { name: /^Somente reais/i }).first();
    if (await showTestBtn.isVisible().catch(() => false)) {
      await showTestBtn.click();
    }
    await expect(page.getByText('Loja QA Jornada B').locator('visible=true').first()).toBeVisible();
    await page.getByRole('button', { name: 'Abrir 360°', exact: true }).locator('visible=true').first().click();
    await page.getByRole('button', { name: 'Implantação', exact: true }).click();

    await page.getByRole('button', { name: 'Preparar liberação de teste' }).click();
    await page.getByLabel('Motivo', { exact: true }).fill('QA Jornada B pedidos teste');
    await page.getByRole('button', { name: 'Liberar para testes' }).click();
    await expect(page.getByLabel('Link de homologação QA')).toHaveValue(/qa_token=961401\.qa-demo/);
    await saveEvidence(page, testInfo, 'jornada-b-qa-link');

    // Pedido de teste no cardápio QA
    await page.goto('/c/loja-qa-jornada-b?qa_token=961401.qa-demo');
    await expect(page.getByText('Pizza Margherita QA').first()).toBeVisible();
    const orderResponseStatus = await page.evaluate(async () => {
      const res = await fetch('/cardapio/pedidos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tipo: 'retirada',
          cliente_nome: 'Cliente QA Jornada B',
          itens: [{ produto_id: 'prod-qa-1', quantidade: 1 }],
        }),
      });
      return res.status;
    });
    expect(orderResponseStatus).toBe(201);
    expect(testOrderCount > 0).toBe(true);

    // 4) Preparar oferta + Enviar e-mail (OBRIGATÓRIO, sem isVisible condicional)
    await page.goto('/super-admin');
    await openSuperAdminNav(page, /^Restaurantes$/i);
    const showTestBtn2 = page.getByRole('button', { name: /^Somente reais/i }).first();
    if (await showTestBtn2.isVisible().catch(() => false)) {
      await showTestBtn2.click();
    }
    await page.getByRole('button', { name: 'Abrir 360°', exact: true }).locator('visible=true').first().click();
    await page.getByRole('button', { name: 'Implantação', exact: true }).click();

    await page.getByRole('button', { name: 'Gerar link único de aceite', exact: true }).click();
    await expect(page.getByLabel('Link único de aceite contratual')).toHaveValue(/\/aceitar-contrato\?token=961401\.offer/);
    expect(offerInviteGenerated).toBe(true);

    await page.getByPlaceholder('Nome do responsável').fill(ownerName);
    await page.getByPlaceholder('E-mail autorizado').fill(ownerEmail);
    const sendOfferBtn = page.getByRole('button', { name: /Enviar por e-mail|Reenviar e-mail/i }).first();
    await expect(sendOfferBtn).toBeVisible();
    await sendOfferBtn.click();
    await expect(page.getByText(/Comunicação enfileirada para envio automático por e-mail/i)).toBeVisible();
    expect(offerSentCount > 0).toBe(true);
    expect(offerAllowTestSent).toBe(true);

    // 5) Owner-handoff (entregar ao proprietário e revogar acesso provisório)
    await page.getByRole('button', { name: 'Entregar ao proprietário', exact: true }).click();
    const handoffForm = page.getByTestId('qa-owner-handoff-form');
    await expect(handoffForm).toBeVisible();
    await handoffForm.getByLabel('Nome do proprietário').fill(ownerName);
    await handoffForm.getByLabel('E-mail do proprietário').fill(ownerEmail);
    await handoffForm.getByRole('button', { name: /Confirmar entrega e revogar provisório/i }).click();
    await expect(page.getByText(/Acesso provisório revogado e convite de ativação enviado/i)).toBeVisible();
    expect(handoffCompleted).toBe(true);

    // Confirmar que o token provisório foi revogado (401)
    const provisionalStatus = await page.evaluate(async () => {
      const res = await fetch('/caixa/configuracoes', {
        headers: { Authorization: 'Bearer provisional-qa-jwt' },
      });
      return res.status;
    });
    expect(provisionalStatus).toBe(401);

    // 6) Abrir link de entrega (/ativar) -> definir senha definitiva -> entrar como proprietário
    const activationToken = ['961401', 'handoff-invite'].join('.');
    await page.goto(`/ativar#${['token', activationToken].join('=')}`);
    await expect(page.getByRole('heading', { name: /Ative sua Conta/i })).toBeVisible();
    await page.getByLabel(/E-mail/i).fill(ownerEmail);
    await page.getByLabel(/^Senha|Nova senha/i).first().fill('SenhaDefinitiva2026!');
    await page.getByLabel(/Confirme|Confirmar senha/i).fill('SenhaDefinitiva2026!');
    await page.getByRole('button', { name: /Salvar Senha e Entrar/i }).click();
    await page.waitForURL(/view=caixa/);
    expect(ownerActivated).toBe(true);

    // 7) Visualizar contrato -> aceitar contrato -> sincronizar Asaas -> iniciar trial automaticamente
    await page.goto('/aceitar-contrato?token=961401.offer');
    await expect(page.getByRole('heading', { name: 'Loja QA Jornada B' })).toBeVisible();
    await expect(page.getByText(/Termos e documentos/i)).toBeVisible();
    await page.getByLabel(/Nome completo ou Razão Social/i).fill('Restaurante Jornada B Ltda');
    await page.getByLabel(/CPF ou CNPJ/i).fill('52998224725');
    await page.getByLabel(/^E-mail$/i).fill(ownerEmail);
    await page.getByLabel(/WhatsApp/i).fill('81999990000');
    await page.getByLabel(/Declaro ter poderes/i).check();
    await page.getByRole('button', { name: 'Aceitar contrato e vincular restaurante', exact: true }).click();
    await expect(page.getByText(/KOMA-CTR-961401/)).toBeVisible();
    expect(contractAccepted).toBe(true);
    expect(remindersCanceled).toBe(true);

    // 8) Verificar Caixa & Meu Plano como proprietário de teste
    await page.goto('/?view=caixa');
    await openCashierArea(page, 'account');
    await expect(page.getByRole('heading', { name: /Kôma Pro/i }).first()).toBeVisible();
    const ownerSubPanel = page.getByTestId('subscription-control-panel');
    await expect(ownerSubPanel).toBeVisible();
    await expect(ownerSubPanel).toContainText('KÔMA Pro');
    await expect(ownerSubPanel).toContainText('Você tem 7 dias grátis');
    expect(subscriptionAuthAfterAcceptance).toContain('Bearer owner-definitive-jwt');
    expect(subscriptionAuthAfterAcceptance).not.toContain('Bearer provisional-qa-jwt');

    // 9) Verificar Central (Implantação pós-aceite + lembretes cancelados + Financeiro + Sync Asaas + Fallback 503)
    await page.goto('/super-admin');
    await openSuperAdminNav(page, /^Restaurantes$/i);
    const showTestBtn3 = page.getByRole('button', { name: /^Somente reais/i }).first();
    if (await showTestBtn3.isVisible().catch(() => false)) {
      await showTestBtn3.click();
    }
    await page.getByRole('button', { name: 'Abrir 360°', exact: true }).locator('visible=true').first().click();
    await page.getByRole('button', { name: 'Implantação', exact: true }).click();
    await expect(page.getByText('Contrato aceito')).toBeVisible();
    await expect(page.getByText(/Cliente Asaas vinculado.*cus_qa_961401/)).toBeVisible();

    await openSuperAdminNav(page, /^Financeiro$/i);
    const billingPanel = page.getByTestId('super-admin-billing-v5');
    await expect(billingPanel).toBeVisible();
    const showTestBillingBtn = billingPanel.getByRole('button', { name: /^Somente reais/i }).first();
    if (await showTestBillingBtn.isVisible().catch(() => false)) {
      await showTestBillingBtn.click();
    }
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
