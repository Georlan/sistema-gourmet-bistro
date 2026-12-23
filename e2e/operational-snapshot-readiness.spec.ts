import { expect, test, type Request } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const API_ORIGIN = 'http://127.0.0.1:8000';
const APP_ORIGIN = `http://127.0.0.1:${process.env.KOMA_E2E_PORT || 4173}`;

test('bootstrap nunca projeta mesas livres antes do snapshot completo de comandas', async ({ page }) => {
  let releaseOrders!: () => void;
  const ordersGate = new Promise<void>(resolve => { releaseOrders = resolve; });
  const tableReads: Request[] = [];
  const orderReads: Request[] = [];
  // StrictMode cancela a primeira montagem em desenvolvimento.
  const readsNotAborted = (reads: Request[]) =>
    reads.filter(request => request.failure()?.errorText !== 'net::ERR_ABORTED').length;

  await page.addInitScript(() => {
    sessionStorage.setItem('koma_waiter_token', 'snapshot-readiness-token');
    sessionStorage.setItem('koma_active_operational_portal', 'garcom');
    sessionStorage.setItem('koma_waiter_id', 'snapshot-readiness-waiter');
    sessionStorage.setItem('koma_waiter_name', 'Garçom Snapshot');
    sessionStorage.setItem('koma_user_role', 'garcom');
  });

  await page.routeWebSocket(/\/ws\//, socket => {
    socket.onMessage(() => {});
  });

  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());

    if (url.origin === APP_ORIGIN) {
      await route.continue();
      return;
    }
    if (url.origin !== API_ORIGIN) {
      await route.abort();
      return;
    }

    if (request.method() !== 'GET') {
      await route.fulfill({ status: 501, contentType: 'application/json', body: '{}' });
      return;
    }

    if (url.pathname === '/mesas/') {
      tableReads.push(request);
      // Reproduz o caso real: o catálogo de mesas chega primeiro e, isoladamente,
      // não pode ser interpretado como a verdade operacional do salão.
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { id: 7, nome: 'Mesa 7', capacidade: 4, status: 'livre' },
          { id: 8, nome: 'Mesa 8', capacidade: 4, status: 'livre' },
        ]),
      });
      return;
    }

    if (url.pathname === '/comandas/detalhes/todos') {
      orderReads.push(request);
      await ordersGate;
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          {
            id: 'check-snapshot-readiness',
            restaurante_id: 99001,
            mesa_id: 7,
            garcom_id: 'snapshot-readiness-waiter',
            criada_por: { nome: 'Garçom Snapshot' },
            tipo: 'Consumo no Local',
            numero_pedido: 701,
            fechada: false,
            valor_pago: 0,
            criado_em: '2026-09-05T20:00:00.000Z',
            status_comanda: null,
            lancamentos: [{
              id: 'launch-snapshot-readiness',
              comanda_id: 'check-snapshot-readiness',
              origem: 'garcom',
              timestamp: '2026-09-05T20:00:00.000Z',
            }],
            itens: [{
              id: 'item-snapshot-readiness',
              lancamento_id: 'launch-snapshot-readiness',
              produto_id: 'product-snapshot-readiness',
              preco_unit: 39,
              status: 'preparando',
              pago: false,
              cliente_nome: 'Consumo Geral',
              observacao: '',
              produto: {
                id: 'product-snapshot-readiness',
                nome: 'Pedido real da Mesa 7',
                preco: 39,
                ativo: true,
              },
            }],
          },
        ]),
      });
      return;
    }

    if (url.pathname === '/produtos/catalogo') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          categorias: [{ id: 'snapshot-meals', nome: 'Pratos', destino_impressao: 'COZINHA' }],
          produtos: [{
            id: 'product-snapshot-readiness',
            nome: 'Pedido real da Mesa 7',
            preco: 39,
            ativo: true,
            categoria_id: 'snapshot-meals',
          }],
        }),
      });
      return;
    }

    if (url.pathname === '/caixa/configuracoes') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          taxa_servico_ativa: false,
          taxa_servico_padrao: 0,
          perm_garcom_status: true,
          perm_garcom_print: true,
          perm_garcom_fechar: false,
          perm_garcom_editar: true,
          perm_garcom_cancelar_item: true,
          perm_garcom_transferir_mesa: true,
          perm_garcom_transferir_item: true,
          perm_garcom_delivery: false,
        }),
      });
      return;
    }

    await route.fulfill({
      status: 501,
      contentType: 'application/json',
      body: JSON.stringify({ detail: `fixture sem resposta para ${url.pathname}` }),
    });
  });

  await page.goto('/?view=garcom', { waitUntil: 'domcontentloaded' });

  try {
    await expect(page.getByTestId('operational-snapshot-loading')).toBeVisible();
    await expect(page.getByRole('region', { name: /^Mesa [78]:/ })).toHaveCount(0);
    await expect(page.getByText('Nenhuma mesa encontrada.', { exact: true })).toHaveCount(0);

    // O primeiro open do WebSocket não pode disparar outra leitura útil.
    await expect.poll(() => readsNotAborted(tableReads)).toBe(1);
    await expect.poll(() => readsNotAborted(orderReads)).toBe(1);
  } finally {
    releaseOrders();
  }

  await expect(page.getByTestId('operational-snapshot-loading')).toHaveCount(0);
  const occupiedTable = page.getByRole('region', { name: /^Mesa 7: Em preparo/ });
  await expect(occupiedTable).toBeVisible();
  await expect(page.getByRole('region', { name: 'Mesa 8: Livre', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Livres 1$/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /^Ocupadas 1$/ })).toBeVisible();

  await occupiedTable.click();
  await expect(page.getByText('Pedido real da Mesa 7')).toBeVisible();

  expect(readsNotAborted(tableReads)).toBe(1);
  expect(readsNotAborted(orderReads)).toBe(1);
});

test('Caixa recupera catálogo inicial mesmo com WebSocket conectado', async ({ page }) => {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.clock.install();
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));

  let recovered = false;
  await page.route(`${API_ORIGIN}/produtos/catalogo`, route =>
    recovered ? route.fallback() : route.abort('connectionreset'),
  );

  await page.goto('/?view=caixa', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('.orders-board')).toBeVisible();
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Novo pedido', exact: true }).click();
  await expect(page.getByText('Carregando cardápio…', { exact: true })).toBeVisible();
  await expect(page.getByText('Nenhum item encontrado', { exact: true })).toHaveCount(0);

  // O canal de eventos segue aberto, sem emitir atualizações nem reconectar.
  // A recuperação deve vir da própria leitura de catálogo na aba visível.
  await page.clock.runFor(1_000);
  recovered = true;
  await page.clock.fastForward(8_100);
  await expect(page.getByText('Risoto da casa', { exact: true })).toBeVisible({ timeout: 3_000 });
  await expect(page.getByTestId('operational-snapshot-loading')).toHaveCount(0);
});
