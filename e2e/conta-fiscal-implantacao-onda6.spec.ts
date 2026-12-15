import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function openAuthenticatedCashier(page: Page, options: { qaPreviews?: boolean; theme?: 'light' | 'dark' } = {}) {
  const consoleErrors: string[] = [];
  const pageErrors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error' && !msg.text().includes('ws://127.0.0.1:8000/ws/')) {
      consoleErrors.push(msg.text());
    }
  });
  page.on('pageerror', (err) => pageErrors.push(String(err)));

  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript((theme: string) => {
    localStorage.setItem('@koma:theme', theme);
    sessionStorage.setItem('koma_caixa_role', 'admin');
  }, options.theme ?? 'light');

  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ contentType: 'text/css', body: '' }),
  );
  await page.routeWebSocket(/\/ws\//, (socket) => socket.onMessage(() => {}));

  await page.route('**/api/subscription', (route) =>
    route.fulfill({
      json: {
        subscription: {
          status: 'active',
          provider: 'asaas',
          billingCycle: 'monthly',
          paymentMethodType: 'pix',
          paidUntil: '2026-12-30T02:59:59+00:00',
          trialEndsAt: null,
          graceDays: 5,
          nextDueAt: '2026-12-30T02:59:59+00:00',
          canCancel: true,
          planLabel: 'Kôma Pro',
          expectedAmount: '179.90',
          isFounder: false,
          hasPayerTaxId: true,
          paymentState: 'confirmed',
          currentInvoice: {
            id: 'inv-e2e-onda6',
            period: '2026-12',
            status: 'paid',
            amount: '179.90',
            paidAt: '2026-12-01T12:00:00+00:00',
            operatorStatus: 'pago',
          },
        },
        pendingContractOffer: null,
      },
    }),
  );
  await page.route('**/api/subscription/access-policy', (route) =>
    route.fulfill({
      json: { delinquency: { restricted: false, restricted_scopes: [], preserved_scopes: [] } },
    }),
  );
  await page.route('**/payments/direct-pix/billing-status', (route) =>
    route.fulfill({
      json: {
        status: 'current',
        open_total: null,
        due_at: '2026-12-30T02:59:59+00:00',
        new_sales_allowed: true,
        invoice_id: null,
        can_manage_billing: true,
        plan_label: 'Kôma Pro',
        expected_amount: '179.90',
        is_founder: false,
        payment_provider: 'asaas',
        payment_state: 'none',
        contract_acceptance_pending: false,
      },
    }),
  );
  await page.route('**/api/onboarding/fiscal/profile', (route) =>
    route.fulfill({
      json: {
        id: 99001,
        status: 'draft',
        enabled: false,
        environment: 'homologacao',
        series: 1,
        cnpj: '11222333000181',
        inscricaoEstadual: '123456789',
        razaoSocial: 'Restaurante E2E Ltda',
        crt: '1',
        cnaePrincipal: '5611201',
        municipioCodigoIbge: '2304400',
        enderecoFiscal: { cep: '60000000', logradouro: 'Rua E2E', numero: '10', bairro: 'Centro' },
        certificateConfigured: false,
        cscConfigured: false,
      },
    }),
  );
  await page.route('**/api/onboarding/fiscal/municipalities?*', (route) =>
    route.fulfill({ json: { items: [{ code: '2304400', name: 'Fortaleza', uf: 'CE' }] } }),
  );
  await page.route('**/api/onboarding/fiscal/preflight?*', (route) =>
    route.fulfill({
      json: {
        ready: false,
        mode: 'foundation',
        profileReady: false,
        referencesReady: false,
        issues: [
          { code: 'missing_certificate', message: 'Envie o certificado A1 e o código CSC.', severity: 'blocking' },
          { code: 'rtc_pending', message: 'Calculadora RTC local em atualização pela equipe KÔMA.', severity: 'blocking', sourceKey: 'rfb-rtc-calculator-local' },
        ],
        warnings: [],
        references: [],
        complianceBaseline: [],
      },
    }),
  );
  await page.route('**/api/onboarding/status', (route) =>
    route.fulfill({
      json: {
        restaurant: { id: 99001, name: 'Restaurante E2E', slug: 'restaurante-e2e', plan: 'pro', operationProfile: 'generic' },
        progress: { completed: 3, total: 4, percent: 75 },
        steps: { profile: true, hours: true, catalog: false, operations: true, mercadoPago: false, firstOrder: false },
        operations: { orderTypes: ['retirada', 'delivery'], blockers: [] },
        counts: { tables: 10, activeProducts: 0, categories: 2 },
        trial: { status: 'setup', daysRemaining: 7 },
        readiness: { configurationComplete: false, operationReleased: false, readyToOperate: false, trialStarted: false },
        onboarding: { mode: 'commercial', releaseState: 'configuring', operationReleased: false, contractLinked: true, provisionalPreparation: false },
        catalogAssistance: null,
      },
    }),
  );
  await page.route('**/api/support/diagnostics*', (route) =>
    route.fulfill({ json: { summary_status: 'ok', issues: [] } }),
  );

  const suffix = options.qaPreviews ? '&qa_previews=1' : '';
  await page.goto(`/?view=caixa&pagbank=cancelled${suffix}`);
  return { consoleErrors, pageErrors };
}

async function openSidebarItem(page: Page, label: string) {
  if ((page.viewportSize()?.width ?? 1366) < 1024) {
    await page.locator('#btn-mobile-caixa-sidebar-open').click();
  }
  await page.locator('.cashier-sidebar:visible').getByRole('button', { name: label, exact: true }).click();
}

test('B6/B10/B13/B14: consolida módulos, separa Fiscal vs SaaS, organiza implantação/ajuda e mantém prévias QA desligadas por padrão', async ({ page }) => {
  const { consoleErrors, pageErrors } = await openAuthenticatedCashier(page, { qaPreviews: false, theme: 'light' });

  // 1. Conta & assinatura (B6)
  await openSidebarItem(page, 'Conta & assinatura');
  await expect(page.getByRole('region', { name: 'Recursos e módulos da conta' })).toBeVisible();
  await expect(page.getByText('Permissões autorizadas pelo servidor')).toBeVisible();
  await expect(page.getByText(/Módulos ativos na loja/)).toBeVisible();
  await expect(page.getByText('Faturamento SaaS do KÔMA ≠ Fiscal do restaurante')).toBeVisible();

  await page.getByText(/Adicionais especializados/).click();
  await expect(page.getByRole('heading', { name: 'Módulos adicionais do sistema' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Dispositivos e terminais' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Totem de autoatendimento' })).toBeVisible();

  // Flag de prévias QA desligada por padrão (simulação de produção)
  await expect(page.locator('[data-testid="qa-feature-previews"]')).toHaveCount(0);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  // 2. Navegação direta para Fiscal (B10)
  await page.getByRole('button', { name: 'Abrir Fiscal do restaurante' }).click();
  await expect(page.getByRole('heading', { name: 'Configuração fiscal', exact: true })).toBeVisible();
  await expect(page.getByRole('region', { name: 'Separação entre fiscal do restaurante e faturamento SaaS' })).toBeVisible();
  await expect(page.getByText('1 do restaurante · 1 do sistema')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Ver preparação dos produtos' })).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  // 3. Implantação inicial, migração e ajuda (B13/B14)
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Implantação inicial', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Implantação inicial', exact: true })).toBeVisible();
  await expect(page.getByText('3 de 4 essenciais concluídos')).toBeVisible();
  await expect(page.getByText('2. Importação de cardápio e migração assistida')).toBeVisible();
  await expect(page.getByLabel('Arquivo do cardápio para implantação assistida')).toBeAttached();
  await expect(page.locator('[data-testid="qa-feature-previews"]')).toHaveCount(0);

  await page.getByRole('region', { name: 'Ajuda operacional na implantação' }).getByRole('button', { name: 'Abrir ajuda e feedback' }).click();
  const supportDialog = page.getByRole('dialog', { name: /Ajuda e feedback/i });
  await expect(supportDialog).toBeVisible();
  await expect(supportDialog.getByRole('button', { name: 'Implantação / Migração' })).toBeVisible();
  await expect(supportDialog.getByRole('button', { name: 'Fiscal (NFC-e)' })).toBeVisible();
  await expect(supportDialog.getByRole('button', { name: 'Conta & assinatura' })).toBeVisible();

  expect(consoleErrors).toEqual([]);
  expect(pageErrors).toEqual([]);
});

test('Prévias QA (opt-in local): navega em Totem/tablet, Balança/peso e Rodízio com estado honesto e zero escrita', async ({ page }) => {
  const writes: string[] = [];
  page.on('request', (req) => {
    if (req.method() !== 'GET' && !req.url().includes('/ws/')) {
      writes.push(`${req.method()} ${req.url()}`);
    }
  });

  await openAuthenticatedCashier(page, { qaPreviews: true, theme: 'dark' });
  await openSidebarItem(page, 'Conta & assinatura');

  const qaPanel = page.locator('[data-testid="qa-feature-previews"]');
  await expect(qaPanel).toBeVisible();
  await expect(qaPanel).toContainText('Prévia QA · depende de homologação');

  await qaPanel.getByRole('tab', { name: /Balança & Prato por peso/ }).click();
  await expect(qaPanel.getByText(/Leitura líquida/)).toBeVisible();

  await qaPanel.getByRole('tab', { name: /Rodízio & Buffet por pessoa/ }).click();
  await qaPanel.getByRole('button', { name: 'Aumentar rodízio inteira' }).click();
  await expect(qaPanel.getByText(/Composição simulada da mesa:/)).toBeVisible();

  await qaPanel.getByRole('tab', { name: /Totem & Tablet de autoatendimento/ }).click();
  await qaPanel.getByRole('button', { name: /Executivo grelhado/ }).click();
  await expect(qaPanel.getByText(/Item selecionado na prévia: Executivo grelhado/)).toBeVisible();

  // Zero botão que pareça salvar, cobrar ou prometer data
  await expect(qaPanel.getByRole('button', { name: /^(Salvar|Contratar|Ativar|Cobrar|Pagar|Confirmar)/i })).toHaveCount(0);
  expect(writes).toEqual([]);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});

test('Implantação inicial bloqueia CatalogAssistanceUpload até confirmar /api/onboarding/status e recupera após falha', async ({ page }) => {
  await openAuthenticatedCashier(page, { qaPreviews: false, theme: 'light' });

  let failOnboarding = true;
  await page.unroute('**/api/onboarding/status');
  await page.route('**/api/onboarding/status', (route) => {
    if (failOnboarding) {
      return route.fulfill({ status: 503, json: { detail: 'Indisponível' } });
    }
    return route.fulfill({
      json: {
        restaurant: { id: 99001, name: 'Restaurante E2E', slug: 'restaurante-e2e', plan: 'pro', operationProfile: 'generic' },
        progress: { completed: 3, total: 4, percent: 75 },
        steps: { profile: true, hours: true, catalog: false, operations: true, mercadoPago: false, firstOrder: false },
        operations: { orderTypes: ['retirada', 'delivery'], blockers: [] },
        counts: { tables: 10, activeProducts: 0, categories: 2 },
        trial: { status: 'setup', daysRemaining: 7 },
        readiness: { configurationComplete: false, operationReleased: false, readyToOperate: false, trialStarted: false },
        onboarding: { mode: 'commercial', releaseState: 'configuring', operationReleased: false, contractLinked: true, provisionalPreparation: false },
        catalogAssistance: {
          id: 'assist-99001',
          filename: 'cardapio-existente.pdf',
          contentType: 'application/pdf',
          fileSize: 12345,
          status: 'pending',
          createdAt: '2026-12-15T12:00:00Z',
          updatedAt: '2026-12-15T12:00:00Z',
        },
      },
    });
  });

  await openSidebarItem(page, 'Configurações');
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Implantação inicial', exact: true }).click();

  await expect(page.getByTestId('catalog-assistance-unavailable')).toBeVisible();
  await expect(page.getByLabel('Arquivo do cardápio para implantação assistida')).toHaveCount(0);

  failOnboarding = false;
  await page.getByTestId('catalog-assistance-unavailable').getByRole('button', { name: 'Tentar novamente' }).click();

  await expect(page.getByText('cardapio-existente.pdf')).toBeVisible();
  await expect(page.getByText('Cardápio recebido ✓')).toBeVisible();
});
