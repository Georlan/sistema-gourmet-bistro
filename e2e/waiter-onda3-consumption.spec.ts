import { expect, Page, test } from '@playwright/test';

const API_ORIGIN = 'http://127.0.0.1:8000';
const APP_ORIGIN = `http://127.0.0.1:${process.env.KOMA_E2E_PORT || 4173}`;

type ScenarioOptions = {
  awaitingPayment?: boolean;
  partialPaid?: number;
  canCloseTable?: boolean;
  deferServe?: boolean;
  deferClose?: boolean;
  failEdit?: boolean;
};

async function setupWaiterOnda3(page: Page, options: ScenarioOptions = {}) {
  const nowIso = new Date().toISOString();
  const tables = [
    { id: 2, nome: 'Mesa 2', capacidade: 4, status: options.awaitingPayment ? 'aguardando_pagamento' : 'ocupada' },
    { id: 3, nome: 'Mesa 3', capacidade: 4, status: 'ocupada' },
  ];
  let closed = false;
  let itemStatus = 'pronto';
  const writes: Array<{ method: string; path: string; body?: unknown }> = [];
  let releaseServe!: () => void;
  const serveGate = options.deferServe ? new Promise<void>(resolve => { releaseServe = resolve; }) : null;
  let releaseClose!: () => void;
  const closeGate = options.deferClose ? new Promise<void>(resolve => { releaseClose = resolve; }) : null;

  const currentCheck = () => ({
    id: 'chk-onda3',
    restaurante_id: 99001,
    mesa_id: 2,
    garcom_id: 'garcom-onda3',
    criada_por: { nome: 'Carlos Garçom' },
    tipo: 'Consumo no Local',
    numero_pedido: 102,
    fechada: closed,
    valor_pago: options.partialPaid ?? 0,
    criado_em: nowIso,
    status_comanda: options.awaitingPayment ? 'aguardando_pagamento' : null,
    lancamentos: [{ id: 'l-onda3', comanda_id: 'chk-onda3', origem: 'garcom', timestamp: nowIso }],
    itens: [
      {
        id: 'item-ready-1',
        lancamento_id: 'l-onda3',
        produto_id: 'p1',
        preco_unit: 45,
        status: itemStatus,
        pago: false,
        cliente_nome: 'Consumo Geral',
        observacao: '',
        produto: { id: 'p1', nome: 'Hambúrguer Artesanal', preco: 45, ativo: true },
      },
      {
        id: 'item-prep-2',
        lancamento_id: 'l-onda3',
        produto_id: 'p2',
        preco_unit: 12,
        status: 'preparando',
        pago: false,
        cliente_nome: 'João',
        observacao: 'Sem gelo',
        produto: { id: 'p2', nome: 'Suco de Laranja', preco: 12, ativo: true },
      },
    ],
  });

  await page.addInitScript(() => {
    const user = { id: 'garcom-onda3', nome: 'Carlos Garçom', role: 'garcom', restaurante_id: 99001 };
    sessionStorage.setItem('koma_waiter_token', 'waiter-onda3-token');
    sessionStorage.setItem('koma_active_operational_portal', 'garcom');
    sessionStorage.setItem('koma_waiter_id', user.id);
    sessionStorage.setItem('koma_waiter_name', user.nome);
    sessionStorage.setItem('koma_user_role', 'garcom');
    sessionStorage.setItem('koma_operator_session_garcom', JSON.stringify({
      token: 'waiter-onda3-token',
      expiresAt: Date.now() + 86_400_000,
      user,
    }));
  });

  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));

  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === APP_ORIGIN) return route.continue();
    if (url.origin !== API_ORIGIN) return route.abort();

    const path = url.pathname;
    const method = request.method();

    if (method === 'GET' && path === '/mesas/') {
      return route.fulfill({ json: tables });
    }
    if (method === 'GET' && path === '/comandas/detalhes/todos') {
      return route.fulfill({ json: closed ? [] : [currentCheck()] });
    }
    if (method === 'GET' && path.startsWith('/atendimentos/mesas/')) {
      return route.fulfill({ json: { familias: [{ numero_conta: 102, lancamentos: [{ lancamento_id: 'l-onda3', pedido_id: '102-A', sequencia: 1 }] }] } });
    }
    if (method === 'GET' && path === '/produtos/catalogo') {
      return route.fulfill({
        json: {
          categorias: [{ id: 'c1', nome: 'Pratos', destino_impressao: 'COZINHA' }],
          produtos: [
            { id: 'p1', nome: 'Hambúrguer Artesanal', preco: 45, ativo: true, categoria_id: 'c1' },
            { id: 'p2', nome: 'Suco de Laranja', preco: 12, ativo: true, categoria_id: 'c1' },
          ],
        },
      });
    }
    if (method === 'GET' && path === '/caixa/configuracoes') {
      return route.fulfill({
        json: {
          taxa_servico_ativa: true,
          taxa_servico_padrao: 10,
          perm_garcom_status: true,
          perm_garcom_print: true,
          perm_garcom_fechar: Boolean(options.canCloseTable),
          perm_garcom_editar: true,
          perm_garcom_cancelar: true,
          perm_garcom_transferir_mesa: true,
          perm_garcom_transferir_item: true,
          perm_garcom_delivery: false,
          entitlements: { printing: true },
        },
      });
    }
    if (method === 'GET' && path === '/caixa/pagamentos/pendentes') {
      return route.fulfill({ json: [] });
    }
    if (method === 'PUT' && path === '/comandas/itens/item-ready-1/status') {
      writes.push({ method, path });
      if (serveGate) await serveGate;
      itemStatus = 'entregue';
      return route.fulfill({ json: { ok: true } });
    }
    if (method === 'PUT' && path === '/comandas/chk-onda3/fechar') {
      writes.push({ method, path });
      if (closeGate) await closeGate;
      closed = true;
      return route.fulfill({ json: { ok: true } });
    }
    if (method === 'PUT' && path === '/comandas/chk-onda3/pedir-conta') {
      writes.push({ method, path });
      return route.fulfill({ json: { ...currentCheck(), status_comanda: 'aguardando_pagamento' } });
    }
    if (method === 'PUT' && path === '/comandas/itens/item-prep-2') {
      writes.push({ method, path, body: request.postDataJSON() });
      if (options.failEdit) {
        return route.fulfill({ status: 409, json: { detail: 'Erro simulado ao editar' } });
      }
      return route.fulfill({ json: { ok: true } });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto('/?view=garcom');
  await page.locator('#mesa-card-2').waitFor({ state: 'visible' });
  return {
    writes,
    releaseServe: () => releaseServe?.(),
    releaseClose: () => releaseClose?.(),
  };
}

test('Onda 3: consumo -> só prontos -> servir sem duplo disparo -> Escape em subdiálogo -> sem overflow em 390px', async ({ page }) => {
  const state = await setupWaiterOnda3(page, { deferServe: true, failEdit: true });
  await page.locator('#mesa-card-2').click();
  await expect(page.locator('.kw-consumption')).toBeVisible();

  // Sem overflow horizontal na faixa de abas
  const hasOverflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(hasOverflow).toBe(false);

  // Atalho "Só prontos" disponível mesmo abrindo a partir de "Todas" quando há item pronto
  const toggleReady = page.locator('#toggle-ready-consumption');
  await expect(toggleReady).toHaveText('Só prontos');
  await toggleReady.click();
  await expect(toggleReady).toHaveText('Ver todos');
  await expect(page.locator('#placed-item-item-ready-1')).toBeVisible();
  await expect(page.locator('#placed-item-item-prep-2')).toHaveCount(0);
  await toggleReady.click();
  await expect(page.locator('#placed-item-item-prep-2')).toBeVisible();

  // Duplo clique em "Servir" envia apenas 1 requisição PUT
  const deliverBtn = page.locator('#deliver-item-btn-item-ready-1');
  await deliverBtn.evaluate(btn => {
    (btn as HTMLButtonElement).click();
    (btn as HTMLButtonElement).click();
  });
  await expect.poll(() => state.writes.filter(w => w.path.includes('/status')).length).toBe(1);
  await expect(page.locator('#deliver-item-btn-item-ready-1')).toHaveCount(0);
  state.releaseServe();

  // Abrir edição de item, receber erro inline e fechar APENAS a edição com Escape (preservando modal da mesa)
  await page.locator('#placed-item-item-prep-2').getByTitle('Editar observação do item').click();
  const editOverlay = page.locator('#edit-item-modal-overlay');
  await expect(editOverlay).toBeVisible();
  await page.locator('#confirm-edit-item-btn').click();
  await expect(editOverlay.getByRole('alert')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(editOverlay).toHaveCount(0);
  await expect(page.locator('.kw-consumption')).toBeVisible();
});

test('Onda 3: pagamento em fechamento bloqueia novo lançamento, exibe Aguardar recebimento no Caixa sem Fechar Mesa', async ({ page }) => {
  await setupWaiterOnda3(page, {
    awaitingPayment: true,
    partialPaid: 20,
    canCloseTable: true,
  });
  await page.locator('#mesa-card-2').click();
  await expect(page.locator('.kw-consumption')).toBeVisible();

  // Estado financeiro claro, bloqueio de novo lançamento e zero contradição com "Fechar Mesa"
  await expect(page.locator('.kw-consumption-payment-state')).toContainText('Conta em fechamento · pagamento no Caixa.');
  await expect(page.locator('.kw-consumption-payment-state')).toContainText('Já pago: R$ 20,00');
  await expect(page.locator('.kw-consumption-payment-state')).toContainText('Falta: R$ 42,70');
  await expect(page.locator('#waiter-next-action-awaiting')).toContainText('Aguardar recebimento no Caixa');
  await expect(page.locator('#close-table-btn-consumo')).toHaveCount(0);
  await expect(page.locator('#tab-lancamento-btn')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Adicionar Itens', exact: true })).toHaveCount(0);
});

test('Onda 4: fechar mesa quando permitido trava duplo fechamento e exibe aviso de itens pendentes', async ({ page }) => {
  const state = await setupWaiterOnda3(page, {
    awaitingPayment: false,
    canCloseTable: true,
    deferClose: true,
  });
  await page.locator('#mesa-card-2').click();
  await expect(page.locator('.kw-consumption')).toBeVisible();

  await expect(page.locator('#waiter-serve-ready-btn')).toContainText('Servir prontos');

  // Fechar mesa (secundário quando permitido): 1º clique pede confirmação e avisa itens pendentes; 2º clique trava duplo toque
  const closeBtn = page.locator('#close-table-btn-consumo');
  await closeBtn.click();
  await expect(closeBtn).toContainText('Confirmar encerramento?');
  await expect(page.getByText(/Atenção:.*pronto.*cozinha/)).toBeVisible();

  await closeBtn.evaluate(btn => {
    (btn as HTMLButtonElement).click();
    (btn as HTMLButtonElement).click();
  });
  await expect(closeBtn).toBeDisabled();
  await expect(closeBtn).toContainText('Encerrando…');
  await expect.poll(() => state.writes.filter(w => w.path.endsWith('/fechar')).length).toBe(1);
  state.releaseClose();
  await expect(page.locator('.kw-consumption')).toHaveCount(0);
});

test('Onda 4: solicitar conta transiciona para Aguardar recebimento no Caixa sem destacar Fechar Mesa', async ({ page }) => {
  const state = await setupWaiterOnda3(page, {
    awaitingPayment: false,
    canCloseTable: true,
  });
  await page.locator('#mesa-card-2').click();
  await expect(page.locator('.kw-consumption')).toBeVisible();

  await page.locator('#waiter-request-bill-secondary-btn').click();
  await expect.poll(() => state.writes.filter(w => w.path.endsWith('/pedir-conta')).length).toBe(1);
  await expect(page.locator('#waiter-next-action-awaiting')).toContainText('Aguardar recebimento no Caixa');
  await expect(page.locator('#close-table-btn-consumo')).toHaveCount(0);
});
