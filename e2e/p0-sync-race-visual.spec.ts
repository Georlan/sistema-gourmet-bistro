import { expect, test, type Page } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const EVIDENCE_DIR = process.env.P0_SYNC_EVIDENCE_DIR || '';

function saveShotPath(name: string): string | null {
  if (!EVIDENCE_DIR) return null;
  fs.mkdirSync(EVIDENCE_DIR, { recursive: true });
  return path.join(EVIDENCE_DIR, `${name}.png`);
}

async function applyTheme(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((t) => {
    document.documentElement.dataset.theme = t;
    document.documentElement.classList.toggle('dark', t === 'dark');
    try {
      window.localStorage.setItem('koma_theme', t);
      window.localStorage.setItem('theme', t);
    } catch {
      /* ignore */
    }
  }, theme);
}

test('SubscriptionControl + KomaBillingNotice: out-of-order HTTP, clique duplo, visibilitychange e ausência de R$ 0,00', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);

  let allowFresh = false;
  let chargePostCount = 0;
  const invoiceId = 'inv-p0-race-1';
  let releaseFirstSub!: () => void;
  const firstSubGate = new Promise<void>(resolve => {
    releaseFirstSub = resolve;
  });

  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({
      json: {
        status: 'due_soon',
        open_total: '0.00',
        due_at: '2026-12-30T02:59:59+00:00',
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

  await page.route('**/api/subscription', async route => {
    if (!allowFresh) {
      await firstSubGate;
      return route.fulfill({
        json: {
          subscription: {
            status: 'past_due',
            provider: 'asaas',
            billingCycle: 'monthly',
            paymentMethodType: 'pix',
            paidUntil: '2026-11-30T02:59:59+00:00',
            trialEndsAt: null,
            trialStartsAfterSetup: false,
            canCancel: true,
            planLabel: 'PLANO ANTIGO STALE',
            expectedAmount: '0.00',
            isFounder: false,
          },
        },
      });
    }
    return route.fulfill({
      json: {
        subscription: {
          status: 'active',
          provider: 'asaas',
          billingCycle: 'monthly',
          paymentMethodType: 'pix',
          paidUntil: '2026-12-30T02:59:59+00:00',
          trialEndsAt: null,
          trialStartsAfterSetup: false,
          canCancel: true,
          planLabel: 'KÔMA Founders',
          expectedAmount: '79.90',
          isFounder: true,
          // A current subscription can have a pending invoice for its next cycle.
          // Without it, the correct post-payment action is “Próxima cobrança”.
          paymentState: 'pending',
          currentInvoice: {
            id: invoiceId,
            period: '2026-12',
            status: 'open',
            provider: 'asaas',
            amount: '79.90',
            dueAt: '2026-12-30T02:59:59+00:00',
          },
        },
      },
    });
  });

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

  let releaseCharge!: () => void;
  const chargeGate = new Promise<void>(resolve => {
    releaseCharge = resolve;
  });

  await page.route('**/api/subscription/asaas/charge', async route => {
    chargePostCount += 1;
    await chargeGate;
    return route.fulfill({
      json: {
        invoiceId,
        status: 'pending',
        provider: 'asaas',
        hostedInvoiceUrl: 'https://sandbox.asaas.com/i/pay_p0_race_1',
        amount: '79.90',
        qrCode: '00020126580014BR.GOV.BCB.PIX0136p0-race-test',
      },
    });
  });

  await page.goto('/?view=caixa');
  await expect(page.getByTestId('koma-billing-notice')).toBeVisible();
  await expect(page.getByTestId('koma-billing-notice')).not.toContainText('R$ 0,00');

  if (page.viewportSize()!.width < 1024) await page.getByTestId('koma-mobile-billing-button').click();
  await page.getByTestId('koma-billing-notice').getByRole('button', { name: /Ir para Meu Plano|Meu Plano/i }).click();
  await expect(page.getByTestId('subscription-control-loading')).toBeVisible();

  // Trigger a second load (visibilitychange) BEFORE the first slow load finishes!
  allowFresh = true;
  await page.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  await expect(page.getByTestId('subscription-control-panel')).toBeVisible();
  await expect(page.getByTestId('subscription-control-panel')).toContainText('KÔMA Founders');
  await expect(page.getByTestId('subscription-control-panel')).toContainText('79,90');

  // Now resolve the stale first request and ensure it does NOT overwrite the newer confirmed state!
  releaseFirstSub();
  await page.waitForTimeout(200);
  await expect(page.getByTestId('subscription-control-panel')).toContainText('KÔMA Founders');
  await expect(page.getByTestId('subscription-control-panel')).not.toContainText('PLANO ANTIGO STALE');
  await expect(page.getByTestId('subscription-control-panel')).not.toContainText('R$ 0,00');

  // Wait for the first POST, held by chargeGate, before simulating another click.
  const payBtn = page.getByTestId('subscription-pay-or-view-btn');
  await expect(payBtn).toHaveAccessibleName('Ver ou pagar cobrança');
  await payBtn.click();
  await expect.poll(() => chargePostCount).toBe(1);
  await expect(payBtn).toBeDisabled();
  await expect(payBtn).toHaveAccessibleName('Gerando cobrança…');
  await payBtn.dispatchEvent('click');
  releaseCharge();
  await expect(page.getByLabel('Pix Copia e Cola')).toBeVisible();
  expect(chargePostCount).toBe(1);
});

test('SuperAdmin 360 + Modal Assinatura: troca rápida de restaurante (out-of-order), preservação de campos não salvos e clique duplo', async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem('koma_super_admin_token', 'e2e-token'));

  let releaseTenant7!: () => void;
  const tenant7Gate = new Promise<void>(resolve => {
    releaseTenant7 = resolve;
  });
  let releasePreview!: () => void;
  const previewGate = new Promise<void>(resolve => {
    releasePreview = resolve;
  });
  let previewCalls = 0;
  let subDetailCalls = 0;

  await page.route('**/health/live', route => route.fulfill({ json: { status: 'ok' } }));
  await page.route('**/api/super-admin/**', async route => {
    const url = new URL(route.request().url());
    const pathname = url.pathname;

    if (pathname.endsWith('/restaurantes')) {
      return route.fulfill({
        json: [
          { id: '7', name: 'Espetaria QA 7', status: 'ACTIVE', plan: 'pro', lastActivity: '2026-12-06T12:00:00Z' },
          { id: '8', name: 'Koma QA 8', status: 'ACTIVE', plan: 'premium', lastActivity: '2026-12-06T12:00:00Z' },
        ],
      });
    }
    if (pathname.endsWith('/contracts')) return route.fulfill({ json: { items: [], pendingCount: 0 } });
    if (pathname.endsWith('/incidents/attention')) return route.fulfill({ json: { checked_at: '2026-12-06T12:00:00Z', items: [] } });
    if (pathname.endsWith('/trials')) {
      return route.fulfill({
        json: [
          { restaurantId: '7', trialStatus: 'active', daysRemaining: 7, trialEndsAt: '2026-12-15T00:00:00Z' },
          { restaurantId: '8', trialStatus: 'ended', daysRemaining: 0, trialEndsAt: '2026-11-30T00:00:00Z' },
        ],
      });
    }
    if (pathname.endsWith('/onboarding/restaurantes/7/release')) {
      await tenant7Gate;
      return route.fulfill({
        json: {
          restaurant: { operationProfile: 'espetaria-lenta-7' },
          subscription: null,
          steps: { profile: true, hours: true, catalog: true, operations: true },
          counts: { activeProducts: 12, tables: 5 },
          onboarding: { mode: 'administrative', operationReleased: true, requiresKomaRelease: false },
          readiness: { configurationComplete: true, trialStarted: true, operationReleased: true, blockers: [] },
          readyForRelease: true,
          trialStarted: true,
        },
      });
    }
    if (pathname.endsWith('/onboarding/restaurantes/8/release')) {
      return route.fulfill({
        json: {
          restaurant: { operationProfile: 'hamburgueria-rapida-8' },
          subscription: null,
          steps: { profile: true, hours: true, catalog: false, operations: true },
          counts: { activeProducts: 0, tables: 0 },
          onboarding: { mode: 'administrative', operationReleased: false, requiresKomaRelease: true },
          readiness: { configurationComplete: false, trialStarted: false, operationReleased: false, blockers: ['catalog'] },
          readyForRelease: false,
          trialStarted: false,
        },
      });
    }
    if (pathname.endsWith('/contracts/offer-status/7')) {
      await tenant7Gate;
      return route.fulfill({
        json: {
          offerStatus: 'invite_sent',
          asaasSyncStatus: 'not_applicable',
          recipientEmail: 'espetaria7@teste.com',
          recipientName: 'Dono 7',
        },
      });
    }
    if (pathname.endsWith('/contracts/offer-status/8')) {
      return route.fulfill({
        json: {
          offerStatus: 'awaiting_acceptance',
          asaasSyncStatus: 'not_applicable',
          recipientEmail: 'koma8@teste.com',
          recipientName: 'Dono 8',
        },
      });
    }
    if (pathname.includes('/access/restaurantes/')) {
      return route.fulfill({ json: { totalUsers: 1, activeUsers: 1, inactiveUsers: 0, pendingUsers: 0, activeAdmins: 1, users: [], diagnostics: [] } });
    }
    if (pathname.endsWith('/capabilities')) {
      return route.fulfill({ json: { effective: { printing: false }, baseline: {}, overrides: {}, plan: 'premium' } });
    }
    if (pathname.endsWith('/print-status')) {
      return route.fulfill({ json: { status: 'not_configured', configured: false, agent_id: null, queue: { pending: 0, claimed: 0, failed: 0 } } });
    }
    if (pathname.endsWith('/issues')) return route.fulfill({ json: [] });
    if (pathname.endsWith('/analytics')) {
      return route.fulfill({ json: { posthog: { project_id: '1', operational_dashboard_url: 'https://example.com/d', events_url: 'https://example.com/e' } } });
    }
    if (pathname.endsWith('/incidents')) return route.fulfill({ json: [] });
    if (pathname.endsWith('/billing/restaurants/8/subscription')) {
      subDetailCalls += 1;
      return route.fulfill({
        json: {
          timezone: 'America/Fortaleza',
          restaurant: { id: 8, name: 'Koma QA 8', plan: 'premium', billingMode: 'saas', saasStatus: 'active' },
          payerReadiness: { hasEmail: true, emailPreview: 'koma8@teste.com', name: 'Koma QA 8', hasTaxId: true, taxIdMasked: '***.111.***-**' },
          contract: null,
          founders: { cohortCode: 'founders_2026', monthlyPrice: '79.90', isBeneficiary: false, usedHistoricalSlots: 1, activeSlots: 1, maxSlots: 20, tenantInHistory: false },
          resolvedPrice: { amount: '149.90', monthlyEquivalent: '149.90', billingCycle: 'monthly', source: 'catalog', planCode: 'premium', planLabel: 'Premium', isFounder: false },
          subscription: {
            status: 'active',
            provider: 'asaas',
            billingCycle: 'monthly',
            paymentMethodType: 'pix',
            onboardingCompletedAt: { utc: null, fortalezaDate: null },
            trialStartedAt: { utc: null, fortalezaDate: null },
            trialEndsAt: { utc: null, fortalezaDate: null },
            firstChargeEligibleAt: { utc: null, fortalezaDate: null },
            nextEmissionAt: { utc: null, fortalezaDate: null },
            nextDueAt: { utc: '2026-12-30T03:00:00Z', fortalezaDate: '2026-12-30' },
            currentPeriodStart: { utc: null, fortalezaDate: null },
            currentPeriodEnd: { utc: null, fortalezaDate: null },
            paymentTermDays: 5,
            graceDays: 5,
            graceUntil: { utc: null, fortalezaDate: null },
            refundedPeriodStart: { utc: null, fortalezaDate: null },
            refundedPeriodEnd: { utc: null, fortalezaDate: null },
          },
          workerReadiness: { eligible: true, reason: 'ready' },
          invoices: [],
          auditLogs: [],
        },
      });
    }
    if (pathname.endsWith('/billing/restaurants/8/subscription/preview')) {
      previewCalls += 1;
      await previewGate;
      return route.fulfill({
        json: {
          mode: 'preview',
          applied: false,
          canApply: true,
          divergences: [],
          warnings: [],
          after: {
            expectedAmount: '79.90',
            dueDateChanged: false,
            invoiceSyncActions: [],
            subscription: {
              status: 'active',
              provider: 'asaas',
              billingCycle: 'monthly',
              paymentMethodType: 'pix',
              firstChargeEligibleAt: { utc: null, fortalezaDate: null },
              nextEmissionAt: { utc: null, fortalezaDate: null },
              nextDueAt: { utc: '2026-12-30T03:00:00Z', fortalezaDate: '2026-12-30' },
              graceDays: 5,
            },
          },
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/super-admin');
  if (page.viewportSize()!.width < 768) {
    await page.getByRole('button', { name: 'Abrir menu lateral' }).click();
  }
  await page.getByRole('button', { name: 'Restaurantes', exact: true }).click();

  // Open Restaurant 7 (slow), immediately go back, open Restaurant 8 (fast)
  const openBtns = page.getByRole('button', { name: 'Abrir 360°', exact: true });
  await openBtns.nth(0).click();
  await expect(page.getByRole('heading', { name: 'Espetaria QA 7', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Voltar para restaurantes' }).click();
  await openBtns.nth(1).click();
  await expect(page.getByRole('heading', { name: 'Koma QA 8', exact: true })).toBeVisible();
  await expect(page.getByText('hamburgueria-rapida-8', { exact: true })).toBeVisible();

  // Release stale Restaurant 7 responses AFTER Restaurant 8 is loaded
  releaseTenant7();
  await page.waitForTimeout(200);
  await expect(page.getByText('hamburgueria-rapida-8', { exact: true })).toBeVisible();
  await expect(page.getByText('espetaria-lenta-7')).toHaveCount(0);

  // Open Subscription Manager modal for Restaurant 8
  await page.getByRole('button', { name: 'Plano & Cobrança' }).click();
  const modal = page.getByTestId('super-admin-subscription-manager-modal');
  await expect(modal).toBeVisible();
  await expect(modal).toContainText('149,90');

  // Edit a field (unsaved admin change), then trigger reload -> must preserve unsaved edit!
  const graceInput = modal.getByLabel('Carência após vencimento (dias)');
  await graceInput.fill('12');
  await modal.getByRole('button', { name: 'Recarregar' }).click();
  await expect(modal.getByText('Alterações não salvas foram preservadas durante a atualização.')).toBeVisible();
  await expect(graceInput).toHaveValue('12');
  expect(subDetailCalls).toBeGreaterThanOrEqual(2);

  // Double-click guard on Pré-visualizar impacto while first POST is in flight
  const previewBtn = modal.getByRole('button', { name: 'Pré-visualizar impacto' });
  await previewBtn.click();
  await previewBtn.dispatchEvent('click');
  releasePreview();
  await expect(modal.getByTestId('subscription-preview-box')).toBeVisible();
  expect(previewCalls).toBe(1);

  const modalShot = saveShotPath('superadmin-subscription-modal-preserved-draft');
  if (modalShot && (page.viewportSize()?.width ?? 1366) >= 1200) {
    await page.screenshot({ path: modalShot, fullPage: false });
  }
});

const MATRIX_WIDTHS = [320, 360, 390, 430, 1366] as const;
const THEMES = ['light', 'dark'] as const;

test('Matriz responsiva (320/360/390/430/1366px) e temas claro/escuro sem overflow horizontal', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);

  await page.route('**/payments/direct-pix/billing-status', route =>
    route.fulfill({
      json: {
        status: 'due_soon',
        open_total: '79.90',
        due_at: '2026-12-30T02:59:59+00:00',
        new_sales_allowed: true,
        invoice_id: null,
        can_manage_billing: true,
        plan_label: 'KÔMA Founders',
        expected_amount: '79.90',
        is_founder: true,
        payment_provider: 'asaas',
        payment_state: 'none',
        contract_acceptance_pending: true,
      },
    }),
  );

  await page.route('**/api/subscription', route =>
    route.fulfill({
      json: {
        subscription: {
          status: 'trialing',
          provider: 'asaas',
          billingCycle: 'monthly',
          paymentMethodType: 'pix',
          paidUntil: '2026-12-30T02:59:59+00:00',
          trialEndsAt: '2026-12-30T02:59:59+00:00',
          trialStartsAfterSetup: false,
          canCancel: true,
          planLabel: 'KÔMA Founders',
          expectedAmount: '79.90',
          isFounder: true,
        },
        pendingContractOffer: {
          required: true,
          plan: 'founders',
          planLabel: 'KÔMA Founders',
          billingCycle: 'mensal',
          expectedAmount: '79.90',
          isFounder: true,
          trialEnded: false,
          trialDays: 7,
          billingDueDay: 30,
          canAccept: true,
          prefill: { restaurantName: 'QA Matrix' },
        },
      },
    }),
  );

  await page.route('**/api/subscription/access-policy', route =>
    route.fulfill({
      json: {
        delinquency: { restricted: false, restricted_scopes: [], preserved_scopes: [] },
      },
    }),
  );

  await page.goto('/?view=caixa');
  await expect(page.getByTestId('koma-billing-notice')).toBeVisible();
  if (page.viewportSize()!.width < 1024) {
    await page.getByRole('button', { name: 'Contrato e mensalidade' }).click();
  }
  await page.getByTestId('koma-billing-notice').getByRole('button', { name: /Revisar contrato/i }).click();
  await expect(page.getByTestId('subscription-control-panel')).toBeVisible();

  for (const width of MATRIX_WIDTHS) {
    await page.setViewportSize({ width, height: 844 });
    for (const theme of THEMES) {
      await applyTheme(page, theme);
      await page.waitForTimeout(80);
      const metrics = await page.evaluate(() => ({
        scrollWidth: document.documentElement.scrollWidth,
        innerWidth: window.innerWidth,
      }));
      expect(
        metrics.scrollWidth,
        `Horizontal overflow at ${width}px (${theme}): scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
      ).toBeLessThanOrEqual(metrics.innerWidth + 1);

      if ((width === 320 || width === 360 || width === 1366) && (theme === 'dark' || width === 360)) {
        const shot = saveShotPath(`meu-plano-${width}px-${theme}`);
        if (shot) await page.screenshot({ path: shot, fullPage: false });
      }
    }
  }
});
