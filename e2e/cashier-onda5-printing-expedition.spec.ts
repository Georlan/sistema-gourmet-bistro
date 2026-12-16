import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const API_ORIGIN = process.env.VITE_API_URL || 'http://127.0.0.1:8000';

async function expectNoHorizontalOverflow(page: Page) {
  const dims = await page.evaluate(() => ({
    viewport: window.innerWidth,
    doc: document.documentElement.scrollWidth,
    body: document.body.scrollWidth,
  }));
  expect(dims.doc).toBeLessThanOrEqual(dims.viewport + 1);
  expect(dims.body).toBeLessThanOrEqual(dims.viewport + 1);
}

test('Equipamentos e Impressão exibe sequência de 4 passos, abre destinos em 1 toque e separa Cozinha', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_active_tab', 'impressao_salao');
    sessionStorage.setItem('koma_active_subtab', 'impressao');
    const granted = Object.assign(new EventTarget(), { state: 'granted' });
    Object.defineProperty(navigator, 'permissions', {
      configurable: true,
      value: { query: async () => granted },
    });
  });

  await page.route('http://127.0.0.1:17654/agent/identity', (route) =>
    route.fulfill({ json: { service: 'koma-print-agent', status: 'ready', agent_id: 'agent-e2e' } }),
  );
  await page.route('**/api/print-agents/destination-routes', (route) =>
    route.fulfill({
      json: {
        revision: 3,
        routes: [{ destination: 'COZINHA', agent_id: 'agent-e2e', printer_endpoint_id: 'ep-1' }],
        endpoints: [
          { agent_id: 'agent-e2e', printer_endpoint_id: 'ep-1', label: 'Termica E2E', online: true, eligible: true, transport: 'usb_direct', port_label: 'USB' },
        ],
        available_destinations: ['CAIXA', 'COZINHA', 'BAR', 'ENTREGA'],
      },
    }),
  );

  await page.goto('/?view=caixa');

  const flowSection = page.getByRole('region', { name: 'Equipamentos e impressão' });
  await expect(flowSection).toBeVisible();
  await expect(flowSection).toContainText('Status e diagnóstico do agente');
  await expect(flowSection).toContainText('Praças e destinos');
  await expect(flowSection).toContainText('Teste controlado');
  await expect(flowSection).toContainText('Fila de jobs');
  await expect(flowSection).toContainText('não confirma saída física no papel');
  await expect(flowSection.getByRole('button', { name: 'Abrir fila da Cozinha' })).toBeVisible();

  await flowSection.getByRole('button', { name: 'Abrir destinos' }).click();
  await expect(page.getByRole('combobox', { name: 'Cozinha', exact: true })).toBeVisible();

  await expectNoHorizontalOverflow(page);
});

test('Agendados, Retiradas e Entregas destacam janela de preparo e modo parceiro sem segunda fila', async ({ page }) => {
  const now = Date.now();
  const nowIso = new Date(now).toISOString();
  const prepStartIso = new Date(now + 45 * 60_000).toISOString();
  const scheduledIso = new Date(now + 90 * 60_000).toISOString();

  const orders = [
    {
      id: 'onda5-sched-pickup',
      restaurante_id: 99001,
      mesa_id: null,
      garcom_id: 'caixa-e2e',
      tipo: 'Retirada',
      identificador: 'Clara Agendada',
      numero_pedido: 611,
      fechada: false,
      valor_pago: 64,
      online_payment_status: 'approved',
      confirmed_payment_method: 'pix',
      criado_em: nowIso,
      delivery_status: 'aceito',
      delivery_telefone: '85999990011',
      delivery_taxa: 0,
      delivery_forma_pagamento: 'pix',
      scheduled_for: scheduledIso,
      ifood_preparation_starts_at: prepStartIso,
      lancamentos: [{ id: 'l-611', origem: 'cardapio', timestamp: nowIso }],
      itens: [{ id: 'i-611', produto_id: '101', preco_unit: 64, status: 'preparando', pago: true, produto: { id: '101', nome: 'Combo Executivo', preco: 64, ativo: true } }],
    },
    {
      id: 'onda5-quick-pickup',
      restaurante_id: 99001,
      mesa_id: null,
      garcom_id: 'caixa-e2e',
      tipo: 'Retirada',
      identificador: 'Balcão',
      numero_pedido: 612,
      fechada: false,
      valor_pago: 0,
      criado_em: nowIso,
      delivery_status: 'pronto',
      delivery_telefone: '',
      delivery_taxa: 0,
      delivery_forma_pagamento: 'dinheiro',
      lancamentos: [{ id: 'l-612', origem: 'caixa', timestamp: nowIso }],
      itens: [{ id: 'i-612', produto_id: '102', preco_unit: 20, status: 'pronto', pago: false, produto: { id: '102', nome: 'Suco', preco: 20, ativo: true } }],
    },
    {
      id: 'onda5-partner-delivery',
      restaurante_id: 99001,
      mesa_id: null,
      garcom_id: 'caixa-e2e',
      tipo: 'Delivery',
      identificador: 'Marcos Parceiro',
      numero_pedido: 613,
      fechada: false,
      valor_pago: 0,
      criado_em: nowIso,
      delivery_status: 'pronto',
      delivery_telefone: '85999990022',
      delivery_endereco: 'Av. Beira Mar, 1200',
      delivery_taxa: 8,
      delivery_forma_pagamento: 'dinheiro',
      scheduled_for: scheduledIso,
      delivered_by: 'marketplace',
      source: { channel: 'ifood' },
      lancamentos: [{ id: 'l-613', origem: 'cardapio', timestamp: nowIso }],
      itens: [{ id: 'i-613', produto_id: '103', preco_unit: 72, status: 'pronto', pago: false, produto: { id: '103', nome: 'Pizza Grande', preco: 72, ativo: true } }],
    },
  ];

  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.route(`${API_ORIGIN}/comandas/detalhes/todos`, (route) => route.fulfill({ json: orders }));
  await page.route(`${API_ORIGIN}/comandas/delivery/ativos`, (route) => route.fulfill({ json: orders }));
  await page.route(`${API_ORIGIN}/comandas/delivery/retiradas/concluidas-recentes`, (route) => route.fulfill({ json: [] }));
  await page.route(`${API_ORIGIN}/comandas/delivery/entregas/concluidas-recentes`, (route) => route.fulfill({ json: [] }));

  await page.goto('/?view=caixa');

  const filterScheduledBtn = page.getByRole('button', { name: /Filtrar agendados/ });
  await expect(filterScheduledBtn).toBeVisible();

  const mobilePickupTab = page.locator('.orders-mobile-stages').getByRole('tab', { name: /Retiradas/ });
  if (await mobilePickupTab.isVisible()) {
    await mobilePickupTab.click();
  }

  await expect(page.getByText('Aguarde o horário de preparo').first()).toBeDisabled();

  await filterScheduledBtn.click();
  await expect(page.getByRole('button', { name: 'Ver toda a fila' })).toBeVisible();
  await expect(page.getByText('Clara Agendada')).toBeVisible();
  await expect(page.getByText('Venda rápida')).toHaveCount(0);

  const mobileDeliveryTab = page.locator('.orders-mobile-stages').getByRole('tab', { name: /Entregas/ });
  if (await mobileDeliveryTab.isVisible()) {
    await mobileDeliveryTab.click();
  }
  await expect(page.getByText('Marcos Parceiro')).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.locator('.cashier-subnav').getByRole('button', { name: 'Entregas', exact: true }).click();
  const deliveriesWorkspace = page.locator('#cashier-deliveries-workspace');
  await expect(deliveriesWorkspace).toBeVisible();
  await expect(deliveriesWorkspace).toContainText('Agendado para');
  await expect(deliveriesWorkspace).toContainText('Entrega pelo parceiro');
  await expect(deliveriesWorkspace.getByRole('button', { name: 'Entregar ao parceiro' })).toBeEnabled();
  await expect(deliveriesWorkspace.getByRole('button', { name: 'Gerenciar entregadores' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});
