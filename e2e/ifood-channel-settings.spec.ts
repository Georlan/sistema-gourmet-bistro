import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('organiza o iFood por tarefa, permite recuperar uma falha e confirma a desconexão', async ({ page }, testInfo) => {
  await mockCashierBackend(page);
  await page.route('**/api/integracoes/canais/ifood/onboarding', route =>
    route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  let pendingQueries = 0;
  let disconnects = 0;
  let selectedRule: unknown;
  const entry = {
    id: 'qa-rule-42',
    provider: 'ifood',
    bucket: 'prepaid',
    effective_bucket: 'prepaid',
    external_method: 'PIX',
    external_brand: '',
    internal_method: 'ifood_online',
    internal_active: true,
    review_reason: null,
    updated_at: '2026-12-08T03:40:00Z',
  };
  const data = {
    provider: 'ifood',
    connection: {
      state: 'conectado',
      activity_state: 'active_recent',
      merchant_id: '6cf96ed2-08fd-4d90-9e06-53966897f2af',
      merchant_name: 'Loja QA',
      environment: 'test',
      authorization_status: 'authorized',
      authorized_modules: { events: true, order: true, catalog: false },
      last_event_at: '2026-12-08T03:45:00Z',
      last_error: null,
      auto_accept: false,
      server_managed_credentials: true,
    },
    payment_mappings: { prepaid: [entry], collect_on_delivery: [], review: [] },
    internal_methods: [
      { id: 'ifood_online', label: 'iFood online', active: true },
      { id: 'inativa', label: 'Forma antiga', active: false },
    ],
  };

  await page.route('**/api/integracoes/canais/ifood', route => route.fulfill({ json: data }));
  await page.route('**/api/integracoes/canais/ifood/catalogo/pendencias?merchant_id=*', route => {
    pendingQueries++;
    return pendingQueries === 1
      ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({
          json: {
            pending_items: [],
            links: [
              {
                id: 'link-1',
                merchant_id: '6cf96ed2-08fd-4d90-9e06-53966897f2af',
                external_path_key: '22222222-2222-2222-2222-222222222222',
                item_kind: 'product',
                local_id: '101',
                external_name: 'Risoto Clássico',
                external_code: 'SKU-101',
              },
            ],
            local_products: [{ id: '101', nome: 'Risoto da casa', preco: 42 }],
            local_modifiers: [],
          },
        });
  });
  await page.route('**/api/integracoes/canais/ifood/desconectar', route => {
    disconnects++;
    return route.fulfill({ json: { ...data, connection: { ...data.connection, state: 'nao_conectado', merchant_id: null } } });
  });
  await page.route('**/api/integracoes/canais/ifood/recebimentos', route => {
    selectedRule = route.request().postDataJSON();
    return route.fulfill({
      json: {
        settings: {
          ...data,
          payment_mappings: {
            prepaid: [],
            collect_on_delivery: [],
            review: [{ ...entry, internal_method: 'inativa', internal_active: false, effective_bucket: 'review' }],
          },
        },
      },
    });
  });

  await seedCashierSession(page);
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  if (!await page.locator('.cashier-sidebar:visible').isVisible()) {
    await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  }
  await page.locator('.cashier-sidebar:visible').getByRole('button', { name: /^Configurações/ }).first().click();
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Integrações', exact: true }).click();
  await page.getByRole('tab', { name: 'Canais' }).click();

  await expect(page.getByText('Ambiente de teste', { exact: true })).toBeVisible();
  await expect(page.getByText(/O ambiente de teste não recebe pedidos reais/)).toBeVisible();
  await expect(page.getByText('Conectado', { exact: true })).toHaveCount(0);
  const nav = page.getByRole('navigation', { name: 'Configurações do iFood' });
  await expect(nav.getByRole('button', { name: 'Conexão' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText(/Ambiente de teste · Último evento/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recebimentos do iFood' })).toHaveCount(0);
  if (process.env.KOMA_CAPTURE_IFOOD_REVIEW === 'true') await page.screenshot({ path: testInfo.outputPath('conexao.png') });

  await nav.getByRole('button', { name: 'Produtos' }).click();
  await expect(page.getByRole('alert')).toContainText('Não foi possível consultar as pendências');
  await expect(page.getByText('Nenhum produto ou complemento pendente', { exact: false })).toHaveCount(0);
  await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(page.getByText('Nenhum produto ou complemento pendente', { exact: false })).toBeVisible();
  await expect(page.getByText('Vínculos confirmados (1)')).toBeVisible();
  await expect(page.getByText('Risoto Clássico')).toBeVisible();

  await nav.getByRole('button', { name: 'Sincronização' }).click();
  await expect(page.getByRole('heading', { name: 'Histórico e estado de sincronização' })).toBeVisible();
  await expect(page.getByText('Último evento recebido do iFood')).toBeVisible();

  await nav.getByRole('button', { name: 'Recebimentos' }).click();
  await expect(page.getByRole('heading', { name: 'Recebimentos do iFood' })).toBeVisible();
  await page.getByLabel('Forma interna para PIX').selectOption('inativa');
  await expect.poll(() => selectedRule).toMatchObject({ internal_method: 'inativa', internal_active: false });
  await page.getByRole('button', { name: 'Revisar (1)', exact: true }).click();
  await expect(page.getByText('Forma interna desativada')).toBeVisible();
  if (process.env.KOMA_CAPTURE_IFOOD_REVIEW === 'true') await page.screenshot({ path: testInfo.outputPath('recebimentos.png') });
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);

  await nav.getByRole('button', { name: 'Conexão' }).click();
  await page.getByRole('button', { name: 'Desconectar loja' }).click();
  await page.getByRole('button', { name: 'Manter conexão' }).click();
  expect(disconnects).toBe(0);
  await page.getByRole('button', { name: 'Desconectar loja' }).click();
  const pendingQueriesBeforeDisconnect = pendingQueries;
  await page.getByRole('button', { name: 'Confirmar desconexão' }).click();
  await expect(page.getByText('Não conectado', { exact: true })).toBeVisible();
  expect(disconnects).toBe(1);
  await nav.getByRole('button', { name: 'Produtos' }).click();
  await expect(page.getByText(/A fila exige autorização da unidade para Eventos e Pedidos/)).toBeVisible();
  await expect(page.getByText('Nenhum produto ou complemento pendente', { exact: false })).toHaveCount(0);
  expect(pendingQueries).toBe(pendingQueriesBeforeDisconnect);
});

test('separa produção não liberada de produção efetivamente liberada sem CTA falso', async ({ page }) => {
  await mockCashierBackend(page);
  await page.route('**/api/integracoes/canais/ifood/onboarding', route =>
    route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route('**/api/integracoes/canais/ifood', route =>
    route.fulfill({
      json: {
        provider: 'ifood',
        connection: {
          state: 'acao_necessaria',
          activity_state: 'error',
          merchant_id: '6cf96ed2-08fd-4d90-9e06-53966897f2af',
          merchant_name: 'Loja Produção Bloqueada',
          environment: 'production',
          authorization_status: 'authorized',
          authorized_modules: { events: true, order: false, catalog: false },
          module_limitations: ['Módulo order ainda não autorizado para esta loja.'],
          last_event_at: null,
          last_error: 'Ambiente de produção exige autorização efetiva dos módulos Events e Order.',
          auto_accept: false,
          server_managed_credentials: true,
        },
        payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] },
        internal_methods: [],
      },
    }),
  );

  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();

  await expect(page.getByText('Produção NÃO liberada')).toBeVisible();
  await expect(page.getByText(/Confira as permissões de Eventos e Pedidos/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Ativar produção/i })).toHaveCount(0);
});

test('exibe a fila local de produção autorizada sem Catalog e sem ativar o piloto', async ({ page }, info) => {
  await mockCashierBackend(page);
  const merchant = '6cf96ed2-08fd-4d90-9e06-53966897f2af';
  await page.route('**/api/integracoes/canais/ifood/onboarding', route =>
    route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route('**/api/integracoes/canais/ifood', route =>
    route.fulfill({ json: {
      provider: 'ifood',
      connection: {
        state: 'conectado', activity_state: 'idle_no_orders', merchant_id: merchant,
        merchant_name: 'Loja QA', environment: 'production', authorization_status: 'authorized',
        authorized_modules: { events: true, order: true, catalog: false }, module_limitations: [],
        last_event_at: null, last_error: null, auto_accept: false, server_managed_credentials: true,
      },
      payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
    } }));
  await page.route('**/api/integracoes/canais/ifood/catalogo/pendencias?merchant_id=' + merchant, route =>
    route.fulfill({ json: {
      pending_items: [], local_products: [{ id: '11', nome: 'Suco' }], local_modifiers: [],
      links: [{ id: 'lk', merchant_id: merchant, external_path_key: '22222222-2222-2222-2222-222222222222',
        item_kind: 'product', local_id: '11', external_name: 'Suco da casa' }],
    } }));
  const writes: string[] = [];
  page.on('request', request => {
    if (request.url().includes('/canais/ifood') && request.method() !== 'GET') writes.push(request.method());
  });
  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await page.getByRole('navigation', { name: 'Configurações do iFood' }).getByRole('button', { name: 'Produtos' }).click();
  await expect(page.getByText('Suco da casa')).toBeVisible();
  expect(writes).toEqual([]);
  if (process.env.KOMA_CAPTURE_IFOOD_REVIEW === 'true') await page.screenshot({ path: info.outputPath('fila.png') });
});
