import { expect, test } from '@playwright/test';

test('Super Admin simplificado cria restaurante sem travas e opera plano, módulos em lote, dias, trava e tema', async ({ page }) => {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', msg => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', err => {
    pageErrors.push(err.message);
  });

  const tenants = [
    {
      id: '10',
      name: 'Bistrô Teste QA',
      plan: 'pocket',
      status: 'ACTIVE',
      subdomain: 'bistro-teste-qa',
      onlinePaymentStatus: 'disconnected',
      lastActivity: '2026-12-01T14:00:00Z',
    },
  ];
  let capabilitiesOverrides: Record<string, { enabled: boolean; source: string }> = {};
  let trialState: {
    restaurantId: string;
    restaurantName: string;
    plan: string;
    saasStatus: string;
    trialStatus: 'not_started' | 'active';
    trialStartedAt: string | null;
    trialEndsAt: string | null;
    daysRemaining: number;
  } | null = null;

  let capturedProvisionPayload: Record<string, unknown> | null = null;
  let capturedBatchPayload: { changes: Array<{ capability: string; mode: string }>; reason: string } | null = null;
  let capturedTrialPayload: { action: string; days?: number; reason: string } | null = null;
  let capturedStatusPayload: { status: string; reason: string } | null = null;

  const capabilitySnapshot = () => ({
    restaurantId: '10',
    plan: 'pocket',
    baseline: {
      printing: false,
      kds: false,
      waiter_app: true,
      loyalty: false,
    },
    overrides: capabilitiesOverrides,
    effective: {
      printing: capabilitiesOverrides.printing ? capabilitiesOverrides.printing.enabled : false,
      kds: capabilitiesOverrides.kds ? capabilitiesOverrides.kds.enabled : false,
      waiter_app: capabilitiesOverrides.waiter_app ? capabilitiesOverrides.waiter_app.enabled : true,
      loyalty: capabilitiesOverrides.loyalty ? capabilitiesOverrides.loyalty.enabled : false,
    },
  });

  await page.addInitScript(() => {
    localStorage.setItem('koma_superadmin_theme', 'dark');
    sessionStorage.setItem('koma_super_admin_token', 'e2e-superadmin-token');
  });

  await page.route('**/health/live', route =>
    route.fulfill({ json: { status: 'ok', commit: 'e2e-fast-control', version: 'v2' } }),
  );

  await page.route('**/api/super-admin/**', async route => {
    const req = route.request();
    const method = req.method();
    const path = new URL(req.url()).pathname;

    if (path.endsWith('/integrations/health')) {
      return route.fulfill({ json: { runtime: { environment: 'e2e' } } });
    }
    if (path.endsWith('/restaurantes/id-eligibility')) {
      return route.fulfill({ json: { suggestedId: 11, eligibleIds: [11, 12, 13] } });
    }
    if (path.endsWith('/restaurantes/provisionar') && method === 'POST') {
      capturedProvisionPayload = req.postDataJSON();
      tenants.push({
        id: '11',
        name: String(capturedProvisionPayload?.name || 'Novo Bistro'),
        plan: String(capturedProvisionPayload?.plan || 'pocket'),
        status: 'ACTIVE',
        subdomain: String(capturedProvisionPayload?.subdomain || 'novo-bistro'),
        onlinePaymentStatus: 'disconnected',
        lastActivity: '2026-12-01T15:00:00Z',
      });
      return route.fulfill({
        status: 201,
        json: {
          id: '11',
          idSelectionMode: 'auto',
          name: capturedProvisionPayload?.name,
          subdomain: capturedProvisionPayload?.subdomain,
          plan: capturedProvisionPayload?.plan,
          operationProfile: capturedProvisionPayload?.operation_profile || 'generic',
          status: 'ACTIVE',
          onlinePaymentStatus: 'disconnected',
          commercialTermsStatus: 'not_contracted',
          trial: {
            status: 'pending_setup',
            startedAt: '',
            endsAt: '',
            daysRemaining: 0,
            daysGranted: 0,
          },
          admin: {
            id: '101',
            name: capturedProvisionPayload?.admin_name,
            email: capturedProvisionPayload?.admin_email,
            status: 'active',
          },
          paths: { cashier: '/', publicMenu: `/c/${capturedProvisionPayload?.subdomain}` },
        },
      });
    }
    if (path.endsWith('/restaurantes') && method === 'GET') {
      return route.fulfill({ json: tenants });
    }
    if (path.includes('/contracts')) {
      return route.fulfill({ json: { items: [], pendingCount: 0 } });
    }
    if (path.endsWith('/incidents/attention')) {
      return route.fulfill({
        json: {
          checked_at: '2026-12-01T15:00:00Z',
          items: tenants.map(t => ({
            tenant_id: t.id,
            priority: 'no_attention',
            blockers: [],
            release_state: 'released',
            incident_count: 0,
            incident_sources: [],
            primary_incident: null,
            unavailable_sources: [],
          })),
        },
      });
    }
    if (path.endsWith('/capabilities') && method === 'GET') {
      return route.fulfill({ json: capabilitySnapshot() });
    }
    if (path.endsWith('/capabilities') && method === 'PUT') {
      capturedBatchPayload = req.postDataJSON();
      for (const item of capturedBatchPayload?.changes || []) {
        if (item.mode === 'baseline') delete capabilitiesOverrides[item.capability];
        else capabilitiesOverrides[item.capability] = { enabled: item.mode === 'grant', source: 'manual' };
      }
      return route.fulfill({ json: capabilitySnapshot() });
    }
    if (path.endsWith('/trials') && method === 'GET') {
      return route.fulfill({ json: trialState ? [trialState] : [] });
    }
    if (path.endsWith('/trials/restaurantes/10') && method === 'PUT') {
      capturedTrialPayload = req.postDataJSON();
      trialState = {
        restaurantId: '10',
        restaurantName: 'Bistrô Teste QA',
        plan: 'pocket',
        saasStatus: 'ACTIVE',
        trialStatus: 'active',
        trialStartedAt: '2026-12-01T15:00:00Z',
        trialEndsAt: '2026-12-16T15:00:00Z',
        daysRemaining: Number(capturedTrialPayload?.days || 15),
      };
      return route.fulfill({ json: { message: 'Período grátis iniciado.', trial: trialState } });
    }
    if (path.endsWith('/restaurantes/10/status') && method === 'PUT') {
      capturedStatusPayload = req.postDataJSON();
      tenants[0].status = capturedStatusPayload?.status || 'SUSPENDED';
      return route.fulfill({ json: { ok: true } });
    }
    if (path.endsWith('/billing/restaurants/10/subscription') && method === 'GET') {
      return route.fulfill({
        json: {
          timezone: 'America/Fortaleza',
          restaurant: {
            id: 10,
            name: 'Bistrô Teste QA',
            plan: 'pocket',
            billingMode: 'subscription',
            saasStatus: 'ACTIVE',
          },
          payerReadiness: { hasEmail: true, emailPreview: 'bistro@qa.test', name: 'Bistrô Teste QA', hasTaxId: false },
          contract: null,
          founders: {
            cohortCode: 'founders-2026',
            monthlyPrice: '79.90',
            isBeneficiary: false,
            usedHistoricalSlots: 1,
            activeSlots: 1,
            maxSlots: 15,
            tenantInHistory: false,
          },
          resolvedPrice: {
            amount: '99.90',
            monthlyEquivalent: '99.90',
            billingCycle: 'monthly',
            source: 'catalog',
            planCode: 'pocket',
            planLabel: 'Pocket',
            isFounder: false,
            contractProtocol: null,
          },
          priceConflict: null,
          subscription: {
            status: 'trialing',
            provider: 'asaas',
            billingCycle: 'monthly',
            paymentMethodType: 'pix',
            onboardingCompletedAt: { utc: null, fortalezaDate: null },
            trialStartedAt: { utc: null, fortalezaDate: null },
            trialEndsAt: { utc: null, fortalezaDate: null },
            lastFreeDay: null,
            firstChargeEligibleAt: { utc: null, fortalezaDate: null },
            nextEmissionAt: { utc: null, fortalezaDate: null },
            nextDueAt: { utc: null, fortalezaDate: null },
            currentPeriodStart: { utc: null, fortalezaDate: null },
            currentPeriodEnd: { utc: null, fortalezaDate: null },
            billingDueDay: 15,
            paymentTermDays: 0,
            graceDays: 5,
            graceUntil: { utc: null, fortalezaDate: null },
            delinquencyBlockEnabled: true,
            delinquencyBlockAfterAt: { utc: null, fortalezaDate: null },
            refundedPeriodStart: { utc: null, fortalezaDate: null },
            refundedPeriodEnd: { utc: null, fortalezaDate: null },
            lastPaidAt: { utc: null, fortalezaDate: null },
          },
          workerReadiness: {
            eligible: false,
            reason: 'trial_active',
            meta: {},
          },
          billingSummary: { noticeStatus: 'none', newSalesAllowed: true },
          invoices: [],
          auditLogs: [],
        },
      });
    }
    return route.fulfill({ json: {} });
  });

  // HTTP mocks cover all administrative data; use the same synthetic boundary
  // for the real-time channel, not a live API or filtered console errors.
  // Font CDN availability is unrelated to this administrative behavior test.
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await page.routeWebSocket(/\/ws\/super-admin$/, socket => {
    socket.send(JSON.stringify({ type: 'central_ready' }));
    socket.onMessage(message => {
      if (message === 'ping') socket.send(JSON.stringify({ type: 'pong' }));
    });
  });
  await page.goto('/super-admin');
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'dark');

  // 1. Alternar tema Claro / Escuro
  await page.getByRole('button', { name: 'Mudar para modo claro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'light');
  await page.getByRole('button', { name: 'Mudar para modo escuro' }).click();
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'dark');

  // 2. Criar restaurante rápido em 1 tela com gerador de senha
  await page.getByRole('button', { name: 'Novo restaurante' }).click();
  const createDialog = page.getByTestId('superadmin-new-tenant-dialog');
  await expect(createDialog).toBeVisible();
  await createDialog.getByLabel('Nome do restaurante').fill('Restaurante Sem Travas');
  await createDialog.getByLabel('Nome do responsável').fill('Maria Diniz');
  await createDialog.getByLabel('E-mail de acesso').fill('maria@semtravas.com');
  await createDialog.getByRole('button', { name: 'Gerar senha' }).click();
  await createDialog.getByRole('radio', { name: /Atendimento presencial/ }).check();
    await createDialog.getByRole('button', { name: 'Criar restaurante' }).click();

  await expect(page.getByTestId('superadmin-new-tenant-created-dialog')).toContainText('Restaurante criado em preparação');
  expect(capturedProvisionPayload?.defer_trial).toBe(true);
  expect(String(capturedProvisionPayload?.temporary_password || '').length).toBeGreaterThanOrEqual(8);
  await page.getByTestId('superadmin-new-tenant-created-dialog').getByRole('button', { name: 'Concluir' }).click();

  // 3. Ir para Clientes -> Restaurantes e acionar os 4 poderes direto na linha
  if (page.viewportSize()!.width < 768) {
    await page.getByRole('button', { name: 'Abrir menu lateral' }).click();
  }
  await page.getByRole('button', { name: 'Restaurantes', exact: true }).click();
  const isMobileViewport = (page.viewportSize()?.width ?? 1366) < 768;
  if (isMobileViewport) {
    const mobileCard = page.getByLabel('Lista de restaurantes mobile').locator('article').filter({ hasText: 'Bistrô Teste QA' });
    await expect(mobileCard).toBeVisible();
    await mobileCard.getByRole('button', { name: 'Travar', exact: true }).click();
    const statusDialog = page.getByTestId('superadmin-status-dialog');
    await statusDialog.getByRole('button', { name: 'Inadimplência da assinatura SaaS', exact: true }).click();
    await statusDialog.getByRole('button', { name: 'Confirmar Suspensão' }).click();
    await expect(statusDialog).toHaveCount(0);
    expect(capturedStatusPayload).toEqual({
      status: 'SUSPENDED',
      reason: 'Inadimplência da assinatura SaaS',
    });
    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
    return;
  }
  const row = page.getByRole('table').first().getByRole('row').filter({ hasText: 'Bistrô Teste QA' });
  await expect(row).toBeVisible();

  // Poder 1: Módulos em lote
  await row.getByRole('button', { name: 'Módulos', exact: true }).click();
  const capDialog = page.getByTestId('superadmin-capabilities-dialog');
  await capDialog.getByRole('group', { name: 'Definir Impressão' }).getByRole('button', { name: 'Liberar', exact: true }).click();
  await capDialog.getByRole('group', { name: 'Definir KDS' }).getByRole('button', { name: 'Liberar', exact: true }).click();
  await capDialog.getByRole('button', { name: 'Cortesia comercial' }).click();
  await capDialog.getByRole('button', { name: 'Salvar alterações (2)' }).click();
  await expect(capDialog.getByRole('status').filter({ hasText: 'Alteração salva' })).toBeVisible();
  expect(capturedBatchPayload?.changes).toEqual([
    { capability: 'printing', mode: 'grant' },
    { capability: 'kds', mode: 'grant' },
  ]);
  await capDialog.getByRole('button', { name: 'Fechar', exact: true }).click();

  // Poder 2: Liberar +15 dias
  await row.getByRole('button', { name: '+ Dias', exact: true }).click();
  const trialDialog = page.getByTestId('superadmin-trial-dialog');
  await trialDialog.getByRole('button', { name: '+15 dias', exact: true }).click();
  await trialDialog.getByRole('button', { name: 'Cortesia comercial', exact: true }).click();
  await trialDialog.getByRole('button', { name: 'Liberar +15 dias' }).click();
  await expect(trialDialog.getByRole('status').filter({ hasText: 'Período grátis iniciado' })).toBeVisible();
  expect(capturedTrialPayload).toEqual({
    action: 'start',
    days: 15,
    reason: 'Cortesia comercial',
  });
  await trialDialog.getByRole('button', { name: 'Fechar', exact: true }).click();

  // Poder 3: Travar operação
  await row.getByRole('button', { name: 'Travar', exact: true }).click();
  const statusDialog = page.getByTestId('superadmin-status-dialog');
  await statusDialog.getByRole('button', { name: 'Inadimplência da assinatura SaaS', exact: true }).click();
  await statusDialog.getByRole('button', { name: 'Confirmar Suspensão' }).click();
  await expect(statusDialog).toHaveCount(0);
  expect(capturedStatusPayload).toEqual({
    status: 'SUSPENDED',
    reason: 'Inadimplência da assinatura SaaS',
  });

  // Poder 4: Plano & cobrança direto da lista
  await row.getByRole('button', { name: 'Plano', exact: true }).click();
  const planDialog = page.getByTestId('super-admin-subscription-manager-modal');
  await expect(planDialog).toBeVisible();
  await planDialog.getByRole('button', { name: 'Fechar gerenciador de assinatura' }).click();

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});
