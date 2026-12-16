import { expect, test, type Page } from '@playwright/test';

const APP_ORIGIN = `http://127.0.0.1:${process.env.KOMA_E2E_PORT || 4173}`;
const API_ORIGIN = 'http://127.0.0.1:8000';

function makeFakeJwt(sub: string, restauranteId: number, role = 'admin'): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url');
  const payload = Buffer.from(
    JSON.stringify({
      sub,
      restaurante_id: restauranteId,
      role,
      exp: Math.floor(Date.now() / 1000) + 3600,
    }),
  ).toString('base64url');
  return `${header}.${payload}.sig`;
}

async function installCashierApi(
  page: Page,
  options: {
    restaurantId: number;
    restaurantName: string;
    tableLabel: string;
    failSecondary?: boolean;
    onRequest?: (methodPath: string, authHeader?: string) => void;
    onWsConnect?: (ws: any) => void;
  },
) {
  await page.routeWebSocket(/\/ws\//, (socket) => {
    options.onWsConnect?.(socket);
    socket.onMessage(() => {});
  });

  await page.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === APP_ORIGIN) return route.continue();
    if (url.origin !== API_ORIGIN) return route.abort();

    const key = `${request.method()} ${url.pathname}`;
    options.onRequest?.(key, request.headers().authorization);

    if (key === 'POST /auth/login') {
      const token = makeFakeJwt(`op-${options.restaurantId}`, options.restaurantId);
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          access_token: token,
          usuario: {
            id: `op-${options.restaurantId}`,
            nome: `Operador ${options.restaurantId}`,
            role: 'admin',
            cargo: 'admin',
            restaurante_id: options.restaurantId,
          },
        }),
      });
    }

    if (options.failSecondary && (key === 'GET /caixa/turno-atual/resumo' || key === 'GET /api/caixa/conversas/unread-count')) {
      return route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'busy' }) });
    }

    let body: unknown = [];
    if (key === 'GET /caixa/configuracoes') {
      body = {
        restaurante_id: options.restaurantId,
        nome_restaurante: options.restaurantName,
        taxa_servico_ativa: true,
        taxa_servico_padrao: 10,
        plano: 'pro',
        plano_efetivo: 'pro',
        entitlements: {
          plan_id: 'pro',
          can_use_delivery: true,
          can_use_kds: true,
        },
      };
    } else if (key === 'GET /mesas/') {
      body = [{ id: 1, nome: options.tableLabel, capacidade: 4 }];
    } else if (key === 'GET /comandas/detalhes/todos' || key === 'GET /comandas/delivery/ativos') {
      body = [
        {
          id: `cmd-${options.restaurantId}-1`,
          restaurante_id: options.restaurantId,
          mesa_id: null,
          tipo: 'Delivery',
          identificador: options.tableLabel,
          numero_pedido: 101,
          fechada: false,
          delivery_status: 'aceito',
          criado_em: new Date().toISOString(),
          valor_pago: 0,
          total: 29.9,
          itens: [],
          lancamentos: [],
        },
      ];
    } else if (key === 'GET /caixa/pagamentos/pendentes' || key === 'GET /comandas/motoboys/lista') {
      body = [];
    } else if (key === 'GET /produtos/catalogo') {
      body = { categorias: [], produtos: [], cardapio_ativo_id: null, cardapios_ativos_ids: [], cardapio_ativo_nome: null, cardapios: [] };
    } else if (key === 'GET /caixa/turno-atual') {
      body = { id: 1, status: 'aberto', saldo_inicial: 100 };
    } else if (key === 'GET /caixa/turno-atual/resumo') {
      body = { turno_id: 1, status: 'aberto', total_vendas: 0, comandas_abertas_count: 0 };
    } else if (key === 'GET /api/caixa/conversas/unread-count') {
      body = { total_unread: 0 };
    } else if (key === 'GET /api/onboarding/status') {
      body = { onboarding: { releaseState: 'released' } };
    } else if (key === 'GET /api/cardapio-digital/config') {
      body = { slug: `loja-${options.restaurantId}`, ativo: true };
    } else if (key === 'GET /api/online-orders/control') {
      body = { paused: false };
    }

    return route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify(body),
    });
  });
}

async function loginCashier(page: Page, email: string) {
  await page.goto('/?view=caixa');
  await page.getByLabel('E-MAIL').fill(email);
  await page.getByLabel('Senha', { exact: true }).fill('senha-teste');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
}

async function expectOrderRendered(page: Page, label: string) {
  await expect(page.getByText('Preparando operação…')).toHaveCount(0, { timeout: 15000 });
  const locator = page.getByText(label).first();
  if ((page.viewportSize()?.width || 1366) < 768) {
    await expect(locator).toBeAttached({ timeout: 15000 });
  } else {
    await expect(locator).toBeVisible({ timeout: 15000 });
  }
}

test('abertura fria, recarga, falha parcial e reconexão mantêm Caixa operável', async ({ page }) => {
  const requests: string[] = [];
  let wsSocket: any = null;

  await installCashierApi(page, {
    restaurantId: 2001,
    restaurantName: 'Bistrô Norte',
    tableLabel: 'Mesa Norte 1',
    failSecondary: true,
    onRequest: (key) => requests.push(key),
    onWsConnect: (ws) => { wsSocket = ws; },
  });

  await loginCashier(page, 'caixa2001@koma.test');

  // Caixa must become operable even when secondary endpoints (turno-atual/resumo, unread-count) return 503
  await expectOrderRendered(page, 'Mesa Norte 1');

  // Reload must re-open cleanly
  requests.length = 0;
  await page.reload();
  await expectOrderRendered(page, 'Mesa Norte 1');
  expect(requests.filter((r) => r === 'GET /caixa/pagamentos/pendentes').length).toBeLessThanOrEqual(2);

  // Simulate WS drop/reconnect
  if (wsSocket) {
    await wsSocket.close({ code: 1006, reason: 'network_drop' });
  }
  await expectOrderRendered(page, 'Mesa Norte 1');
});

test('isolamento entre lojas: duas sessões independentes não vazam estado', async ({ browser }) => {
  const ctxA = await browser.newContext();
  const ctxB = await browser.newContext();
  const pageA = await ctxA.newPage();
  const pageB = await ctxB.newPage();

  const authA: string[] = [];
  const authB: string[] = [];

  await installCashierApi(pageA, {
    restaurantId: 2001,
    restaurantName: 'Loja Alpha 2001',
    tableLabel: 'Mesa Alpha',
    onRequest: (_k, auth) => { if (auth) authA.push(auth); },
  });
  await installCashierApi(pageB, {
    restaurantId: 2002,
    restaurantName: 'Loja Beta 2002',
    tableLabel: 'Mesa Beta',
    onRequest: (_k, auth) => { if (auth) authB.push(auth); },
  });

  await Promise.all([
    loginCashier(pageA, 'caixa2001@koma.test'),
    loginCashier(pageB, 'caixa2002@koma.test'),
  ]);

  await expectOrderRendered(pageA, 'Mesa Alpha');
  await expectOrderRendered(pageB, 'Mesa Beta');
  await expect(pageA.getByText('Mesa Beta')).toHaveCount(0);
  await expect(pageB.getByText('Mesa Alpha')).toHaveCount(0);

  expect(authA.length).toBeGreaterThan(0);
  expect(authB.length).toBeGreaterThan(0);
  expect(new Set(authA).size).toBe(1);
  expect(new Set(authB).size).toBe(1);
  expect(authA[0]).not.toBe(authB[0]);

  await ctxA.close();
  await ctxB.close();
});
