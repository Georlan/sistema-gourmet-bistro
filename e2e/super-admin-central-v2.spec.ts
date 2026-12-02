import { expect, test, type Page } from '@playwright/test';

const MOCK_TENANTS = [
  {
    id: '97201',
    name: 'Cantina Central QA',
    slug: 'cantina-central-qa',
    status: 'ACTIVE',
    plan: 'pro',
    lastActivity: '2026-12-01T18:30:00Z',
  },
  {
    id: '97202',
    name: 'Hamburgueria Sul QA',
    slug: 'hamburgueria-sul-qa',
    status: 'TRIAL',
    plan: 'pocket',
    lastActivity: '2026-12-01T17:15:00Z',
  },
];

const MOCK_DEVICES = [
  {
    id: 'dev-qa-win-1',
    restaurante_id: 97201,
    tenant_name: 'Cantina Central QA',
    device_uid: 'pc-caixa-01',
    friendly_name: 'Caixa Windows Principal',
    device_type: 'print_agent_pc',
    os_family: 'windows',
    os_version: '11',
    app_name: 'koma-print',
    app_version: '2.1.0',
    protocol_version: 2,
    capabilities: ['request_diagnostics', 'sync_config', 'restart_component', 'request_app_update'],
    link_state: 'active',
    observed_state: 'working',
    online: true,
    is_primary: true,
    last_seen_at: '2026-12-01T18:35:00Z',
    last_working_at: '2026-12-01T18:35:00Z',
    desired_config: { paper_width: '80mm' },
    desired_config_rev: 2,
    applied_config: { paper_width: '80mm' },
    applied_config_rev: 2,
    commands: [],
  },
  {
    id: 'dev-qa-pos-2',
    restaurante_id: 97202,
    tenant_name: 'Hamburgueria Sul QA',
    device_uid: 'smartpos-a930-02',
    friendly_name: 'Maquininha Balcão',
    device_type: 'smartpos_terminal',
    os_family: 'android',
    os_version: '10',
    app_name: 'koma-smartpos',
    app_version: '1.4.0',
    protocol_version: 2,
    capabilities: ['request_diagnostics'],
    link_state: 'active',
    observed_state: 'degraded',
    online: false,
    is_primary: false,
    last_seen_at: '2026-12-01T15:00:00Z',
    last_working_at: null,
    desired_config: {},
    desired_config_rev: 1,
    applied_config: {},
    applied_config_rev: 0,
    commands: [],
  },
];

async function installCentralV2Mocks(page: Page, state: {
  ackCalls: Array<{ path: string; body: unknown }>;
  resolveCalls: Array<{ path: string; body: unknown }>;
  commandCalls: Array<{ path: string; body: unknown }>;
  leadFilterSeen: string[];
}) {
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_super_admin_token', 'qa-central-v2-token');
  });

  await page.route('**/health/live', route =>
    route.fulfill({ json: { status: 'ok', commit: 'qa1234567890', version: '3.9.0' } }),
  );

  await page.route('**/api/leads/siaratech**', async route => {
    const url = new URL(route.request().url());
    const eventParam = url.searchParams.get('event_slug') || url.searchParams.get('event') || 'todos';
    state.leadFilterSeen.push(eventParam);
    return route.fulfill({
      json: {
        total: 1,
        stats: { total: 1, new: 1, contacted: 0, qualified: 0, converted: 0, conversion_rate: 0 },
        events: [{ event_slug: 'ceara-tech-summit-2026', count: 1 }],
        leads: [
          {
            id: 501,
            nome: 'Marcos QA Lead',
            whatsapp_raw: '(85) 99999-0001',
            whatsapp_normalizado: '5585999990001',
            empresa_nome: 'Cantina Central QA',
            event_slug: 'ceara-tech-summit-2026',
            source: 'qr_tela',
            status: 'new',
            consent_whatsapp: true,
            consent_at: '2026-12-01T10:00:00Z',
            consent_version: 'v1_cearatech_2026',
            history: [],
          },
        ],
      },
    });
  });

  await page.route('**/api/super-admin/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method();

    if (path === '/api/super-admin/operators/me') {
      return route.fulfill({
        json: {
          username: 'founder@example.test',
          display_name: 'Fundador QA',
          role: 'founder',
          permissions: ['*'],
        },
      });
    }

    if (path === '/api/super-admin/operators') {
      return route.fulfill({
        json: {
          items: [
            {
              id: 'op-1',
              username: 'founder@example.test',
              display_name: 'Fundador QA',
              role: 'founder',
              active: true,
            },
            {
              id: 'op-2',
              username: 'suporte@example.test',
              display_name: 'Suporte N1',
              role: 'support',
              active: true,
            },
          ],
        },
      });
    }

    if (path === '/api/super-admin/search') {
      const q = (url.searchParams.get('q') || '').toLowerCase();
      return route.fulfill({
        json: {
          query: q,
          tenants: MOCK_TENANTS.filter(
            t => t.id.includes(q) || t.name.toLowerCase().includes(q) || t.slug.includes(q),
          ),
          devices: MOCK_DEVICES.filter(
            d => d.device_uid.toLowerCase().includes(q) || d.friendly_name.toLowerCase().includes(q),
          ),
          incidents: [],
        },
      });
    }

    if (path === '/api/super-admin/restaurantes') {
      return route.fulfill({ json: MOCK_TENANTS });
    }

    if (path.endsWith('/release')) {
      return route.fulfill({
        json: {
          restaurant: { operationProfile: 'restaurante' },
          subscription: { status: 'active', plan: 'pro', provider: 'asaas' },
          steps: { profile: true, hours: true, catalog: true, operations: true },
          onboarding: { mode: 'administrative', operationReleased: true, requiresKomaRelease: false },
          readiness: { readyToOperate: true, blockers: [], operationReleased: true },
          readyForRelease: true,
          trialStarted: false,
        },
      });
    }

    if (path.includes('/access/restaurantes/')) {
      return route.fulfill({
        json: { activeUsers: 2, activeAdmins: 1, users: [], diagnostics: [] },
      });
    }

    if (path.endsWith('/capabilities')) {
      return route.fulfill({
        json: { effective: { printing: true }, baseline: {}, overrides: {}, plan: 'pro' },
      });
    }

    if (path.endsWith('/print-status')) {
      return route.fulfill({
        json: { status: 'online', configured: true, agent_id: 'pc-caixa-01', queue: { pending: 0, claimed: 0, failed: 0 } },
      });
    }

    if (path.includes('/support/restaurantes/') && path.endsWith('/context')) {
      return route.fulfill({
        json: {
          tenant_id: 97201,
          problems: [],
          recent_failures: [],
          affected_channels: ['impressao'],
          devices: [MOCK_DEVICES[0]],
          hypotheses: ['Agente conectado e operando normalmente'],
          playbooks: ['verify_support_link'],
        },
      });
    }

    if (path === '/api/super-admin/devices') {
      return route.fulfill({ json: { items: MOCK_DEVICES, total: MOCK_DEVICES.length } });
    }

    if (path === '/api/super-admin/devices/capabilities-matrix') {
      return route.fulfill({
        json: {
          platforms: [
            { platform: 'windows', silent_commands: ['request_diagnostics', 'sync_config', 'request_app_update'], unsupported: [] },
            { platform: 'smartpos', silent_commands: ['request_diagnostics'], unsupported: ['silent_apk_install'] },
          ],
        },
      });
    }

    if (path === '/api/super-admin/devices/releases') {
      return route.fulfill({ json: { items: [] } });
    }

    if (path.includes('/devices/') && path.endsWith('/commands') && method === 'POST') {
      const body = req.postDataJSON();
      state.commandCalls.push({ path, body });
      if (body?.dry_run && !body?.confirm_impact) {
        return route.fulfill({
          json: {
            dry_run: true,
            requires_confirmation: true,
            impact_preview: {
              impact_summary: { summary: 'Reinicia apenas o componente de impressão sem apagar fila local.' },
              impact_confirmation_token: 'qa-preview-token',
              preview_expires_at: new Date(Date.now() + 300_000).toISOString(),
              affected_devices: 1,
              interrupts_operation: false,
            },
          },
        });
      }
      return route.fulfill({
        status: 201,
        json: {
          id: 'cmd-qa-1',
          command_type: body.command_type,
          status: 'pending',
        },
      });
    }

    if (path.startsWith('/api/super-admin/devices/')) {
      return route.fulfill({ json: MOCK_DEVICES[0] });
    }

    if (path === '/api/super-admin/incidents/grouped') {
      return route.fulfill({
        json: {
          total_groups: 1,
          total_incidents: 1,
          active_critical_count: 1,
          stale_legacy_count: 0,
          groups: [
            {
              group_key: 'print_failure',
              tenant_id: 97201,
              tenant_name: 'Cantina Central QA',
              source: 'impressao',
              severity: 'high',
              state: 'open',
              stale_legacy: false,
              count: 1,
              title: 'Falha de impressão na cozinha',
              hypothesis: 'Spooler pausado na máquina Windows',
              recommended_action: 'Verificar spooler e reprocessar job',
              recovery_evidence_hint: 'Confirmar spooler ativo e job impresso',
              playbook_key: 'retry_failed_print_jobs',
              primary_incident_id: 'print_job_pj-1',
              items: [
                {
                  id: 'print_job_pj-1',
                  incident_key: 'print_job_pj-1',
                  tenant_id: 97201,
                  tenant_name: 'Cantina Central QA',
                  source: 'impressao',
                  severity: 'high',
                  state: 'open',
                  title: 'Falha de impressão na cozinha',
                  detail: 'PrintJob pj-1 falhou por timeout',
                  evidence: { job_id: 'pj-1' },
                  detected_at: '2026-12-01T18:30:00Z',
                  recommended_action: 'Verificar spooler e reprocessar job',
                  action_available: true,
                  action_type: 'retry_print_job',
                  action_target_id: 'pj-1',
                },
              ],
            },
          ],
        },
      });
    }

    if (path === '/api/super-admin/incidents/summary') {
      return route.fulfill({
        json: {
          total: 1,
          by_severity: { critical: 0, high: 1, medium: 0, low: 0, info: 0 },
          by_source: { impressao: 1 },
        },
      });
    }

    if (path.endsWith('/ack') && method === 'POST') {
      const body = req.postDataJSON();
      state.ackCalls.push({ path, body });
      return route.fulfill({ json: { incident_key: 'print_job_pj-1', state: 'acknowledged' } });
    }

    if (path.endsWith('/resolve') && method === 'POST') {
      const body = req.postDataJSON();
      state.resolveCalls.push({ path, body });
      return route.fulfill({ json: { incident_key: 'print_job_pj-1', state: 'resolved' } });
    }

    if (path === '/api/super-admin/incidents/attention') {
      return route.fulfill({ json: { checked_at: '2026-12-01T18:35:00Z', items: [] } });
    }

    if (path === '/api/super-admin/incidents') {
      return route.fulfill({ json: [] });
    }

    if (path === '/api/super-admin/finance') {
      return route.fulfill({
        json: {
          period: '2026-12',
          received: '159.80',
          outstanding: '79.90',
          costs: { chatgpt: null, database: null, railway: null, tools: null, taxes: null, other: null },
          known_costs: '0',
          unknown_costs: ['chatgpt', 'database', 'railway', 'tools', 'taxes', 'other'],
          recorded_result: null,
          break_even_tenants: null,
          coverage: 'Recebimentos de consumidores pertencem aos restaurantes e ficam fora da receita KÔMA.',
          domain_separation: {
            koma_company_finance: true,
            saas_subscription_billing: 'asaas',
            restaurant_consumer_payments_excluded_from_koma_revenue: true,
          },
          tenants: [],
        },
      });
    }

    if (path.startsWith('/api/super-admin/reports/overview-action-queue') || path.startsWith('/api/super-admin/reports/overview/action-queue')) {
      return route.fulfill({
        json: {
          items: [
            {
              id: 'act-1',
              priority: 'high',
              title: '1 incidente de impressão aberto em Cantina Central QA',
              target_area: 'support',
              tenant_id: 97201,
            },
          ],
        },
      });
    }

    if (path.endsWith('/export.csv')) {
      return route.fulfill({
        status: 200,
        headers: { 'content-type': 'text/csv; charset=utf-8' },
        body: '\ufeffkey,label,value,dataQuality\nmrr,MRR contratado,159.80,real\n',
      });
    }

    if (path.startsWith('/api/super-admin/reports/')) {
      const domain = path.split('/').pop() || 'business';
      return route.fulfill({
        json: {
          domain,
          metrics: [
            {
              key: `${domain}_active_tenants`,
              label: 'Restaurantes ativos',
              value: 2,
              unit: 'count',
              dataQuality: 'real',
              formula: 'COUNT(restaurantes WHERE status = ACTIVE)',
              source: 'restaurantes',
              period: { start: '2026-11-25', end: '2026-12-01' },
              updatedAt: '2026-12-01T18:35:00Z',
            },
            {
              key: `${domain}_uncollected`,
              label: 'Métrica sem coleta',
              value: null,
              unit: 'ms',
              dataQuality: 'unavailable',
              formula: 'Sem telemetria histórica',
              source: 'unavailable',
              period: { start: '2026-11-25', end: '2026-12-01' },
              updatedAt: '2026-12-01T18:35:00Z',
            },
          ],
        },
      });
    }

    if (path === '/api/super-admin/homologation/readiness') {
      return route.fulfill({
        json: {
          provider: 'asaas',
          environment: 'production',
          readyForPayments: true,
          readyForEndToEnd: true,
          paymentBlockers: [],
          deliveryBlockers: [],
          checks: [
            { id: 'asaas-api', label: 'API Asaas', ready: true, detail: 'Chave Asaas configurada', scope: 'payments' },
          ],
        },
      });
    }

    if (path === '/api/super-admin/contracts') {
      return route.fulfill({ json: { items: [], pendingCount: 0 } });
    }

    if (path === '/api/super-admin/signups') {
      return route.fulfill({ json: { items: [] } });
    }

    if (path === '/api/super-admin/trials') {
      return route.fulfill({ json: [] });
    }

    if (path === '/api/super-admin/integrations/health') {
      return route.fulfill({
        json: {
          database: { status: 'available', latency_ms: 42 },
          railway: { status: 'available', hosting_detected: true },
          cloudflare: { status: 'available' },
          evolution: { status: 'not_configured' },
          runtime: { environment: 'production' },
        },
      });
    }

    if (path === '/api/super-admin/integrations/registry') {
      return route.fulfill({
        json: {
          checked_at: '2026-12-01T18:35:00Z',
          services: [
            { id: 'asaas', name: 'Asaas SaaS', category: 'billing', purpose: 'Cobrança SaaS', status: 'connected', configured: true, latency_ms: 35, detail: 'Conectado' },
          ],
        },
      });
    }

    return route.fulfill({ json: {} });
  });
}

async function assertNoHorizontalOverflow(page: Page, contextLabel: string) {
  const overflow = await page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
  expect(
    overflow.scrollWidth,
    `Overflow horizontal em ${contextLabel}: scrollWidth=${overflow.scrollWidth} > clientWidth=${overflow.clientWidth}`,
  ).toBeLessThanOrEqual(overflow.clientWidth);
}

async function openNavArea(page: Page, labelPattern: RegExp) {
  const isMobile = (page.viewportSize()?.width ?? 1366) < 768;
  if (isMobile) {
    const menuBtn = page.getByRole('button', { name: /Abrir menu lateral/i });
    await expect(menuBtn).toBeVisible();
    await menuBtn.click();
  }
  await page.getByRole('button', { name: labelPattern }).first().click();
}

for (const theme of ['dark', 'light'] as const) {
  test(`KÔMA Central V2 — jornada completa nas 8 áreas (${theme}) sem overflow`, async ({ page }) => {
    const state = {
      ackCalls: [] as Array<{ path: string; body: unknown }>,
      resolveCalls: [] as Array<{ path: string; body: unknown }>,
      commandCalls: [] as Array<{ path: string; body: unknown }>,
      leadFilterSeen: [] as string[],
    };
    await page.addInitScript(selectedTheme => {
      window.localStorage.setItem('koma_superadmin_theme', selectedTheme);
    }, theme);
    await installCentralV2Mocks(page, state);

    await page.goto('/super-admin');
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    await assertNoHorizontalOverflow(page, `Visão geral (${theme})`);
    const shotDir = process.env.KOMA_QA_SCREENSHOT_DIR;
    const vpTag = (page.viewportSize()?.width ?? 1366) < 768 ? 'mobile-390' : 'desktop-1366';

    // 1. Visão geral + busca global
    await expect(page.getByText(/O que exige ação hoje/i)).toBeVisible();
    if (shotDir) await page.screenshot({ path: `${shotDir}/qa-overview-${vpTag}-${theme}.png` });
    const searchInput = page.getByPlaceholder(/Buscar|Pesquisar/i).first();
    await searchInput.fill('97201');
    await expect(page.getByText('Cantina Central QA').first()).toBeVisible();
    await searchInput.fill('');

    // 2. Restaurantes + 360°
    await openNavArea(page, /^Restaurantes$/i);
    await assertNoHorizontalOverflow(page, `Restaurantes (${theme})`);
    if (shotDir && vpTag === 'mobile-390' && theme === 'light') {
      await page.screenshot({ path: `${shotDir}/qa-restaurants-${vpTag}-${theme}.png` });
    }
    await page.getByRole('button', { name: /Abrir 360°/i }).first().click();
    await expect(page.getByRole('heading', { name: /Cantina Central QA/i })).toBeVisible();
    await assertNoHorizontalOverflow(page, `Restaurante 360° (${theme})`);
    if (shotDir && vpTag === 'desktop-1366' && theme === 'light') {
      await page.screenshot({ path: `${shotDir}/qa-360-${vpTag}-${theme}.png` });
    }

    // 3. Operação & Dispositivos -> Dispositivos (prévia de impacto + envio de comando)
    await openNavArea(page, /^Operação & Dispositivos$/i);
    await page.getByRole('tab', { name: 'Dispositivos', exact: true }).click();
    await assertNoHorizontalOverflow(page, `Dispositivos (${theme})`);
    await expect(page.getByText('Caixa Windows Principal')).toBeVisible();
    if (shotDir && vpTag === 'desktop-1366' && theme === 'dark') {
      await page.screenshot({ path: `${shotDir}/qa-devices-${vpTag}-${theme}.png` });
    }
    const cmdBtn = page.getByRole('button', { name: /Enviar comando|Comando/i }).first();
    if (await cmdBtn.isVisible().catch(() => false)) {
      await cmdBtn.click();
      await page.getByRole('button', { name: 'Prévia de impacto' }).click();
      await expect(page.getByTestId('device-impact-preview')).toBeVisible();
      await page.getByRole('button', { name: 'Executar comando' }).click();
    }

    // 4. Operação & Dispositivos -> Suporte & Incidentes
    await openNavArea(page, /^Operação & Dispositivos$/i);
    await page.getByRole('tab', { name: 'Suporte & Incidentes', exact: true }).click();
    await assertNoHorizontalOverflow(page, `Suporte e operações (${theme})`);
    await expect(page.getByText('Falha de impressão na cozinha')).toBeVisible();
    await page.getByRole('button', { name: 'Reconhecer', exact: true }).first().click();
    expect(state.ackCalls.length).toBeGreaterThanOrEqual(1);

    // 5. Financeiro KÔMA (separação + sem duplicação de "Custos incompletos")
    await openNavArea(page, /^Financeiro KÔMA/i);
    await assertNoHorizontalOverflow(page, `Financeiro KÔMA (${theme})`);
    await expect(page.getByText('Custos incompletos', { exact: true })).toHaveCount(1);

    // 6. Mais & Configurações -> Relatórios
    await openNavArea(page, /^Mais & Configurações/i);
    await page.getByRole('tab', { name: 'Relatórios', exact: true }).click();
    await assertNoHorizontalOverflow(page, `Relatórios (${theme})`);
    await expect(page.getByText(/Indisponível/i).first()).toBeVisible();
    await expect(page.getByRole('button', { name: /Exportar CSV/i })).toBeVisible();
    if (shotDir && vpTag === 'desktop-1366' && theme === 'light') {
      await page.screenshot({ path: `${shotDir}/qa-reports-${vpTag}-${theme}.png` });
    }

    // 7. Mais & Configurações -> Comercial & Implantação
    await page.getByRole('tab', { name: 'Comercial & Implantação', exact: true }).click();
    await assertNoHorizontalOverflow(page, `Comercial e implantação (${theme})`);
    expect(state.leadFilterSeen.every(v => v !== 'ceara-tech-summit-2026')).toBe(true);
    await expect(page.getByText(/KOMA_SAAS_MERCADO_PAGO_ACCESS_TOKEN/i)).toHaveCount(0);

    // 8. Mais & Configurações -> Plataforma & Operadores
    await page.getByRole('tab', { name: 'Plataforma & Operadores', exact: true }).click();
    await assertNoHorizontalOverflow(page, `Plataforma e segurança (${theme})`);
  });
}

test('contrato de comandos sensíveis mantém prévia, idempotência e nova confirmação após expiração', async ({ page }) => {
  const state = { ackCalls: [], resolveCalls: [], commandCalls: [], leadFilterSeen: [] };
  await installCentralV2Mocks(page, state);
  const calls: Array<Record<string, unknown>> = [];
  let confirmationAttempts = 0;
  await page.route('**/api/super-admin/devices/*/*/commands', async route => {
    const body = route.request().postDataJSON();
    calls.push(body);
    const preview = { impact_confirmation_token: confirmationAttempts ? 'renewed-token' : 'initial-token', preview_expires_at: new Date(Date.now() + 300_000).toISOString(), impact_summary: { summary: 'Reiniciar somente este componente' } };
    if (body.dry_run) return route.fulfill({ json: { dry_run: true, impact_preview: preview } });
    confirmationAttempts += 1;
    if (confirmationAttempts === 1) return route.fulfill({ status: 409, json: { detail: { code: 'impact_confirmation_expired', message: 'A prévia expirou. Confirme a nova prévia.', impact_preview: { ...preview, impact_confirmation_token: 'renewed-token' } } } });
    expect(body.impact_confirmation_token).toBe('renewed-token');
    expect(body.idempotency_key).toBe(calls[0].idempotency_key);
    expect(body.params).toEqual(calls[0].params);
    return route.fulfill({ json: { command: { id: 'cmd-new', status: 'pending' } } });
  });
  await page.goto('/super-admin');
  await openNavArea(page, /^Operação & Dispositivos$/i);
  await page.getByRole('button', { name: /^Comando$/ }).first().click();
  const dialog = page.getByTestId('device-command-dialog');
  await dialog.getByLabel('Comando permitido').selectOption('restart_component');
  await dialog.getByLabel('Parâmetros tipados (JSON)').fill('{"component":"agent"}');
  await dialog.getByRole('button', { name: 'Prévia de impacto' }).click();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Executar comando' }).click();
  await expect(dialog.getByRole('alert')).toContainText('expirou');
  await expect(dialog.getByRole('checkbox')).not.toBeChecked();
  await expect(dialog.getByRole('button', { name: 'Executar comando' })).toBeDisabled();
  await dialog.getByRole('checkbox').check();
  await dialog.getByRole('button', { name: 'Executar comando' }).click();
  await expect(dialog).toBeHidden();
  expect(calls).toHaveLength(3);
});

test('revogação, troca e cancelamento enviam os contratos atuais sem executar a prévia', async ({ page }) => {
  const state = { ackCalls: [], resolveCalls: [], commandCalls: [], leadFilterSeen: [] };
  await installCentralV2Mocks(page, state);
  const devices = [MOCK_DEVICES[0], { ...MOCK_DEVICES[0], id: 'dev-replacement', friendly_name: 'Novo computador', device_uid: 'new-computer', is_primary: false }];
  const mutations: Array<{ path: string; body: Record<string, unknown> }> = [];
  await page.route('**/api/super-admin/devices**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path === '/api/super-admin/devices') return route.fulfill({ json: { items: devices } });
    if (path.endsWith('/revoke') || path.endsWith('/replace')) {
      const body = route.request().postDataJSON();
      mutations.push({ path, body });
      if (body.dry_run) return route.fulfill({ json: { dry_run: true, impact_preview: { impact_confirmation_token: `token-${path}`, preview_expires_at: new Date(Date.now() + 300_000).toISOString(), impact_summary: { summary: 'Impacto no equipamento antigo' } } } });
      expect(body.impact_confirmation_token).toBe(`token-${path}`);
      expect(body.confirm_impact).toBe(true);
      return route.fulfill({ json: { success: true } });
    }
    if (path.endsWith('/cancel')) {
      const body = route.request().postDataJSON();
      expect(body.reason.length).toBeGreaterThanOrEqual(3);
      mutations.push({ path, body });
      return route.fulfill({ json: { status: 'cancelled' } });
    }
    if (path.endsWith('/dev-qa-win-1')) return route.fulfill({ json: { device: devices[0], commands: [{ id: 'cmd-pending', command_type: 'request_diagnostics', status: 'pending' }] } });
    return route.fallback();
  });
  await page.goto('/super-admin');
  await openNavArea(page, /^Operação & Dispositivos$/i);
  await page.getByRole('button', { name: /^Revogar$/ }).first().click();
  const revoke = page.getByRole('dialog');
  await revoke.getByLabel('Motivo da revogação *').fill('Computador antigo desativado');
  await revoke.getByRole('button', { name: 'Prévia da revogação' }).click();
  expect(mutations.filter(c => c.body.confirm_impact)).toHaveLength(0);
  await revoke.getByRole('checkbox').check();
  await revoke.getByRole('button', { name: 'Confirmar revogação' }).click();
  await expect(revoke).toBeHidden();
  await page.getByRole('button', { name: /^Trocar$/ }).first().click();
  const replace = page.getByRole('dialog');
  await replace.getByLabel('Dispositivo substituto (mesmo restaurante)').selectOption('dev-replacement');
  await replace.getByLabel('Motivo da troca *').fill('Substituição do computador antigo');
  await replace.getByRole('button', { name: 'Prévia da troca' }).click();
  await replace.getByLabel('Confirmo a troca e o impacto no equipamento antigo').check();
  await replace.getByRole('button', { name: 'Confirmar troca' }).click();
  await expect(replace).toBeHidden();
  await page.getByRole('button', { name: /^Detalhes$/ }).first().click();
  await page.getByRole('button', { name: /Cancelar comando/ }).click();
  expect(mutations.filter(c => c.body.confirm_impact)).toHaveLength(2);
  expect(mutations.at(-1)?.path).toContain('/cancel');
});

test('permissão recusada não vira sucesso e atualização autônoma fica bloqueada', async ({ page }) => {
  const state = { ackCalls: [], resolveCalls: [], commandCalls: [], leadFilterSeen: [] };
  await installCentralV2Mocks(page, state);
  await page.route('**/api/super-admin/devices/*/*/commands', route => route.fulfill({ status: 403, json: { detail: 'Seu papel não possui devices:command.' } }));
  await page.goto('/super-admin');
  await openNavArea(page, /^Operação & Dispositivos$/i);
  await page.getByRole('button', { name: /^Comando$/ }).first().click();
  const dialog = page.getByTestId('device-command-dialog');
  await expect(dialog.locator('option[value="request_app_update"]')).toHaveAttribute('disabled', '');
  await dialog.getByRole('button', { name: 'Executar comando' }).click();
  await expect(dialog.getByRole('alert')).toContainText('devices:command');
  await expect(dialog).toBeVisible();
});

test('agentes protocolo v1 mantêm leitura e explicam indisponibilidade dos comandos tipados', async ({ page }) => {
  const state = { ackCalls: [], resolveCalls: [], commandCalls: [], leadFilterSeen: [] };
  await installCentralV2Mocks(page, state);
  await page.route('**/api/super-admin/devices*', route => {
    const reqPath = new URL(route.request().url()).pathname;
    if (!reqPath.endsWith('/devices')) return route.fallback();
    return route.fulfill({ json: { items: [
      { ...MOCK_DEVICES[0], protocol_version: 1, os_family: 'linux', app_version: '2026.10.05.1' },
      { ...MOCK_DEVICES[1], protocol_version: 1, device_type: 'print_agent_android', app_version: '1.1.0' },
    ] } });
  });
  await page.goto('/super-admin');
  await openNavArea(page, /^Operação & Dispositivos$/i);
  const tab = page.getByTestId('superadmin-devices-tab');
  const commands = tab.getByRole('button', { name: /^Comando$/ });
  await expect(commands).toHaveCount(2);
  for (const button of await commands.all()) await expect(button).toBeDisabled();
  await expect(tab.getByText('Comandos remotos exigem agente compatível com protocolo v2; comunicação e impressão atuais continuam disponíveis')).toHaveCount(2);
  await expect(tab.getByRole('button', { name: /^Detalhes$/ }).first()).toBeEnabled();
  await expect(tab.getByText(/2026\.10\.05\.1 \(p1\)/)).toBeVisible();
  expect(state.commandCalls).toHaveLength(0);
});

test('busca global aceita ID numérico de um dígito com resultado e retorno visível', async ({ page }) => {
  const state = { ackCalls: [], resolveCalls: [], commandCalls: [], leadFilterSeen: [] };
  await installCentralV2Mocks(page, state);
  const queries: string[] = [];
  await page.route('**/api/super-admin/search?*', route => {
    const query = new URL(route.request().url()).searchParams.get('q') || '';
    queries.push(query);
    return route.fulfill({ json: { tenants: [{ id: '8', name: 'Restaurante QA ID curto' }], devices: [], incidents: [] } });
  });
  await page.goto('/super-admin');
  const search = page.getByRole('searchbox', { name: 'Busca global' });
  await search.fill('8');
  await search.press('Enter');
  const results = page.getByTestId('global-search-results');
  await expect(results.getByRole('button', { name: /Restaurante QA ID curto/ })).toBeVisible();
  expect(queries).toContain('8');
  await search.fill('a');
  await expect(results).toBeHidden();
  expect(queries).not.toContain('a');
});
