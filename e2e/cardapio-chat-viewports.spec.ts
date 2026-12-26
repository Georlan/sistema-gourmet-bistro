import { expect, Page, test } from '@playwright/test';

const API_ORIGIN = 'http://127.0.0.1:8000';

const publicMenuPayload = {
  restaurante: {
    id: 2,
    nome: 'Pizzeria Bella Italia',
    slug: 'bella-italia',
    logo_url: '',
    banner_url: '',
    subtitulo: 'Pizza artesanal no forno a lenha',
    sobre_nos: 'Pizzas artesanais preparadas na hora.',
    endereco: 'Av. Principal, 100 - Centro',
    google_maps_url: '',
    status_override: 'Forçado Aberto',
    aceitando_pedidos: true,
    socials: { whatsapp: '85999999999', instagram: 'bellaitalia' },
    horarios_funcionamento: [{ days: 'Segunda a Domingo', hours: '18:00 - 23:00' }],
    formas_pagamento_aceitas: ['Pix', 'Dinheiro'],
    cor_primaria: '#00b894',
    cor_fundo: '#090a0f',
  },
  categorias: [{ id: 10, nome: 'Pizzas' }],
  produtos: [{
    id: 101,
    nome: 'Pizza Margherita',
    descricao: 'Molho de tomate, mussarela e manjericão.',
    preco: 48,
    imagem_url: '',
    imagens_galeria: [],
    categoria_id: 10,
  }],
};

const storedOrder = {
  id: 'pedido-chat-e2e',
  numero_pedido: 4321,
  timestamp: Date.now(),
  restaurante_id: 2,
  tipo: 'Retirada',
  total: 48,
  idempotency_key: '',
  status: 'producao',
  tracking_token: 'tok_chat_viewport_e2e_123456789',
};

async function mockBackend(page: Page) {
  await page.route(`${API_ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());

    if (pathname === '/api/cardapio-digital/public') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(publicMenuPayload) });
      return;
    }

    if (pathname === '/cardapio/clientes/me') {
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ detail: 'sem sessão' }) });
      return;
    }

    if (pathname.endsWith('/messages')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify([
          { id: 'msg-1', sender_type: 'staff', body: 'Seu pedido já está em preparo.', created_at: '2026-09-10T06:00:00Z' },
        ]),
      });
      return;
    }

    if (pathname.endsWith('/read') && request.method() === 'POST') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) });
      return;
    }

    if (pathname.endsWith('/events')) {
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ready\n\n' });
      return;
    }

    if (pathname.includes('/api/cardapio/pedidos/acompanhar/')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'producao',
          tipo: 'Retirada',
          conversa: { unread_count: 1, can_chat: true, closed_at: null },
          state: {
            status: 'preparing',
            phase: 'preparing',
            label: 'Em preparo',
            fulfillment: 'pickup',
            terminal: false,
            rejected: false,
            can_chat: true,
            can_cancel: false,
            progress_step: 2,
            progress_total: 4,
          },
        }),
      });
      return;
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
  });
}

async function seedOrder(page: Page) {
  await page.addInitScript(order => {
    window.sessionStorage.setItem('koma_active_orders', JSON.stringify([order]));
  }, storedOrder);
}

async function expectInsideViewport(page: Page, selector: string) {
  const box = await page.locator(selector).boundingBox();
  expect(box).not.toBeNull();
  const viewport = page.viewportSize();
  expect(viewport).not.toBeNull();
  expect(box!.x).toBeGreaterThanOrEqual(0);
  expect(box!.x + box!.width).toBeLessThanOrEqual(viewport!.width + 1);
}

async function openOrderChat(page: Page) {
  await page.locator('#floating-order-chat-trigger').click();
}

for (const viewport of [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'mobile-390', width: 390, height: 844 },
  { name: 'mobile-320', width: 320, height: 720 },
]) {
  test(`Pedido/Chat permanece utilizável e sem overflow em ${viewport.name}`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await mockBackend(page);
    await seedOrder(page);

    await page.goto('/cardapio?restaurante_id=2');

    const mobile = viewport.width <= 640;
    const trigger = page.locator('#floating-order-chat-trigger');
    await expect(trigger).toBeVisible();
    if (mobile) {
      await expect(trigger.getByText('Chat', { exact: true })).toBeVisible();
      await expect(page.locator('#mobile-nav-orders')).toBeVisible();
      const dock = (await page.locator('#koma-art-dock').boundingBox())!;
      const shortcut = (await trigger.boundingBox())!;
      expect(shortcut.y + shortcut.height).toBeLessThanOrEqual(dock.y);
      await page.locator('#btn-fast-add-101').click();
      const cartShortcut = page.locator('#mobile-nav-cart');
      await expect(page.locator('.km-bag-fab')).toBeHidden();
      await expect(cartShortcut).toBeVisible();
      await expect(cartShortcut).toHaveAccessibleName(/Sacola.*1 item/);
      await expect.poll(async () => {
        const chatBox = (await trigger.boundingBox())!;
        const dockBox = (await page.locator('#koma-art-dock').boundingBox())!;
        return chatBox.y + chatBox.height <= dockBox.y;
      }).toBe(true);
      await cartShortcut.click();
      await expect(trigger).toBeHidden();
      await expect(page.locator('#koma-art-dock')).toBeHidden();
      await page.locator('#btn-close-cart').click();
      await expect(page.locator('#koma-art-dock')).toBeVisible();
      await expect(trigger).toBeVisible();
    } else {
      await expect(trigger).toContainText('Pedido #4321');
      await expect(trigger).toContainText('Nova mensagem');
    }
    await expectInsideViewport(page, '#floating-order-chat-trigger');

    const pageOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(pageOverflow).toBeLessThanOrEqual(1);

    await openOrderChat(page);
    const drawer = page.locator('#orders-drawer-panel');
    await expect(drawer).toBeVisible();
    await expect(trigger).toBeHidden();
    await expectInsideViewport(page, '#orders-drawer-panel');
    await expect(page.locator('#inline-order-chat-panel .koma-public-icon')).toBeVisible();
    await expect(page.getByText('Conversa com o restaurante')).toBeVisible();
    await expect(page.locator('#inline-order-chat-panel').getByText('Em preparo', { exact: true })).toBeVisible();
    await expect(page.locator('#inline-order-chat-panel').getByText('Pronto para retirar', { exact: true })).toBeVisible();

    const drawerOverflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    expect(drawerOverflow).toBeLessThanOrEqual(1);
  });
}

test('Pix pendente prioriza pagamento no chat antes do andamento operacional', async ({ page }) => {
  const paymentOrder = {
    ...storedOrder,
    id: 'pedido-pix-chat-e2e',
    numero_pedido: 4322,
    status: 'aguardando_pagamento',
    state: {
      status: 'pending',
      phase: 'payment_pending',
      label: 'Aguardando pagamento',
      fulfillment: 'pickup',
      terminal: false,
      rejected: false,
      can_chat: true,
      can_cancel: false,
      progress_step: 1,
      progress_total: 4,
    },
    pagamento: {
      status: 'pending',
      cobranca_online: true,
      metodo: 'pix',
      qr_code: '00020126580014BR.GOV.BCB.PIX',
      qr_code_base64: null,
      ticket_url: 'https://example.test/pix',
      expira_em: '2026-09-21T23:59:00Z',
    },
  };

  await page.setViewportSize({ width: 390, height: 844 });
  await page.route(API_ORIGIN + '/**', async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());

    if (pathname === '/api/cardapio-digital/public') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(publicMenuPayload) });
      return;
    }
    if (pathname === '/cardapio/clientes/me') {
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ detail: 'sem sessão' }) });
      return;
    }
    if (pathname.endsWith('/messages')) {
      await route.fulfill({ status: 200, contentType: 'application/json', body: '[]' });
      return;
    }
    if (pathname.endsWith('/read') && request.method() === 'POST') {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 'ok' }) });
      return;
    }
    if (pathname.endsWith('/events')) {
      await route.fulfill({ status: 200, contentType: 'text/event-stream', body: ': ready\n\n' });
      return;
    }
    if (pathname.includes('/api/cardapio/pedidos/acompanhar/')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          status: 'aguardando_pagamento',
          tipo: 'Retirada',
          pagamento: paymentOrder.pagamento,
          conversa: { unread_count: 0, can_chat: true, closed_at: null },
          state: paymentOrder.state,
        }),
      });
      return;
    }
    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
  });

  await page.addInitScript(order => {
    window.sessionStorage.setItem('koma_active_orders', JSON.stringify([order]));
  }, paymentOrder);

  await page.goto('/cardapio?restaurante_id=2');
  await expect(page.getByRole('heading', { name: 'Aguardando pagamento', exact: true })).toBeVisible();
  await expect(page.getByText('Primeiro: confirme o Pix', { exact: true })).toBeVisible();
  await expect(page.getByText('O pedido entrou na operação e está aguardando o aceite do restaurante.', { exact: true })).toHaveCount(0);

  await openOrderChat(page);
  const panel = page.locator('#inline-order-chat-panel');
  await expect(panel.getByText('Status do pagamento', { exact: true })).toBeVisible();
  await expect(panel.getByRole('button', { name: 'Pagar Pix', exact: true })).toBeVisible();

  await panel.getByRole('button', { name: 'Pagar Pix', exact: true }).click();
  await expect(page.locator('#pix-payment-modal-backdrop')).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Pagamento Pix do Pedido #4322' })).toBeVisible();

  // O cliente volta do banco com o modal aberto. A aprovação deve retirar o QR.
  await page.route('**/api/cardapio/pedidos/acompanhar/*/summary', route => route.fulfill({
    json: {
      status: 'producao',
      tipo: 'Retirada',
      pagamento: { status: 'approved', cobranca_online: true, metodo: 'pix', qr_code: null },
      state: { ...paymentOrder.state, phase: 'preparing', status: 'preparing', label: 'Em preparo' },
    },
  }));
  await page.evaluate(() => window.dispatchEvent(new Event('online')));
  await expect(page.locator('#pix-payment-modal-backdrop')).toHaveCount(0);
  await expect(page.locator('#orders-drawer-panel').getByRole('button', { name: 'Pagar Pix', exact: true })).toHaveCount(0);
  await expect(page.locator('#orders-drawer-panel').getByText('Em preparo', { exact: true }).first()).toBeVisible();
});
test('feed preserva evento separado e retry HTTP reutiliza UUID sem duplicar mensagem', async ({ page }) => {
  await mockBackend(page);
  await seedOrder(page);
  const ids: string[] = [];
  const feed: Record<string, unknown>[] = [{
    id: 'order-event-ready', kind: 'order_event', sender_type: 'system',
    status: 'producao', body: 'Pedido confirmado no feed.', created_at: '2026-09-10T06:00:00Z',
  }];
  await page.route('**/api/cardapio/pedidos/acompanhar/*/messages', async route => {
    if (route.request().method() === 'POST') {
      const body = route.request().postDataJSON();
      ids.push(body.client_message_id);
      if (ids.length === 1) {
        feed.push({ id: 'human-1', kind: 'message', sender_type: 'customer', body: body.body });
        await route.abort('failed'); // Commit happened, HTTP response was lost.
      } else {
        await route.fulfill({ json: feed[1] });
      }
      return;
    }
    await route.fulfill({ json: feed });
  });
  await page.goto('/cardapio?restaurante_id=2');
  await openOrderChat(page);
  const panel = page.locator('#inline-order-chat-panel');
  await expect(panel.getByText('Pedido confirmado no feed.')).toBeVisible();
  await panel.getByPlaceholder('Escreva para o restaurante…').fill('Sem cebola, por favor.');
  await panel.getByRole('button', { name: 'Enviar mensagem' }).click();
  await expect(panel.getByRole('button', { name: 'Enviar mensagem' })).toBeEnabled();
  await panel.getByRole('button', { name: 'Enviar mensagem' }).click();
  await expect(panel.getByPlaceholder('Escreva para o restaurante…')).toHaveValue('');
  expect(ids).toHaveLength(2);
  expect(ids[0]).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i);
  expect(ids[1]).toBe(ids[0]);
  await expect(panel.getByText('Sem cebola, por favor.', { exact: true })).toHaveCount(1);
});

test('aviso operacional não apaga pagamento pendente no chat', async ({ page }) => {
  await mockBackend(page);
  await seedOrder(page);
  await page.addInitScript(() => {
    class FakeEventSource {
      static all: FakeEventSource[] = [];
      handlers = new Map<string, (event: MessageEvent) => void>();
      onopen = null;
      onerror = null;
      constructor() { FakeEventSource.all.push(this); }
      addEventListener(type: string, callback: (event: MessageEvent) => void) { this.handlers.set(type, callback); }
      close() {}
    }
    (window as any).__sources = FakeEventSource.all;
    (window as any).EventSource = FakeEventSource;
  });
  let summaries = 0;
  await page.route('**/api/cardapio/pedidos/acompanhar/*/summary', async route => {
    summaries++;
    await route.fulfill({ json: {
      status: 'aguardando_pagamento', tipo: 'Retirada', conversa: { can_chat: true },
      state: { status: 'pending', phase: 'payment_pending', label: 'Aguardando pagamento', fulfillment: 'pickup', terminal: false, rejected: false, can_chat: true, can_cancel: false, progress_step: 1, progress_total: 4 },
    } });
  });
  await page.goto('/cardapio?restaurante_id=2');
  await openOrderChat(page);
  const panel = page.locator('#inline-order-chat-panel');
  await expect(panel.getByText('Aguardando pagamento', { exact: true })).toBeVisible();
  const before = summaries;
  await page.evaluate(() => {
    for (const source of (window as any).__sources) source.handlers.get('status')?.({ data: JSON.stringify({ status: 'pendente' }) });
  });
  await expect.poll(() => summaries).toBeGreaterThan(before);
  await expect(panel.getByText('Aguardando pagamento', { exact: true })).toBeVisible();
});
