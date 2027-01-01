import { randomUUID } from 'node:crypto';
import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test('autorização inativa preserva o vínculo sem oferecer novo pedido de conexão', async ({ page }, info) => {
  await mockCashierBackend(page);
  await page.route('**/api/integracoes/canais/ifood/onboarding', route =>
    route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route('**/api/integracoes/canais/ifood', route => route.fulfill({ json: {
    provider: 'ifood',
    connection: {
      state: 'nao_conectado', activity_state: 'idle_no_orders', merchant_id: null,
      merchant_name: null, environment: 'production', authorization_status: 'authorized',
      authorized_modules: {}, module_limitations: [], last_event_at: null, last_error: null,
      auto_accept: false, server_managed_credentials: true,
    },
    payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await expect(page.getByText('Autorizado · inativo', { exact: true })).toBeVisible();
  await expect(page.getByText(/Peça ao suporte KÔMA para conferir/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Solicitar conexão iFood|Desconectar/ })).toHaveCount(0);
  await page.screenshot({ path: info.outputPath('inativo.png') });
});

test('prontidão local de teste orienta o aceite manual sem exigir Merchant e Catalog', async ({ page }, info) => {
  await mockCashierBackend(page);
  await page.route('**/api/integracoes/canais/ifood/onboarding', route =>
    route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route('**/api/integracoes/canais/ifood', route => route.fulfill({ json: {
    provider: 'ifood',
    connection: {
      state: 'conectado', activity_state: 'idle_no_orders', merchant_id: randomUUID(),
      merchant_name: 'Loja QA', environment: 'test', authorization_status: 'authorized',
      authorized_modules: { order: true, events: true }, order_test_ready: true,
      module_limitations: [], last_event_at: null, last_error: null, auto_accept: false,
      server_managed_credentials: true,
    },
    payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await expect(page.getByText('Pronto para teste', { exact: true })).toBeVisible();
  await expect(page.getByText(/O aceite é manual/)).toBeVisible();
  await page.screenshot({ path: info.outputPath('pronto.png') });
});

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
  await page.route('**/api/integracoes/canais/ifood/operacao', route => route.fulfill({json:{
    authorization_state:'authorized',binding_environment:'test',worker_status:'not_proven',evidence_environment:'unverified',
    checked_at:'2026-12-08T03:46:00Z',last_received_at:'2026-12-08T03:45:00Z',
    last_acknowledged_at:null,last_reference_at:null,last_linked_order_at:null,
    queue:{pending_count:1,retry_pending_count:0,processing_count:0,needs_review_count:0,dead_letter_count:0,oldest_pending_age_seconds:60},
    window_metrics:{sampled_count:1,sample_limit:500,sample_truncated:false,window_hours:24}
  }}));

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
    return route.fulfill({ json: { ...data, connection: { ...data.connection, state: 'nao_conectado', authorization_status: 'not_connected', authorized_modules: {}, merchant_id: null, merchant_name: null } } });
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
  await expect(page.getByRole('heading', { name: 'Situação dos pedidos iFood' })).toBeVisible();
  await expect(page.getByText('Motor não comprovado')).toBeVisible();
  await expect(page.getByText('Evento recebido', {exact:true})).toBeVisible();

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

test('importa apenas novos selecionados após prévia do catálogo de teste e recusa prévia vencida', async ({ page }, info) => {
  await mockCashierBackend(page);
  const merchant = '6cf96ed2-08fd-4d90-9e06-53966897f2af';
  const item = randomUUID();
  const secondItem = randomUUID();
  const scope = { catalog_id: 'c1', preview_id: 'v1' };
  const path = '**/api/integracoes/canais/ifood';
  let writes = 0;
  await page.route(path + '/onboarding', route =>
    route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route(path, route => route.fulfill({ json: {
    provider: 'ifood',
    connection: {
      state: 'conectado', activity_state: 'idle_no_orders', merchant_id: merchant,
      merchant_name: 'Loja QA', environment: 'test', authorization_status: 'authorized',
      authorized_modules: { events: true, order: true, catalog: true }, catalog_query_enabled: true,
      module_limitations: [], last_event_at: null, last_error: null, auto_accept: false, server_managed_credentials: true,
    },
    payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  await page.route(path + '/catalogo/pendencias?merchant_id=' + merchant, route =>
    route.fulfill({ json: { pending_items: [], links: [], local_products: [], local_modifiers: [] } }));
  await page.route(path + '/catalogo/importacao/ifood', route => {
    expect(route.request().postDataJSON()).toEqual({ merchant_id: merchant });
    return route.fulfill({ json: {
      ...scope,
      new: [{ external_path_key: item, name: 'Suco de caju', price: 8.5, category_name: 'Bebidas' },
        { external_path_key: secondItem, name: 'Tapioca', price: 12, category_name: 'Lanches' }],
      updates: [{ name: 'Pão de queijo', changes: { price: { local: 5, external: 7 } } }],
      unavailable: [], existing: [], unlinked: [], conflicts: [{ name: 'Água', reason: 'invalid_price' }],
    } });
  });
  await page.route(path + '/catalogo/importacao/ifood/aplicar', route => {
    expect(route.request().postDataJSON()).toEqual({ merchant_id: merchant, ...scope, external_path_keys: [item] });
    writes++;
    return writes === 1 ? route.fulfill({ status: 409, json: {} }) : route.fulfill({ json: { created: 1, skipped_existing: 0 } });
  });
  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await page.getByRole('navigation', { name: 'Configurações do iFood' }).getByRole('button', { name: 'Produtos' }).click();
  const region = page.getByRole('region', { name: 'Importar do iFood' });
  for (let i = 0; i < 2; i++) {
    await region.getByRole('button', { name: 'Consultar cardápio' }).press('Enter');
    const submit = region.getByRole('button', { name: /Importar selecionados/ });
    await expect(submit).toBeDisabled();
    await region.getByText('Divergências (1)').click();
    await expect(region.getByText(/KÔMA R.*5,00.*iFood R.*7,00/)).toBeVisible();
    await region.getByRole('checkbox', { name: /Suco de caju/ }).check();
    await expect(submit).toHaveText('Importar selecionados (1)');
    expect(writes).toEqual(i);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    if (i === 0 && process.env.KOMA_CAPTURE_IFOOD_REVIEW === 'true') {
      await region.getByRole('checkbox', { name: /Suco de caju/ }).evaluate(el => el.scrollIntoView({ block: 'center' }));
      await page.screenshot({ path: info.outputPath('previa.png') });
    }
    await submit.click();
    if (i === 0) await expect(region.getByRole('alert')).toContainText('O catálogo mudou');
  }
  await expect(region.getByRole('status')).toContainText('1 produto criado e pausado');
  expect(writes).toBe(2);
});

test('não consulta a fila com identificador de unidade vazio', async ({ page }) => {
  await mockCashierBackend(page);
  await page.route('**/api/integracoes/canais/ifood/onboarding', route =>
    route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route('**/api/integracoes/canais/ifood', route => route.fulfill({ json: {
    provider: 'ifood',
    connection: {
      state: 'conectado', activity_state: 'idle_no_orders', merchant_id: '  ', merchant_name: 'Loja QA',
      environment: 'test', authorization_status: 'authorized',
      authorized_modules: { events: true, order: true, catalog: false },
      module_limitations: [], last_event_at: null, last_error: null, auto_accept: false, server_managed_credentials: true,
    },
    payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  let reads = 0;
  page.on('request', req => { if (req.url().includes('/catalogo/pendencias')) reads++; });
  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await page.getByRole('navigation', { name: 'Configurações do iFood' }).getByRole('button', { name: 'Produtos' }).click();
  await expect(page.getByText(/A fila exige autorização da unidade/)).toBeVisible();
  expect(reads).toBe(0);
});

test('busca a integração e consulta avaliações e vendas D-1 apenas sob demanda', async ({ page }) => {
  await mockCashierBackend(page);
  const base = '**/api/integracoes/canais/ifood';
  const checked_at = '2026-12-27T13:30:00Z';
  await page.route(base + '/onboarding', route => route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route(base, route => route.fulfill({ json: {
    provider: 'ifood',
    connection: {
      state: 'conectado', activity_state: 'idle_no_orders', environment: 'test',
      merchant_id: '6cf96ed2-08fd-4d90-9e06-53966897f2af', authorization_status: 'authorized',
      authorized_modules: { events: true, order: true, merchant: true, review: true, analytics: true },
      review_query_enabled: true, analytics_query_enabled: true, auto_accept: false,
    },
    payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  const reads: string[] = [];
  await page.route(base + '/reviews?*', route => {
    reads.push(route.request().method());
    return route.fulfill({ json: {
      environment: 'test', checked_at, page: 1, pages: 1,
      rows: [{id: 'qa', score: 5, status: 'NOT_REPLIED', visibility: 'PUBLIC', comment: 'Gostei!', suggested_reply: 'Obrigado!'}],
    } });
  });
  await page.route(base + '/analytics?*', route => {
    reads.push(route.request().method());
    return route.fulfill({ json: {
      environment: 'test', checked_at, page: 1, pages: 1, reference_date: '2026-12-26', period: 'D-1',
      rows: [{sales_channel: 'IFOOD', order_status: 'CONCLUDED', orders: 4, gmv: null}],
    } });
  });
  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('searchbox', { name: 'Buscar integração' }).fill('avaliacoes');
  await page.getByRole('button', { name: 'Abrir Canais iFood' }).press('Enter');
  await page.getByRole('navigation', { name: 'Configurações do iFood' }).getByRole('button', { name: 'Sincronização' }).click();
  expect(reads).toEqual([]);
  await page.getByText('Consultar avaliações').click();
  await page.getByText('Ver sugestão de resposta').click();
  await expect(page.getByText('Obrigado!', { exact: true })).toBeVisible();
  await page.getByText('Consultar vendas').click();
  await expect(page.getByText(/Dia consultado 26\/12\/2026/)).toBeVisible();
  await expect(page.getByText(/4 pedidos · GMV indisponível/)).toBeVisible();
  expect(reads).toEqual(['GET', 'GET']);
});

test('exibe importação rica (fotos, pizza, combo, horários, canais) e publica bidirecional com revisão e conflito 409', async ({ page }, info) => {
  await mockCashierBackend(page);
  const merchant = '6cf96ed2-08fd-4d90-9e06-53966897f2af';
  const itemPizza = randomUUID();
  const linkedItem = '22222222-2222-2222-2222-222222222222';
  const base = '**/api/integracoes/canais/ifood';
  const previewHash = 'a'.repeat(64);
  let publishAttempts = 0;

  await page.route(base + '/onboarding', route =>
    route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route(base, route => route.fulfill({
    json: {
      provider: 'ifood',
      connection: {
        state: 'conectado',
        activity_state: 'idle_no_orders',
        merchant_id: merchant,
        merchant_name: 'Loja QA Sandbox',
        environment: 'test',
        authorization_status: 'authorized',
        authorized_modules: { events: true, order: true, merchant: true, catalog: true },
        catalog_query_enabled: true,
        module_limitations: [],
        last_event_at: null,
        last_error: null,
        auto_accept: false,
        server_managed_credentials: true,
      },
      payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] },
      internal_methods: [],
    },
  }));
  await page.route(base + '/catalogo/pendencias?merchant_id=' + merchant, route =>
    route.fulfill({
      json: {
        pending_items: [],
        links: [{
          id: 'lk-1',
          merchant_id: merchant,
          external_path_key: linkedItem,
          item_kind: 'product',
          local_id: 'prod-101',
          external_name: 'Burger Clássico iFood',
          external_code: 'prod-101',
        }],
        local_products: [{ id: 'prod-101', nome: 'Burger Clássico KÔMA', preco: 32 }],
        local_modifiers: [],
      },
    }));
  await page.route(base + '/catalogo/importacao/ifood', route =>
    route.fulfill({
      json: {
        catalog_id: 'c1',
        preview_id: previewHash,
        new: [],
        unlinked: [{
          external_path_key: itemPizza,
          reason: 'structure_requires_review',
          name: 'Pizza Meio a Meio',
          category_name: 'Pizzas',
          price: 45,
          structure_type: 'PIZZA',
          image_url: 'https://static-images.ifood.com.br/image/upload/t_high/pratos/pizza.jpg',
          shifts: [{ days_label: 'Sex, Sáb, Dom', start_time: '18:00', end_time: '23:30' }],
          channel_contexts: [
            { context: 'DEFAULT', price: 45, status: 'AVAILABLE' },
            { context: 'WHITELABEL', price: 42, status: 'AVAILABLE' },
          ],
          pizza_fractions: {
            max_flavors: 2,
            min_flavors: 1,
            matrix: [{ size_name: 'Grande', flavor_name: 'Calabresa', exact_price: 45 }],
          },
          review_notes: ['Item possui horário de exibição específico no iFood.'],
          groups: [],
        }],
        updates: [],
        unavailable: [],
        existing: [],
        conflicts: [],
      },
    }));
  await page.route(base + '/catalogo/publicacao/previa', route =>
    route.fulfill({
      json: {
        action: 'update_price',
        catalog_id: 'c1',
        environment: 'test',
        preview_id: previewHash,
        noop: false,
        requires_explicit_confirmation: true,
        conflicts: [],
        summary: {
          item_id: linkedItem,
          item_name: 'Burger Clássico iFood',
          context: 'DEFAULT',
          field: 'price',
          before: { price: 32, status: 'AVAILABLE' },
          after: { price: 36.5, status: 'AVAILABLE' },
          local_menu_unchanged: true,
        },
      },
    }));
  await page.route(base + '/catalogo/publicacao/aplicar', route => {
    publishAttempts++;
    if (publishAttempts === 3) return route.fulfill({ status: 502, json: {} });
    if (publishAttempts === 1) {
      return route.fulfill({ status: 409, json: { detail: 'O catálogo remoto mudou desde a prévia.' } });
    }
    return route.fulfill({
      json: {
        action: 'update_price',
        applied: true,
        noop: false,
        readback_status: 'matched',
      },
    });
  });

  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await page.getByRole('navigation', { name: 'Configurações do iFood' }).getByRole('button', { name: 'Produtos' }).click();

  // 1. Verifica importação rica na UI
  const importRegion = page.getByRole('region', { name: 'Importar do iFood' });
  await importRegion.getByRole('button', { name: 'Consultar cardápio' }).click();
  await importRegion.getByText('Revisão manual (1)').click();
  await expect(importRegion.getByText('Pizza Meio a Meio')).toBeVisible();
  await expect(importRegion.getByRole('checkbox', { name: /Pizza Meio a Meio/ })).toHaveCount(0);
  await expect(importRegion.getByRole('button', { name: /Importar selecionados/ })).toHaveCount(0);
  await expect(importRegion.getByText('Foto validada')).toBeVisible();
  await expect(importRegion.getByText(/Sex, Sáb, Dom 18:00–23:30/)).toBeVisible();
  await expect(importRegion.getByText(/Canais iFood: DEFAULT/)).toBeVisible();
  await expect(importRegion.getByText(/Frações: até 2 sabores/)).toBeVisible();

  // 2. Verifica saída bidirecional com revisão explícita e resolução de conflito 409
  const publishRegion = page.getByRole('region', { name: 'Publicar no iFood' });
  await publishRegion.getByLabel('Novo preço no iFood').fill('36.50');
  await publishRegion.getByRole('button', { name: 'Gerar prévia de publicação' }).click();
  await expect(publishRegion.getByText(/Antes no iFood: R.*32,00/)).toBeVisible();
  await expect(publishRegion.getByText(/Depois no iFood: R.*36,50/)).toBeVisible();
  const confirmBtn = publishRegion.getByRole('button', { name: 'Confirmar e publicar no iFood' });
  await expect(confirmBtn).toBeDisabled();
  await publishRegion.getByRole('checkbox').check();
  await expect(confirmBtn).toBeEnabled();
  await confirmBtn.click();

  // Conflito 409 -> recarrega prévia -> confirma e publica
  await expect(publishRegion.getByRole('alert')).toContainText('O catálogo remoto mudou');
  await publishRegion.getByRole('button', { name: 'Recarregar prévia atualizada' }).click();
  await publishRegion.getByRole('checkbox').check();
  await publishRegion.getByRole('button', { name: 'Confirmar e publicar no iFood' }).click();
  await expect(publishRegion.getByRole('status')).toContainText('releitura confirmada');
  expect(publishAttempts).toBe(2);
  await publishRegion.getByRole('button', { name: 'Gerar prévia de publicação' }).click();
  await publishRegion.getByRole('checkbox').check();
  await confirmBtn.click();
  await expect(publishRegion.getByRole('alert')).toContainText('Não repita o envio');
  await expect(confirmBtn).toHaveCount(0);
  await expect(publishRegion.getByRole('status')).toHaveCount(0);
  await expect(publishRegion.getByRole('button')).toHaveCount(0);
  await expect(publishRegion.getByRole('alert')).toBeFocused();
  await expect(publishRegion.getByRole('alert')).toBeInViewport({ratio:1});
  if (process.env.KOMA_CAPTURE_IFOOD_REVIEW === 'true') {
    await page.screenshot({path: info.outputPath('catalogo-incerto.png')});
  }
  expect(publishAttempts).toBe(3);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth + 1)).toBe(true);
});

test('prepara produto simples com foto e categoria sem publicar candidato (fixture)', async ({ page }) => {
  await mockCashierBackend(page);
  const merchant = randomUUID();
  const base = '**/api/integracoes/canais/ifood';
  let previewBody: unknown;
  let applyCalls = 0;
  await page.route(base + '/onboarding', route => route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route(base, route => route.fulfill({ json: {
    provider: 'ifood', connection: {
      state: 'conectado', activity_state: 'idle_no_orders', merchant_id: merchant,
      merchant_name: 'Loja QA', environment: 'test', authorization_status: 'authorized',
      authorized_modules: { events: true, order: true, merchant: true, catalog: true },
      catalog_query_enabled: true, module_limitations: [], auto_accept: false, server_managed_credentials: true,
    }, payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  await page.route(base + '/catalogo/pendencias?merchant_id=' + merchant, route => route.fulfill({ json: {
    pending_items: [], links: [], local_products: [{ id: 'local-1', nome: 'Produto Teste', preco: 9.9 }], local_modifiers: [],
  } }));
  await page.route(base + '/catalogo/publicacao/previa', route => {
    previewBody = route.request().postDataJSON();
    return route.fulfill({ json: {
      action: 'create_simple_item', catalog_id: 'c1', environment: 'test', preview_id: 'a'.repeat(64),
      noop: false, requires_explicit_confirmation: true, conflicts: [],
      summary: { name: 'Produto Teste', category_name: 'Teste Homologação', create_category: true,
        ifood_price: 9.9, local_price: 9.9, photo_sha256: 'b'.repeat(64) },
    } });
  });
  await page.route(base + '/catalogo/publicacao/aplicar', route => {
    applyCalls++;
    const body = route.request().postDataJSON();
    expect(body).toMatchObject({ ...previewBody as object, confirm_explicit: true, preview_id: 'a'.repeat(64) });
    return route.fulfill({ json: { action: 'create_simple_item', applied: true, noop: false, readback_status: 'matched' } });
  });
  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await page.getByRole('navigation', { name: 'Configurações do iFood' }).getByRole('button', { name: 'Produtos' }).click();
  const region = page.getByRole('region', { name: 'Publicar no iFood' });
  await region.getByLabel('Operação de publicação iFood').selectOption('create_simple_item');
  await region.getByLabel('Nome da categoria no iFood').fill('Teste Homologação');
  await region.getByLabel('Novo preço no iFood').fill('9,90');
  await expect(region.getByRole('button', { name: 'Gerar prévia de publicação' })).toBeDisabled();
  // Original synthetic PNG of an apple, no external source.
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAIAAAACACAIAAABMXPacAAADhUlEQVR42u2dLU8dURCGl+FaLAYECH4Aoj+ilfiKGgxJDbmShKSS1DSpwVTgke2PqGhSiyiiiNZWVbSp2GRzcz+2e8+Z7/O+igC5mXmfmdndc3LP7vz+8bWD7ESwAAAAAAIAAIAAAAAgAAAACAAAAAIAAIAAAAAgAEivWVPZvrq73vSnDy+vTULaSb8jNmK6BxiZARRYr4+B4L7cJzQH4Or1Ja93CgxSjaAewPdne7wfKzqLKF/54zkAag9A0PLP2QGHn39FuQCkHUFcDBQeBTIAWDt/6hnoPIhlXgvqHXS+FJEWwJt3b1fddLgYFx7AVvc/Vi7jOQC3obrlP8wfAIDaAxCo/GMDiLv8gBHkSMH2A75czIef73f/rv7D2R/quu70/Q0A8Du+qLXuDwCW5JmHUwCbfC8D4JmEOwD/tb7YfZ8YvACY4jsXAFckXADYyv1NJLZ13wkDYwDF1q+SKANgjsEMAJf1jDLBQHDfNiqC+7axEdy3jVD1GrCY2/GL5/0P3z5+cohB7XqgB2Bwf7B+UQ4x6DCglH0dKGZSzmRt+Y/8Pj0D8uB+ywwoQReHZoAdMWORWuFMmTA+p5BoE1DEts3EACMo4wjKV/5yeaED0nVA1vIXyg4dkPc2FDIAMNKhU9Y7fS5Ni04hdABGEACoaXzChJg/rgFMGY6bXI7lPuNlACPIWAZfU+2L3fmmfGYA8B0jCAAgAAAACAAAAAKARAACfT3aT6boAIwgAIDyAGjhMsCbIzoAIwgAMIUMs0MHpOuAp8eH/fl5SrP25+dPjw+8nznjtb6Fmu3TPDg68dUBS+7na4KljLiqjeRqPxODtbmwMCAh9xtRfe4kGkGOJhjPopIBSfOPzmBK/DUMSKH74jKYHnkxA/KWSUT3DUZQAfBYDAqiLWsCyldTseKkxLmFiJDSZ+g8NmokT7dRzWyz/Xlz26z1vcoP7WNcgTDEwGh92footVyAHiZh1bGVEstwCt0g4Xvx9kDtuaFCS6FCGIRKvmZzhuHgVtHlaBYSoqOmcmuM5+RctS2BiTzUhnv9xiTb0cUNbsuwbAuTq2hac7+TOLw7fSvwlho5jy+3+53o8fXJWkGosDTeHxCahHRD673AIRwGnVlq8Bor5ySUr2HGL3JzAsPwxsHXyzzVePi5VQvwQudKKs5vi4O9UTuf8A0ZAAAACAAAAAIAAIAM9A9jAJI0QP8nQwAAAABJRU5ErkJggg==', 'base64');
  await region.getByLabel('Foto do produto no iFood').setInputFiles({ name: 'teste.png', mimeType: 'image/png', buffer: bytes });
  await region.getByRole('button', { name: 'Gerar prévia de publicação' }).click();
  expect(previewBody).toMatchObject({
    action: 'create_simple_item', merchant_id: merchant,
    payload: { local_product_id: 'local-1', category_name: 'Teste Homologação', price: '9.90',
      image_data: 'data:image/png;base64,' + bytes.toString('base64') },
  });
  await expect(region.getByText(/Categoria: Teste Homologação/)).toBeVisible();
  await expect(region.getByText(/Rascunho de homologação/)).toBeVisible();
  await expect(region.getByRole('button', { name: 'Confirmar e publicar no iFood' })).toHaveCount(0);
  expect(applyCalls).toBe(0);
});

test('prepara preço e pausa de complemento vinculado sem publicar candidato (fixture)', async ({ page }) => {
  await mockCashierBackend(page);
  const merchant = randomUUID(), item = randomUUID(), option = randomUUID();
  const base = '**/api/integracoes/canais/ifood';
  let pending: any;
  let attempts = 0;
  await page.route(base + '/onboarding', route => route.fulfill({ json: { status: 'not_started', id: null, binding: null } }));
  await page.route(base, route => route.fulfill({ json: {
    provider: 'ifood', connection: {
      state: 'conectado', activity_state: 'idle_no_orders', merchant_id: merchant, merchant_name: 'Loja QA',
      environment: 'test', authorization_status: 'authorized', authorized_modules: { events: true, order: true, merchant: true, catalog: true },
      catalog_query_enabled: true, module_limitations: [], auto_accept: false, server_managed_credentials: true,
    }, payment_mappings: { prepaid: [], collect_on_delivery: [], review: [] }, internal_methods: [],
  } }));
  await page.route(base + '/catalogo/pendencias?merchant_id=' + merchant, route => route.fulfill({json:{
    pending_items: [], links: [
      { id:'option-1', item_kind:'option', local_id:'modifier-1', external_path_key:item+'/'+option, external_name:'Complemento Teste' }
    ], local_products:[], local_modifiers:[],
  }}));
  await page.route(base + '/catalogo/publicacao/previa', route => {
    pending=route.request().postDataJSON();
    const price=pending.action==='update_option_price';
    expect(pending.merchant_id).toBe(merchant);
    expect(pending.payload).toMatchObject({ external_item_id:item, external_option_id:option, context:'DEFAULT' });
    expect(pending.payload[price?'price':'status']).toBe(price?'3.25':'UNAVAILABLE');
    return route.fulfill({json:{action:pending.action, catalog_id:'c1', environment:'test', preview_id:'c'.repeat(64),
      noop:false, conflicts:[], requires_explicit_confirmation:true, summary:{item_name:'Complemento Teste', context:'DEFAULT',
        before:{price:0,status:'AVAILABLE'}, after:{price:price?3.25:0,status:price?'AVAILABLE':'UNAVAILABLE'}}}});
  });
  await page.route(base + '/catalogo/publicacao/aplicar', route => {
    attempts++;
    expect(route.request().postDataJSON()).toMatchObject({...pending,preview_id:'c'.repeat(64),confirm_explicit:true});
    return route.fulfill({json:{applied:true,noop:false,readback_status:'matched'}});
  });
  await seedCashierSession(page);
  await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab', { name: 'Canais' }).click();
  await page.getByRole('navigation', { name: 'Configurações do iFood' }).getByRole('button', { name: 'Produtos' }).click();
  const region=page.getByRole('region',{name:'Publicar no iFood'});
  for (const action of ['update_option_price','update_option_status']) {
    await region.getByLabel('Operação de publicação iFood').selectOption(action);
    await region.getByLabel('Complemento vinculado no iFood').selectOption(item+'/'+option);
    if (action==='update_option_price') await region.getByLabel('Novo preço no iFood').fill('3,25');
    else await region.getByLabel('Disponibilidade no iFood').selectOption('UNAVAILABLE');
    await region.getByRole('button',{name:'Gerar prévia de publicação'}).click();
    await expect(region.getByText('Complemento Teste',{exact:true}).last()).toBeVisible();
    await expect(region.getByText(/Rascunho de homologação/)).toBeVisible();
    await expect(region.getByRole('button',{name:'Confirmar e publicar no iFood'})).toHaveCount(0);
  }
  expect(attempts).toBe(0);
});

test('prepara grupo e dois complementos com fotos sem IDs manuais (fixture C2)', async ({ page }) => {
  await mockCashierBackend(page);
  const merchant=randomUUID(),base='**/api/integracoes/canais/ifood';
  let pending: any;let applyCount=0;
  await page.route(base+'/onboarding',r=>r.fulfill({json:{status:'not_started',id:null,binding:null}}));
  await page.route(base,r=>r.fulfill({json:{provider:'ifood',connection:{
    state:'conectado',activity_state:'idle_no_orders',merchant_id:merchant,merchant_name:'Loja QA',environment:'test',
    authorization_status:'authorized',authorized_modules:{events:true,order:true,merchant:true,catalog:true},
    catalog_query_enabled:true,module_limitations:[],auto_accept:false,server_managed_credentials:true
  },payment_mappings:{prepaid:[],collect_on_delivery:[],review:[]},internal_methods:[]}}));
  await page.route(base+'/catalogo/pendencias?merchant_id='+merchant,r=>r.fulfill({json:{
    pending_items:[],links:[],local_products:[{id:'prod-c2',nome:'Produto Teste',preco:9.90,
      grouped_options:[{nome:'Grupo Teste',options:[
        {id:'opt-local-a',nome:'Complemento A',preco:1,ativo:true},
        {id:'opt-local-b',nome:'Complemento B',preco:0,ativo:false}
      ]}]}],local_modifiers:[],
  }}));
  await page.route(base+'/catalogo/publicacao/previa',r=>{
    pending=r.request().postDataJSON();
    expect(pending).toMatchObject({merchant_id:merchant,action:'create_grouped_item',payload:{
      category_name:'Teste Homologação',local_product_id:'prod-c2',
    }});
    expect(Object.keys(pending.payload.option_photos).sort()).toEqual(['opt-local-a','opt-local-b']);
    expect(Object.values(pending.payload.option_photos).every(v=>String(v).startsWith('data:image/png;base64,'))).toBe(true);
    return r.fulfill({json:{action:'create_grouped_item',catalog_id:'c2',environment:'test',preview_id:'e'.repeat(64),
      noop:false,conflicts:[],requires_explicit_confirmation:true,summary:{name:'Produto Teste',
      category_name:'Teste Homologação',ifood_price:9.90,photo_sha256:'a'.repeat(64),
      group:{name:'Grupo Teste',min:0,max:2,options:[
        {name:'Complemento A',price:1,status:'AVAILABLE'},
        {name:'Complemento B',price:0,status:'UNAVAILABLE'}]}}}});
  });
  await page.route(base+'/catalogo/publicacao/aplicar',r=>{
    applyCount++;expect(r.request().postDataJSON()).toMatchObject({...pending,preview_id:'e'.repeat(64),confirm_explicit:true});
    return r.fulfill({json:{applied:true,noop:false,readback_status:'matched'}});
  });
  await seedCashierSession(page);await page.goto('/?view=caixa&go=config_integracoes');
  await page.getByRole('tab',{name:'Canais'}).click();
  await page.getByRole('navigation',{name:'Configurações do iFood'}).getByRole('button',{name:'Produtos'}).click();
  const region=page.getByRole('region',{name:'Publicar no iFood'});
  await region.getByLabel('Operação de publicação iFood').selectOption('create_grouped_item');
  await region.getByLabel('Nome da categoria no iFood').fill('Teste Homologação');
  const buffer=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAIAAAABc2X6AAABgElEQVR42u3cPWrDQBCGYWvwNQIBQ27hu7hN6QOkygFcps1d0vgMBkMguUJ6d2YbOav52d1B71YCw848+rSSjGRPf7/nzZqGbFY2AAMGDBgwYMCAAUeNbctiX4fj3Ef7z1ObHqboLw8PkF3wgWAFtQE7BGykhrJlZK37bM4JuzcXEbWk0DrOLym0jlUki9arliTSulTkXnrseO11JZ3WWJ1DOkO8lh5IOEm86k5IGPDaweMsYF0/JAwYMGDAgAEnAjd76hXUDwkDBjzQMlZ0QsJ5Qtb1QMJJQlZXly5Ve2k5pDOEbKwo3TtoXMv0Usv39XLf/nn/iNY+vb3et593L+3ApbMcoeZSW46l8mXgOWooe46qY4uvtrI/X219bwsSrp/RK2rFjqvJuQqs0FrYlmPkX3P4+9Jl9w/wvguhJ7iLynrSUl/0Go+aPsVxrvG1yy5LI5vre/O80xqc6nwvPbjTB9wY77KmYn/Go94LceeLiT89AAwYMGDAgAEDBuwzboKboy+iU8MYAAAAAElFTkSuQmCC','base64');
  const bufferA=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAIAAAABc2X6AAABG0lEQVR42u3cu23DMBAAUJPIIAYCZJq0GcATZIAUgYsM4AkyQNoMkRkCGEjhFdK7cGMIMMyfJAp616kQj088UipEhv/Tz2ZNETcrC2BgYGBgYOD54qG+id3hY8oef76+zTnCE2vrM8ZlaevzxsVpK7NbpYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGBgYGbRsnPpX/H3x66funG9vEp666QtW9pQN1/f82lfX9+ub5MZ8eagR1knUubVXSxsoynN9/KmGhOKulOJm1K3K1tryXggqW/23rOGOH+zYk9jM1b7Fmb/eHR4aI97pdWP/LicguttsRPgG8yp8KoZwAUP4Xx1ovg0ANgYGBgYGBgYOA2cQafs01YBd9VpgAAAABJRU5ErkJggg==','base64');
  const bufferB=Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAFAAAABQCAIAAAABc2X6AAABQElEQVR42u2cy40CMRAF7RZ5sBISqREA+XEmBqRFHEiBOwcS8KfdH7kcgLtr6o3HPnjq530vOw0pmw2AAQYYYIABBnhD4OftuhHwj9aFmUjbhtleMobN1ypjyRj2+BRZShZ3WmNmIu23r7KRjGHXbbOBZAx7n4pWS5ZQtAbMRDrGEX+dZAwH0LtUMoZj6F0nWcLSLmIm0vFCqDsnhuN9SHRnlvi0uvMT6ZB6FatgOKperVoYDqxXpaLkop2vS6TD652sjuEMemd6wHASvcOdSF7asX6IdCq9A11hOJve3t4wnFBvV4eH1gdzvGxk+PX/SAHT0ifvMMCllL/TOQVMS5+iOFd82r5IR2Zu760OXJgOtWj3aqgzN8QdyYfjVrWuxBvAq7xTdek/AIafwrr1ovLTA4ABBhhggAEGGGCAdcYXC+mVyEsZE68AAAAASUVORK5CYII=','base64');
  await region.getByLabel('Foto do produto no iFood').setInputFiles({name:'produto.png',mimeType:'image/png',buffer});
  await region.getByLabel('Foto do complemento Complemento A').setInputFiles({name:'a.png',mimeType:'image/png',buffer:bufferA});
  const preview=region.getByRole('button',{name:'Gerar prévia de publicação'});
  await expect(preview).toBeDisabled();
  await region.getByLabel('Foto do complemento Complemento B').setInputFiles({name:'b.png',mimeType:'image/png',buffer:bufferB});
  await preview.click();
  await expect(region.getByText(/Complemento B · R.*0,00 · UNAVAILABLE/)).toBeVisible();
  await expect(region.getByText(/Rascunho de homologação/)).toBeVisible();
  await expect(region.getByRole('button',{name:'Confirmar e publicar no iFood'})).toHaveCount(0);
  expect(applyCount).toBe(0);
});
