import { expect, test, type Page, type TestInfo } from '@playwright/test';
import fs from 'node:fs';
import path from 'node:path';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';
import { contractLegalBundle } from '../src/legal/legalEvidence';
import { LEGAL_VERSION } from '../src/legal/legalContent';

function evidencePath(testInfo: TestInfo, name: string) {
  const customDir = process.env.CONTRACT_UI_EVIDENCE_DIR;
  if (customDir) {
    fs.mkdirSync(customDir, { recursive: true });
    return path.join(customDir, `${name}-${testInfo.project.name}.png`);
  }
  return testInfo.outputPath(`${name}-${testInfo.project.name}.png`);
}

async function setTheme(page: Page, theme: 'light' | 'dark') {
  await page.addInitScript((t) => {
    window.localStorage.setItem('@koma:theme', t);
  }, theme);
}

async function applyThemeRuntime(page: Page, theme: 'light' | 'dark') {
  await page.evaluate((t) => {
    window.localStorage.setItem('@koma:theme', t);
    document.documentElement.setAttribute('data-koma-theme', t);
    window.dispatchEvent(new Event('koma_theme_changed'));
  }, theme);
  await page.waitForTimeout(250);
}

function isExpectedMockWsError(text: string): boolean {
  return text.includes('ws://127.0.0.1:8000/ws/');
}

test.describe('Interface contratual — bundle jurídico real v' + LEGAL_VERSION, () => {
  test.beforeEach(async ({ page }) => {
    // Os fluxos de aceite e segunda via não dependem do CDN de fontes.
    // Mantenha a suíte determinística quando o executor estiver offline.
    await page.route('https://fonts.googleapis.com/**', (route) =>
      route.fulfill({ contentType: 'text/css', body: '' }),
    );
  });

  test('Aviso global -> Revisar contrato -> abrir/fechar 4 documentos reais -> fechar/reabrir + medições (claro e escuro)', async ({ page }, testInfo) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !isExpectedMockWsError(msg.text())) consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await setTheme(page, 'dark');
    await mockCashierBackend(page);
    await seedCashierSession(page);

    await page.route('**/payments/direct-pix/billing-status', (route) =>
      route.fulfill({
        json: {
          status: 'current',
          open_total: null,
          due_at: '2026-12-30T02:59:59+00:00',
          new_sales_allowed: true,
          invoice_id: null,
          can_manage_billing: true,
          plan_label: 'KÔMA Pro',
          expected_amount: '149.90',
          is_founder: false,
          payment_provider: 'asaas',
          payment_state: 'none',
          contract_acceptance_pending: true,
        },
      }),
    );

    await page.route('**/api/subscription', (route) =>
      route.fulfill({
        json: {
          subscription: {
            status: 'onboarding',
            provider: 'asaas',
            billingCycle: 'monthly',
            paymentMethodType: 'pix',
            paidUntil: null,
            trialEndsAt: null,
            trialStartsAfterSetup: true,
            canCancel: true,
            planLabel: 'KÔMA Pro',
            expectedAmount: '149.90',
            isFounder: false,
          },
          pendingContractOffer: {
            required: true,
            plan: 'pro',
            planLabel: 'KÔMA Pro',
            billingCycle: 'mensal',
            expectedAmount: '149.90',
            isFounder: false,
            trialEnded: false,
            trialDays: 7,
            billingDueDay: 15,
            canAccept: true,
            prefill: {
              restaurantName: 'Espetaria QA (ID 7)',
              contractingPartyName: 'Responsável QA',
              representativeName: 'Responsável QA',
              email: 'qa@komafood.com.br',
              phone: '81999990000',
            },
          },
        },
      }),
    );

    await page.route('**/api/subscription/access-policy', (route) =>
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

    await page.goto('/?view=caixa');

    // 1. The responsive control must open the same existing review path.
    const notice = page.getByTestId('koma-billing-notice');
    const compact = page.getByTestId('koma-mobile-contract-button');
    const mobile = page.viewportSize()!.width < 1024;
    if (mobile) {
      await expect(notice.locator('.cashier-billing-notice__details')).toBeHidden();
      await expect(compact).toBeVisible({ timeout: 15_000 });
      await expect(compact).toHaveAccessibleName('Revisar contrato');
    } else {
      await expect(compact).toBeHidden();
      await expect(notice).toBeVisible({ timeout: 15_000 });
      await expect(notice).toContainText('Seu contrato está disponível.');
    }
    const reviewAction = mobile ? compact : notice.getByRole('button', { name: 'Revisar contrato' });
    await page.screenshot({ path: evidencePath(testInfo, '01-aviso-global-dark'), fullPage: false });

    if (mobile) {
      await reviewAction.focus();
      await expect(reviewAction).toBeFocused();
      await expect(reviewAction).toHaveCSS('outline-style', 'solid');
      await page.keyboard.press('Enter');
      await expect(page.locator('.cashier-content')).toBeFocused();
    } else {
      await reviewAction.click();
    }
    const offerCard = page.getByTestId('pending-contract-offer-card');
    await expect(offerCard).toBeVisible({ timeout: 15_000 });
    const confirmBtn = offerCard.getByRole('button', { name: 'Confirmar aceite contratual' });
    await expect(confirmBtn).toBeVisible({ timeout: 15_000 });

    // 2. Open and close EVERY document in the REAL legal bundle (including bullet-only & optional sections)
    const docs = Object.values(contractLegalBundle());
    expect(docs.length).toBe(4);
    const detailsList = offerCard.locator('details');
    await expect(detailsList).toHaveCount(4);

    for (let i = 0; i < docs.length; i++) {
      const doc = docs[i];
      const details = detailsList.nth(i);
      await details.locator('summary').click();
      await expect(details).toHaveAttribute('open', '');
      const content = details.locator('p');
      await expect(content).toContainText(doc.sections[0].title);
      const bulletOnlySection = doc.sections.find((s) => !s.paragraphs?.length && s.bullets?.length);
      if (bulletOnlySection && bulletOnlySection.bullets?.[0]) {
        await expect(content).toContainText(`• ${bulletOnlySection.bullets[0]}`);
      }
      if (i === 0) {
        await page.screenshot({ path: evidencePath(testInfo, '02-revisar-contrato-doc-aberto-dark'), fullPage: false });
      }
      await details.locator('summary').click();
      await expect(details).not.toHaveAttribute('open', '');
    }

    // 3. Close review & reopen -> measure click feedback (<=200ms) & warm-cache open (<=1000ms)
    const toggleBtn = offerCard.getByRole('button', { name: 'Fechar revisão' });
    await toggleBtn.click();
    await expect(confirmBtn).toBeHidden();

    const reopenBtn = offerCard.getByRole('button', { name: 'Revisar contrato' });
    await expect(reopenBtn).toBeVisible();

    const t0 = await page.evaluate(() => performance.now());
    await reopenBtn.click();
    await expect(offerCard.getByRole('button', { name: 'Fechar revisão' })).toBeVisible();
    const clickFeedbackMs = await page.evaluate((start) => performance.now() - start, t0);
    await expect(confirmBtn).toBeVisible();
    const warmOpenMs = await page.evaluate((start) => performance.now() - start, t0);

    console.log(
      `[METRICS ${testInfo.project.name}] clickFeedbackMs=${clickFeedbackMs.toFixed(1)}ms warmOpenMs=${warmOpenMs.toFixed(1)}ms`,
    );
    expect(clickFeedbackMs).toBeLessThanOrEqual(200);
    expect(warmOpenMs).toBeLessThanOrEqual(1000);

    // 4. Switch to LIGHT theme and inspect visually + horizontal overflow check
    await applyThemeRuntime(page, 'light');
    await detailsList.nth(0).locator('summary').click();
    await expect(detailsList.nth(0)).toHaveAttribute('open', '');
    await page.screenshot({ path: evidencePath(testInfo, '03-revisar-contrato-doc-aberto-light'), fullPage: false });

    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
    expect(overflow).toBeLessThanOrEqual(2);

    expect(consoleErrors, `Console errors: ${consoleErrors.join('; ')}`).toEqual([]);
    expect(pageErrors, `Page errors: ${pageErrors.join('; ')}`).toEqual([]);
  });

  test('ID 6 condição equivalente (somente leitura): Regularize sua assinatura, Founders R$ 79,90, dia 30, trial encerrado e sem 7 dias grátis', async ({ page }, testInfo) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !isExpectedMockWsError(msg.text())) consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await setTheme(page, 'light');
    await mockCashierBackend(page);
    await seedCashierSession(page);

    await page.route('**/payments/direct-pix/billing-status', (route) =>
      route.fulfill({
        json: {
          status: 'restricted',
          open_total: '79.90',
          due_at: '2026-11-30T02:59:59+00:00',
          new_sales_allowed: false,
          invoice_id: null,
          can_manage_billing: true,
          plan_label: 'KÔMA Founders',
          expected_amount: '79.90',
          is_founder: true,
          payment_provider: 'asaas',
          payment_state: 'overdue',
          contract_acceptance_pending: true,
        },
      }),
    );

    // Also exercise the edge case where subscription.status is still 'trialing' with a past trialEndsAt
    await page.route('**/api/subscription', (route) =>
      route.fulfill({
        json: {
          subscription: {
            status: 'trialing',
            provider: 'asaas',
            billingCycle: 'monthly',
            paymentMethodType: 'pix',
            paidUntil: '2026-11-30T02:59:59+00:00',
            trialEndsAt: '2026-11-30T02:59:59+00:00',
            billingDueDay: 30,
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
            trialEnded: true,
            trialDays: 7,
            billingDueDay: 30,
            nextDueAt: '2026-12-30T02:59:59+00:00',
            canAccept: true,
            prefill: {
              restaurantName: 'Quentinha Caseira (Condição Equivalente QA)',
              contractingPartyName: 'Proprietário QA',
              representativeName: 'Proprietário QA',
              email: 'qa-founders@komafood.com.br',
              phone: '81999990000',
            },
          },
        },
      }),
    );

    await page.route('**/api/subscription/access-policy', (route) =>
      route.fulfill({
        json: {
          delinquency: {
            restricted: true,
            restricted_scopes: ['new_orders'],
            preserved_scopes: ['existing_orders', 'cash_shift_close'],
          },
        },
      }),
    );

    await page.goto('/?view=caixa');

    const notice = page.getByTestId('koma-billing-notice');
    await expect(notice).toBeVisible({ timeout: 15_000 });
    if (page.viewportSize()!.width < 1024) await page.getByTestId('koma-mobile-billing-button').click();
    await expect(notice.getByText('Regularize sua assinatura', { exact: true })).toBeVisible();
    await expect(notice).toContainText('Seu período gratuito terminou.');
    await expect(notice).not.toContainText('7 dias grátis');

    await notice.getByRole('button', { name: 'Revisar e aceitar contrato' }).click();

    const panel = page.getByTestId('subscription-control-panel');
    await expect(panel).toBeVisible({ timeout: 15_000 });
    await expect(panel).toContainText('Regularize sua assinatura');
    await expect(panel).toContainText('KÔMA Founders');
    await expect(panel).toContainText(/R\$\s*79,90/);
    await expect(panel).toContainText('Todo dia 30');
    await expect(panel).toContainText('Seu período gratuito terminou.');
    await expect(panel).not.toContainText('7 dias grátis', { useInnerText: true });
    await expect(panel).not.toContainText('Você tem 7 dias grátis');

    await page.screenshot({ path: evidencePath(testInfo, '04-id6-equivalente-light'), fullPage: false });
    await applyThemeRuntime(page, 'dark');
    await page.screenshot({ path: evidencePath(testInfo, '05-id6-equivalente-dark'), fullPage: false });

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test('Proteção contra falha de carregamento de chunk após deploy (sem loop infinito de recarga)', async ({ page }, testInfo) => {
    await setTheme(page, 'dark');
    await mockCashierBackend(page);
    await seedCashierSession(page);

    let navigationCount = 0;
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) navigationCount += 1;
    });

    await page.route(/PendingContractOfferForm(\.tsx|-[^/]+\.js)/, (route) => route.abort('failed'));

    await page.route('**/payments/direct-pix/billing-status', (route) =>
      route.fulfill({
        json: {
          status: 'current',
          open_total: null,
          due_at: null,
          new_sales_allowed: true,
          invoice_id: null,
          can_manage_billing: true,
          contract_acceptance_pending: true,
        },
      }),
    );

    await page.route('**/api/subscription', (route) =>
      route.fulfill({
        json: {
          subscription: {
            status: 'onboarding',
            provider: 'asaas',
            billingCycle: 'monthly',
            paymentMethodType: 'pix',
            paidUntil: null,
            trialEndsAt: null,
            trialStartsAfterSetup: true,
            canCancel: true,
            planLabel: 'KÔMA Pro',
            expectedAmount: '149.90',
            isFounder: false,
          },
          pendingContractOffer: {
            required: true,
            plan: 'pro',
            planLabel: 'KÔMA Pro',
            billingCycle: 'mensal',
            expectedAmount: '149.90',
            canAccept: true,
          },
        },
      }),
    );

    await page.route('**/api/subscription/access-policy', (route) =>
      route.fulfill({ json: { delinquency: { restricted: false, restricted_scopes: [], preserved_scopes: [] } } }),
    );

    await page.goto('/?view=caixa');
    const navsAfterLoad = navigationCount;

    await page.getByRole('button', { name: 'Revisar contrato', exact: true }).click({ timeout: 15_000 });

    const offerCard = page.getByTestId('pending-contract-offer-card');
    const alert = offerCard.getByRole('alert');
    await expect(alert).toBeVisible({ timeout: 10_000 });
    await expect(alert).toContainText('Uma atualização do Kôma interrompeu o carregamento de Revisão de contrato.');
    await expect(alert.getByRole('button', { name: 'Recarregar página' })).toBeVisible();

    // Wait briefly and confirm NO automatic reload loop occurred
    await page.waitForTimeout(800);
    expect(navigationCount).toBe(navsAfterLoad);

    // Rest of Meu Plano stays alive and usable
    await expect(page.getByText('Sua assinatura e cobranças')).toBeVisible();

    await page.screenshot({ path: evidencePath(testInfo, '06-chunk-load-recovery'), fullPage: false });
  });

  test('Link individual de aceite + segunda via de contrato aceito (v3.8 real, claro e escuro)', async ({ page }, testInfo) => {
    const consoleErrors: string[] = [];
    const pageErrors: string[] = [];
    page.on('console', (msg) => {
      if (msg.type() === 'error' && !isExpectedMockWsError(msg.text())) consoleErrors.push(msg.text());
    });
    page.on('pageerror', (err) => pageErrors.push(String(err)));

    await setTheme(page, 'dark');

    await page.route('**/api/contracts/invite?token=*', (route) =>
      route.fulfill({
        json: {
          restaurantId: '7',
          restaurantName: 'Espetaria QA (ID 7)',
          plan: 'founders',
          planLabel: 'KÔMA Founders',
          monthlyAmount: '79.90',
          isFounder: true,
          nextDueAt: '2026-12-30T02:59:59+00:00',
          billingCycle: 'mensal',
          expiresAt: '2026-12-20T02:59:59+00:00',
        },
      }),
    );

    await page.goto('/?view=aceitar-contrato&token=tok_qa_readonly_check');
    await expect(page.getByText('Espetaria QA (ID 7)')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText(`Termos e documentos (v${LEGAL_VERSION})`)).toBeVisible();

    const inviteDetails = page.locator('details');
    await expect(inviteDetails).toHaveCount(4);
    for (let i = 0; i < 4; i++) {
      await inviteDetails.nth(i).locator('summary').click();
      await expect(inviteDetails.nth(i)).toHaveAttribute('open', '');
      await inviteDetails.nth(i).locator('summary').click();
      await expect(inviteDetails.nth(i)).not.toHaveAttribute('open', '');
    }
    await inviteDetails.nth(0).locator('summary').click();
    await page.screenshot({ path: evidencePath(testInfo, '07-link-individual-dark'), fullPage: false });

    await applyThemeRuntime(page, 'light');
    await page.screenshot({ path: evidencePath(testInfo, '08-link-individual-light'), fullPage: false });

    // Now test Segunda Via de Contrato Aceito (ContractDocumentsPanel)
    const bundle = contractLegalBundle();
    let corporateProvider = false;
    await mockCashierBackend(page);
    await seedCashierSession(page);

    await page.route('**/api/contracts/current', (route) =>
      route.fulfill({
        json: {
          tenantId: 7,
          receipt: {
            protocol: 'KOMA-2026-QA-0007',
            acceptedAtUtc: '2026-12-06T20:00:00Z',
            acceptedAtBrasilia: '2026-12-06T17:00:00-03:00',
            provider: corporateProvider ? {
              name: 'Prestador PJ QA',
              taxId: '12ABC34501DE35',
              taxIdKind: 'cnpj',
              tradeName: 'Marca QA & Teste',
              representative: { name: 'Representante QA', role: 'Administradora' },
              address: 'Endereço sintético',
              location: 'Brasil',
            } : {
              name: 'KÔMA Tecnologia',
              taxId: '000.000.000-00',
              address: 'Recife/PE',
              location: 'Brasil',
            },
            contractingParty: {
              name: 'Espetaria QA Ltda',
              taxId: '11.222.333/0001-81',
              taxIdKind: 'cnpj',
              restaurantName: 'Espetaria QA (ID 7)',
              email: 'qa@komafood.com.br',
              phone: '81999990000',
            },
            representative: {
              name: 'Responsável QA',
              taxId: '123.456.789-01',
              role: 'Proprietário',
              powersDeclared: true,
            },
            commercial: {
              plan: 'pro',
              billingCycle: 'mensal',
              fixedMonthlyPrice: '149.90',
              billingAmount: '149.90',
              annualMonthlyEquivalent: null,
              marketplaceRate: '0.00',
              trialDays: 7,
              trialWaivesFixedFeeOnly: true,
            },
            documents: {
              version: LEGAL_VERSION,
              terms: { slug: 'termos', hash: 'a'.repeat(64) },
              commercial: { slug: 'planos', hash: 'b'.repeat(64) },
              dpa: { slug: 'dpa', hash: 'c'.repeat(64) },
              privacy: { slug: 'privacidade', hash: 'd'.repeat(64) },
              sourceCommit: '08deba3c',
              sourceBlobSha: 'e'.repeat(40),
            },
            evidence: {
              requestId: 'req-qa-0007',
              sourceIp: '127.0.0.1',
              ipSource: 'x-forwarded-for',
              sourceIpHash: 'f'.repeat(64),
              userAgent: 'Playwright QA',
              userAgentHash: '9'.repeat(64),
            },
          },
          acceptedDocuments: bundle,
        },
      }),
    );

    await page.route('**/payments/direct-pix/billing-status', (route) =>
      route.fulfill({
        json: {
          status: 'current',
          open_total: '0.00',
          due_at: '2026-12-30T02:59:59+00:00',
          new_sales_allowed: true,
          invoice_id: 'inv-qa-7',
          can_manage_billing: true,
          plan_label: 'KÔMA Pro',
          expected_amount: '149.90',
          is_founder: false,
          payment_provider: 'asaas',
          payment_state: 'confirmed',
          recently_confirmed: true,
        },
      }),
    );

    await page.goto('/?view=caixa');
    const confirmedNotice = page.getByTestId('koma-billing-notice');
    await expect(confirmedNotice).toBeVisible({ timeout: 15_000 });
    if (page.viewportSize()!.width < 1024) await page.getByTestId('koma-mobile-billing-button').click();
    await confirmedNotice.getByRole('button', { name: 'Ver Meu Plano' }).click();

    const contratoTabBtn = page.locator('#assinatura_pix-subtab-contrato_documentos');
    await contratoTabBtn.scrollIntoViewIfNeeded();
    await contratoTabBtn.click();

    await expect(page.getByText('KOMA-2026-QA-0007')).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText('Via vinculada')).toBeVisible();

    const docSummaries = page.locator('details summary');
    await expect(docSummaries).toHaveCount(5); // 4 legal docs + 1 Evidências técnicas
    await docSummaries.nth(0).click();
    await expect(page.getByText(bundle.terms.sections[0].title)).toBeVisible();
    await page.screenshot({ path: evidencePath(testInfo, '09-segunda-via-light'), fullPage: false });

    await applyThemeRuntime(page, 'dark');
    await page.screenshot({ path: evidencePath(testInfo, '10-segunda-via-dark'), fullPage: false });

    // Inspect the generated print HTML without printing or saving a file.
    await page.evaluate(() => {
      const qaWindow = window as Window & { __qaPrintedReceipt?: string };
      window.open = () => ({
        document: {
          open: () => undefined,
          write: (html: string) => { qaWindow.__qaPrintedReceipt = html; },
          close: () => undefined,
        },
        focus: () => undefined,
        print: () => undefined,
      }) as unknown as Window;
    });
    const getPrintedReceipt = () =>
      page.evaluate(() => (window as Window & { __qaPrintedReceipt?: string }).__qaPrintedReceipt);
    const printButton = page.getByRole('button', { name: 'Imprimir / salvar PDF' });

    // The historical PF snapshot has no taxIdKind and remains labelled CPF.
    await expect(page.getByText('CPF: 000.000.000-00', { exact: true })).toBeVisible();
    await printButton.click();
    expect(await getPrintedReceipt()).toContain('CPF: 000.000.000-00');

    // Load a separate synthetic PJ snapshot returned by the same API.
    corporateProvider = true;
    await page.getByRole('button', { name: 'Atualizar contrato' }).click();
    await expect(page.getByText('CNPJ: 12ABC34501DE35', { exact: true })).toBeVisible();
    await expect(page.getByText('Nome comercial: Marca QA & Teste', { exact: true })).toBeVisible();
    await expect(page.getByText('Representante: Representante QA · Administradora', { exact: true })).toBeVisible();
    await expect(page.getByText('CPF: 12ABC34501DE35', { exact: true })).toHaveCount(0);
    await printButton.click();
    const printedPj = await getPrintedReceipt();
    expect(printedPj).toContain('CNPJ: 12ABC34501DE35');
    expect(printedPj).not.toContain('CPF: 12ABC34501DE35');
    expect(printedPj).toContain('Marca QA &amp; Teste');

    expect(consoleErrors).toEqual([]);
    expect(pageErrors).toEqual([]);
  });
});
