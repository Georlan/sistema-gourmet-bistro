import { expect, test } from '@playwright/test';

const API = 'http://127.0.0.1:8000';
const nowIso = new Date().toISOString();

const profile = { id: 77, nome: 'Rafael Entregador', telefone: '85999990000' };

const collectOrder = {
  id: 'cmd-collect-201',
  numero_pedido: 201,
  cliente_nome: 'Pedro Silva',
  delivery_telefone: '85999990001',
  delivery_endereco: 'Rua das Flores, 120 - Centro',
  delivery_taxa: 7,
  delivery_status: 'transito',
  total: 68.5,
  valor_pago: 0,
  valor_a_cobrar: 68.5,
  itens_resumo: '1x Pizza G Calabresa',
  criado_em: nowIso,
  source: { channel: 'koma', label: 'Cardápio Digital', references: [] },
  destination: { label: 'Rua das Flores, 120 · Centro', complement: 'Apto 202', reference: 'Ao lado da padaria', route_query: 'Rua das Flores, 120 - Centro' },
  payment: { status: 'collect', method: 'cash', amount_due: 68.5, change_for: 100, change_amount: 31.5, change_needs_check: false },
  items: [{ name: 'Pizza G Calabresa', quantity: 1, notes: 'Bem assada', modifiers: ['Borda catupiry'] }],
};

const paidOrder = {
  id: 'cmd-paid-202',
  numero_pedido: 202,
  cliente_nome: 'Marina Costa',
  delivery_telefone: '85999990002',
  delivery_endereco: 'Av. Central, 450 - Aldeota',
  delivery_taxa: 5,
  delivery_status: 'transito',
  total: 42,
  valor_pago: 42,
  valor_a_cobrar: 0,
  itens_resumo: '1x Bowl Salmão',
  criado_em: nowIso,
  source: { channel: 'koma', label: 'Cardápio Digital', references: [] },
  destination: { label: 'Av. Central, 450 · Aldeota', complement: null, reference: null, route_query: 'Av. Central, 450 - Aldeota' },
  payment: { status: 'paid', method: 'pix', amount_due: 0, change_for: null, change_amount: null, change_needs_check: false },
  items: [{ name: 'Bowl Salmão', quantity: 1, notes: null, modifiers: [] }],
};

test('Entregador: distingue Já pago x Receber na entrega, troco e foco da fila sem overflow', async ({ page }) => {
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route(`${API}/**`, route => route.fulfill({ json: { motoboy: profile, entregas: [collectOrder, paidOrder] } }));
  await page.goto('/entregador#token=courier-clarity-token', { waitUntil: 'domcontentloaded' });

  const collectCard = page.getByRole('article', { name: 'Pedido 201' });
  const paidCard = page.getByRole('article', { name: 'Pedido 202' });
  await expect(collectCard).toBeVisible({ timeout: 10_000 });

  await expect(collectCard).toHaveAttribute('data-queue-focus', 'current');
  await expect(paidCard).toHaveAttribute('data-queue-focus', 'queued');
  await expect(collectCard).toContainText('1 de 2 · Em foco');
  await expect(collectCard).toContainText('Rua das Flores, 120 · Centro');
  await expect(collectCard).toContainText('Receber na entrega');
  await expect(collectCard).toContainText('Cobrar em dinheiro');
  await expect(collectCard).toContainText('Troco');
  await expect(collectCard).toContainText('31,50');
  await expect(collectCard).toContainText('Próxima ação: receber R$ 68,50 e concluir entrega.');

  await expect(paidCard).toContainText('2 de 2');
  await expect(paidCard).toContainText('Av. Central, 450 · Aldeota');
  await expect(paidCard).toContainText('Já pago');
  await expect(paidCard).toContainText('Não cobrar');
  await expect(paidCard).toContainText('Próxima ação: entregar ao cliente e concluir.');

  await collectCard.locator('#courier-confirm-cmd-collect-201').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Rua das Flores, 120 · Centro');
  await expect(dialog).toContainText('31,50');
  await dialog.getByRole('button', { name: 'Cancelar', exact: true }).click();

  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('Entregador: rede instável oferece erro acionável e toque duplo nunca duplica entrega', async ({ page }) => {
  let failGet = false;
  let posts = 0;
  let releasePost!: () => void;
  const postGate = new Promise<void>(resolve => { releasePost = resolve; });

  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route(`${API}/**`, async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      posts += 1;
      await postGate;
      return route.fulfill({ json: { status: 'sucesso' } });
    }
    if (failGet) {
      return route.fulfill({ status: 503, json: { detail: 'Rede instável no servidor.' } });
    }
    return route.fulfill({ json: { motoboy: profile, entregas: [collectOrder] } });
  });

  await page.goto('/entregador#token=courier-doubletap-token', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('article', { name: 'Pedido 201' })).toBeVisible({ timeout: 10_000 });

  // Simula falha de atualização em segundo plano: botão acionável "Atualizar agora" aparece e entrega fica bloqueada
  failGet = true;
  await page.getByRole('button', { name: 'Atualizar Pedidos' }).click();
  await expect(page.getByRole('status').filter({ hasText: 'Não foi possível atualizar a fila.' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Atualizar agora', exact: true })).toBeVisible();
  await expect(page.locator('#courier-confirm-cmd-collect-201')).toBeDisabled();

  // Recuperação acionável
  failGet = false;
  await page.getByRole('button', { name: 'Atualizar agora', exact: true }).click();
  await expect(page.locator('#courier-confirm-cmd-collect-201')).toBeEnabled();

  // Abre confirmação (com prompt explícito de recebimento) e testa toque duplo em Confirmar
  await page.locator('#courier-confirm-cmd-collect-201').click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toContainText('Recebeu o valor e entregou o pedido?');
  const confirmBtn = dialog.getByRole('button', { name: 'Confirmar', exact: true });
  await confirmBtn.evaluate(btn => {
    (btn as HTMLButtonElement).click();
    (btn as HTMLButtonElement).click();
  });

  await expect.poll(() => posts).toBe(1);
  await expect(page.getByRole('button', { name: 'Confirmando…' })).toBeDisabled();
  releasePost();
  await expect(page.getByRole('heading', { name: 'Nenhuma entrega em rota' })).toBeVisible();
  expect(posts).toBe(1);
});

test('Entregador: conflito 409 reconcilia a fila e remove pedido já concluído sem segundo POST', async ({ page }) => {
  let posts = 0;
  let listEmpty = false;
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route(`${API}/**`, async route => {
    const req = route.request();
    if (req.method() === 'POST') {
      posts += 1;
      listEmpty = true;
      return route.fulfill({ status: 409, json: { detail: 'Entrega já concluída pelo Caixa.' } });
    }
    return route.fulfill({ json: { motoboy: profile, entregas: listEmpty ? [] : [paidOrder] } });
  });

  await page.goto('/entregador#token=courier-conflict-token', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('#courier-confirm-cmd-paid-202')).toBeVisible({ timeout: 10_000 });
  await page.locator('#courier-confirm-cmd-paid-202').click();
  await page.getByRole('dialog').getByRole('button', { name: 'Confirmar', exact: true }).click();
  await expect.poll(() => posts).toBe(1);
  await expect(page.getByRole('alert')).toContainText('Entrega já concluída pelo Caixa.');
  await expect(page.getByRole('heading', { name: 'Nenhuma entrega em rota' })).toBeVisible();
  expect(posts).toBe(1);
});
