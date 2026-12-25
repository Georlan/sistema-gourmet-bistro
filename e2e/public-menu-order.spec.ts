import { expect, Page, test, type WebSocketRoute } from '@playwright/test';
import { ORDERING_BLOCK_CONFLICT_DETAIL } from '../src/cardapio/orderingBlockUi';

for (const variant of ['editorial', 'artistic-total'] as const) {
test.describe(variant, () => {
const API_ORIGIN = 'http://127.0.0.1:8000';

const basePublicMenuPayload = {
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
    socials: {
      whatsapp: '85999999999',
      instagram: 'bellaitalia',
    },
    horarios_funcionamento: [
      { days: 'Segunda a Domingo', hours: '18:00 - 23:00' },
    ],
    formas_pagamento_aceitas: ['Pix', 'Dinheiro', 'Cartão de crédito'],
    cor_primaria: '#00b894',
    cor_fundo: '#090a0f',
  },
  categorias: [
    { id: 10, nome: 'Pizzas & Massas' },
  ],
  produtos: [
    {
      id: 101,
      nome: 'Pizza Margherita',
      descricao: 'Molho de tomate, mussarela e manjericão fresco.',
      preco: 48,
      imagem_url: '',
      imagens_galeria: [],
      categoria_id: 10,
    },
  ],
};

type CapturedOrder = {
  restaurante_id?: number;
  cliente_nome?: string;
  cliente_telefone?: string;
  whatsapp_status_opt_in?: boolean;
  tipo_pedido?: string;
  taxa_entrega?: number;
  forma_pagamento?: string;
  forma_pagamento_detalhe?: string;
  endereco_entrega?: string;
  address_snapshot?: {
    logradouro?: string;
    numero?: string;
    bairro?: string;
    cidade?: string;
    uf?: string;
    cep?: string;
    latitude?: number | null;
    longitude?: number | null;
  };
  itens?: Array<{ produto_id?: string | number; quantidade?: number }>;
};

type BackendOptions = {
  orderConflictDetail?: string;
  menu?: Pick<typeof basePublicMenuPayload, "produtos" | "categorias">;
  statusOverride?: string;
  orderStatus?: string;
  orderClosed?: boolean;
  restaurant?: Partial<typeof basePublicMenuPayload.restaurante> & {
    delivery_ativo?: boolean;
    tipos_pedido_ativos?: string[];
    pagamento_online_ativo?: boolean;
    avisos_whatsapp_disponiveis?: boolean;
    pedido_minimo?: number;
    aceitando_pedidos?: boolean;
    motivo_indisponibilidade?: string;
    origem_disponibilidade?: string;
    proxima_abertura?: string;
    proxima_abertura_texto?: string;
  };
};

async function mockPublicMenuBackend(
  page: Page,
  capturedOrders: CapturedOrder[],
  options: BackendOptions = {},
) {
  let otpRequests = 0;

  await page.route(`${API_ORIGIN}/**`, async route => {
    const request = route.request();
    const { pathname } = new URL(request.url());

    if (pathname === '/api/cardapio-digital/public') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          ...basePublicMenuPayload,
          ...options.menu,
          restaurante: {
            ...basePublicMenuPayload.restaurante,
            aceitando_pedidos: options.statusOverride !== "Forçado Fechado",
            origem_disponibilidade: options.statusOverride === "Forçado Fechado" ? "forced_closed" : "cash_open",
            ...options.restaurant,
            status_override: options.statusOverride ?? basePublicMenuPayload.restaurante.status_override,
          },
        }),
      });
      return;
    }

    if (pathname.includes('/cardapio/clientes/otp/')) {
      otpRequests += 1;
      await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'WhatsApp indisponível' }) });
      return;
    }

    if (pathname === '/cardapio/pedidos' && request.method() === 'POST') {
      const order = request.postDataJSON() as CapturedOrder;
      capturedOrders.push(order);
      if (options.orderConflictDetail) {
        await route.fulfill({
          status: 409,
          contentType: 'application/json',
          body: JSON.stringify({ detail: options.orderConflictDetail }),
        });
        return;
      }
      await route.fulfill({
        status: 201,
        contentType: 'application/json',
        body: JSON.stringify({
          comanda_id: 'pedido-e2e',
          numero_pedido: 4321,
          total: 48 + Number(order.taxa_entrega || 0),
        }),
      });
      return;
    }

    if (pathname.startsWith('/cardapio/pedidos/') && pathname.endsWith('/status')) {
      const parts = pathname.split('/');
      const orderId = parts[3];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: orderId,
          numero_pedido: orderId === 'pedido-e2e-2' ? 4322 : 4321,
          status: orderId === 'pedido-e2e-2' ? 'producao' : (options.orderStatus ?? 'pendente'),
          tipo: orderId === 'pedido-e2e-2' ? 'Delivery' : 'Retirada',
          total: orderId === 'pedido-e2e-2' ? 60 : 48,
          fechada: Boolean(options.orderClosed),
          itens: [{ id: 'item-e2e', nome: 'Pizza Margherita', quantidade: 1 }],
        }),
      });
      return;
    }

    if (pathname.startsWith('/api/cardapio/pedidos/acompanhar/') && pathname.endsWith('/summary')) {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          id: 'pedido-e2e', numero_pedido: 4321,
          status: options.orderStatus ?? 'pendente', tipo: 'Retirada', total: 48,
          fechada: Boolean(options.orderClosed),
        }),
      });
      return;
    }

    if (pathname === '/cardapio/clientes/me') {
      await route.fulfill({ status: 401, contentType: 'application/json', body: JSON.stringify({ detail: 'sem sessão' }) });
      return;
    }

    await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({}) });
  });

  return { getOtpRequests: () => otpRequests };
}

test('tempo do catálogo mede a requisição real sem duplicar abertura nem criar pedido', async ({ page }) => {
  const orders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, orders);
  await page.route(`${API_ORIGIN}/api/cardapio-digital/public?*`, async route => {
    await new Promise(resolve => setTimeout(resolve, 200));
    await route.fallback();
  });
  await page.goto(`/?view=cardapio&restaurante_id=2&vitrine=${variant}`);
  await expect(page.getByText('Pizza Margherita', { exact: true }).first()).toBeVisible();
  const events = await page.evaluate(() => window.__KOMA_ANALYTICS_EVENTS__?.filter(event => event.event === 'public_menu_viewed') || []);
  expect(events).toHaveLength(1);
  expect(events[0].properties.catalog_load_ms).toBeGreaterThanOrEqual(200);
  expect(Number.isFinite(events[0].properties.catalog_load_ms)).toBe(true);
  expect(orders).toEqual([]);
});

test('bloqueio autoritativo encerra o checkout sem reenviar o pedido', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders, { orderConflictDetail: ORDERING_BLOCK_CONFLICT_DETAIL });
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Ana Teste');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
  await page.getByRole('button', { name: /Retirada/ }).click();
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
  await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Novos pedidos bloqueados' })).toBeVisible();
  await expect(page.locator('#btn-place-order-final')).toBeHidden();
  await expect(page.getByRole('button', { name: 'Voltar ao cardápio' })).toBeVisible();
  expect(capturedOrders).toHaveLength(1);
});

async function expectNoHorizontalOverflow(page: Page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow).toBeLessThanOrEqual(1);
}

async function openCart(page: Page) {
  if (!(await page.locator('#cart-drawer-container').isVisible().catch(() => false))) {
    const trigger = page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first();
    await trigger.click();
  }
  await expect(page.getByRole('heading', { name: 'Sua sacola', exact: true })).toBeVisible();
}

test('sacola abre no primeiro toque real pela navegação móvel', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'Regressão de toque coberta no viewport mobile com touch real.');

  await mockPublicMenuBackend(page, []);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').tap();

  const cartTrigger = page.locator('#mobile-nav-cart');
  const mobileNav = page.locator('#koma-art-dock');
  await expect(cartTrigger).toBeVisible();
  await expect(cartTrigger).toHaveAccessibleName(/^Sacola, 1 item, R\$\s*48,00$/);
  await expect(mobileNav).toBeVisible();
  await expect(page.locator('#floating-cart-trigger')).toBeHidden();
  await expect(page.locator('#floating-order-chat-trigger')).toBeHidden();

  const cartBox = await cartTrigger.boundingBox();
  const navBox = await mobileNav.boundingBox();
  expect(cartBox).not.toBeNull();
  expect(navBox).not.toBeNull();
  expect(cartBox!.y).toBeGreaterThanOrEqual(navBox!.y);
  expect(cartBox!.y + cartBox!.height).toBeLessThanOrEqual(navBox!.y + navBox!.height);

  const hitTarget = await page.evaluate(({ x, y }) => {
    const node = document.elementFromPoint(x, y);
    return Boolean(node?.closest('#mobile-nav-cart'));
  }, {
    x: cartBox!.x + cartBox!.width / 2,
    y: cartBox!.y + cartBox!.height / 2,
  });
  expect(hitTarget).toBe(true);

  await cartTrigger.tap();
  await expect(page.locator('#cart-drawer-container')).toBeVisible();
  await page.locator('#btn-close-cart').tap();

  await expect(page.locator('#btn-cart-header')).toBeHidden();
});

test('dock oculta com a sacola aberta e volta tocável ao fechá-la', async ({ page }, testInfo) => {
  test.skip(!['mobile-360', 'mobile-390', 'mobile-412', 'mobile-430'].includes(testInfo.project.name), 'Toque mobile real.');
  await mockPublicMenuBackend(page, []);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').tap();
  const cart = page.locator('#cart-drawer-container');
  const dock = page.locator('#koma-art-dock');
  const cdp = await page.context().newCDPSession(page);
  try {
    for (const tab of ['orders', 'account', 'home'] as const) {
      await dock.locator('#mobile-nav-cart').tap();
      await expect(cart).toBeVisible();
      await expect(dock).toBeHidden();
      const overlay = (await page.locator('#cart-overlay').boundingBox())!;
      const viewportHeight = await page.evaluate(() => window.innerHeight);
      expect(overlay.y + overlay.height).toBeGreaterThanOrEqual(viewportHeight - 1);
      await page.locator('#btn-close-cart').tap();
      await expect(cart).toBeHidden();
      await expect(dock).toBeVisible();
      const button = dock.locator(`#mobile-nav-${tab}`);
      const box = (await button.boundingBox())!;
      const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
      expect(await page.evaluate(({x, y}) => document.elementFromPoint(x, y)?.closest('button')?.id, point)).toBe(`mobile-nav-${tab}`);
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [point] });
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
      await expect(button).toHaveAttribute('aria-current', 'page');
      await expect(cart).toBeHidden();
    }
    await dock.locator('#mobile-nav-cart').tap();
    await expect(cart.getByRole('heading', { name: '1× Pizza Margherita', exact: true })).toBeVisible();
  } finally {
    await cdp.detach();
  }
});

test('dock mantém uma superfície ativa e preserva a sacola ao alternar por toque', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'Toque real no dock mobile.');
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').tap();
  const cart = page.locator('#cart-drawer-container');
  const orders = page.locator('#orders-drawer-panel');
  const auth = page.locator('#auth-modal-overlay');
  const dock = page.locator('#koma-art-dock');
  const closeCart = page.locator('#btn-close-cart');
  const tapTab = async (tab: string) => {
    const button = dock.locator(`#mobile-nav-${tab}`);
    await button.tap();
    if (tab !== 'cart') {
      await expect(button).toHaveAttribute('aria-current', 'page');
    }
  };
  await page.getByRole('button', { name: 'Ver sacola com 1 item' }).tap();
  await expect(cart).toBeVisible();
  await expect(dock).toBeHidden();
  await expect(orders).toBeHidden();
  await closeCart.tap();
  await expect(dock).toBeVisible();
  for (let i = 0; i < 3; i++) {
    await tapTab('orders');
    await expect(orders.getByText('Nenhum pedido por aqui ainda')).toBeVisible();
    await expect(cart).toBeHidden();
    await tapTab('cart');
    await expect(cart).toBeVisible();
    await expect(dock).toBeHidden();
    await expect(orders).toBeHidden();
    await expect(cart.getByRole('heading', { name: '1× Pizza Margherita', exact: true })).toBeVisible();
    await closeCart.tap();
    await expect(dock).toBeVisible();
    await tapTab('account');
    await expect(auth).toBeVisible();
    await expect(cart).toBeHidden();
    await tapTab('home');
    await expect(auth).toBeHidden();
    await expect(orders).toBeHidden();
    await expect(cart).toBeHidden();
  }
  await tapTab('orders');
  await orders.getByRole('button', { name: 'Fechar', exact: true }).tap();
  await tapTab('cart');
  await expect(cart).toBeVisible();
  await expect(dock).toBeHidden();
  await closeCart.tap();
  await expect(dock).toBeVisible();
  await tapTab('orders');
  await expect(orders).toBeVisible();
  await tapTab('cart');
  await expect(cart).toBeVisible();
  await expect(dock).toBeHidden();
  await expect(orders).toBeHidden();
  await expect(cart.getByRole('heading', { name: '1× Pizza Margherita', exact: true })).toBeVisible();
  expect(capturedOrders).toHaveLength(0);
});

test('dock aceita toque bruto nas bordas e alternância rápida sem perder ações', async ({ page }, testInfo) => {
  test.skip(!['mobile-360', 'mobile-390', 'mobile-412', 'mobile-430'].includes(testInfo.project.name), 'Toque mobile real.');
  await mockPublicMenuBackend(page, []);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').tap();
  await expect(page.locator('#mobile-nav-cart')).toBeVisible();
  const dock = page.locator('#koma-art-dock');
  const cart = page.locator('#cart-drawer-container');
  const tabs = ['home', 'orders', 'cart', 'account'] as const;
  const points = Object.fromEntries(await Promise.all(tabs.map(async tab => {
    const b = (await page.locator(`#mobile-nav-${tab}`).boundingBox())!;
    return [tab, { x: b.x + b.width / 2, y: b.y + 1, centerY: b.y + b.height / 2 }];
  })));
  const cdp = await page.context().newCDPSession(page);
  const tap = async (tab: typeof tabs[number], edge = false) => {
    const p = points[tab];
    await cdp.send('Input.dispatchTouchEvent', {type:'touchStart', touchPoints:[{x:p.x,y:edge?p.y:p.centerY}]});
    // Give the press animation enough time to run while the finger is down.
    if (edge) await page.waitForTimeout(80);
    await cdp.send('Input.dispatchTouchEvent', {type:'touchEnd',touchPoints:[]});
  };
  const check = async (tab: typeof tabs[number]) => {
    if (tab === 'cart') {
      await expect(cart).toBeVisible({ timeout: 2000 });
      await expect(dock).toBeHidden({ timeout: 2000 });
      await page.locator('#btn-close-cart').tap();
      await expect(dock).toBeVisible({ timeout: 2000 });
      return;
    }
    await expect(page.locator(`#mobile-nav-${tab}`)).toHaveAttribute('aria-current','page',{timeout:1000});
    await expect(page.locator('#cart-drawer-container:visible, #orders-drawer-panel:visible, #auth-modal-overlay:visible')).toHaveCount(tab === 'home' ? 0 : 1, { timeout: 2000 });
  };
  for (const tab of ['orders','cart','orders','cart','account','home'] as const) {
    await tap(tab, true);
    await check(tab);
  }
  for (let i=0;i<4;i++) {
    for (const tab of ['orders','cart','orders','home','cart','account','home'] as const) {
      await tap(tab);
      await check(tab);
    }
  }
  await tap('cart');
  await expect(cart.getByRole('heading',{name:'1× Pizza Margherita'})).toBeVisible();
  await expect(dock).toBeHidden();
  await cdp.detach();
});

test('dock mantém alvo fixo e recebe cada toque consecutivo inclusive na margem', async ({page}, testInfo) => {
  test.skip(!['mobile-360','mobile-390','mobile-412','mobile-430'].includes(testInfo.project.name), 'Toque mobile real.');
  await mockPublicMenuBackend(page, []);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').tap();
  const dock = page.locator('#koma-art-dock');
  await expect(dock).toBeVisible();
  const tabs = ['home','orders','cart','account'] as const;
  const b = (await dock.boundingBox())!;
  const hit = await page.evaluate(({x,y,width,height}) => {
    return [0,1,2,3].map(i => document.elementFromPoint(x+width*(i+0.5)/4,y+3)?.closest('button')?.id || null);
  }, b);
  expect(hit).toEqual(tabs.map(t=>`mobile-nav-${t}`));
  await page.evaluate(() => {
    (window as any).__dockTouchClicks = [];
    document.addEventListener('click',e=>{
      const button=(e.target as Element)?.closest('#koma-art-dock button');
      if(button) (window as any).__dockTouchClicks.push(button.id);
    },true);
  });
  const centers = Object.fromEntries(await Promise.all(tabs.map(async tab => {
    const rect = (await page.locator(`#mobile-nav-${tab}`).boundingBox())!;
    return [tab,{x:rect.x+rect.width/2,y:rect.y+rect.height/2}];
  })));
  const cdp=await page.context().newCDPSession(page);
  const sequence = ['orders','orders','home','orders','account','home'] as const;
  for(const [i,tab] of sequence.entries()) {
    const point = i < 2 ? {x:b.x+b.width*(tabs.indexOf(tab)+0.5)/4,y:b.y+3} : centers[tab];
    await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[point]});
    await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }
  await expect.poll(()=>page.evaluate(()=> (window as any).__dockTouchClicks)).toEqual(sequence.map(t=>`mobile-nav-${t}`));
  await expect(page.locator('#mobile-nav-home')).toHaveAttribute('aria-current','page');
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[centers.cart]});
  await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  await expect(page.locator('#cart-drawer-container')).toBeVisible();
  await expect(dock).toBeHidden();
  await page.locator('#btn-close-cart').tap();
  await expect(dock).toBeVisible();
  expect(await page.evaluate(()=>window.visualViewport?.scale)).toBe(1);
  await expect(page.locator('#cart-drawer-container:visible, #orders-drawer-panel:visible, #auth-modal-overlay:visible')).toHaveCount(0);
  await cdp.detach();
});

test('retomada por notificação não disputa o controle do dock com a sacola', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'mobile-390', 'Toque real no dock mobile.');
  await page.addInitScript(() => {
    localStorage.setItem('koma_active_orders', JSON.stringify([{
      id: 'pedido-e2e-push', numero_pedido: 4321, restaurante_id: 2,
      tipo: 'Retirada', total: 48, timestamp: Date.now(), status: 'pendente',
      idempotency_key: 'push-e2e-key', tracking_token: 'qa-capability-token',
    }]));
  });
  await mockPublicMenuBackend(page, []);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}#koma-order=pedido-e2e-push`);
  await expect(page.locator('#orders-drawer-panel')).toBeVisible();
  await expect(page.locator('#mobile-nav-orders')).toHaveAttribute('aria-current', 'page');
  await page.locator('#mobile-nav-home').tap();
  await expect(page.locator('#orders-drawer-panel')).toBeHidden();
  await page.locator('#btn-fast-add-101').tap();
  await page.getByRole('button', { name: 'Ver sacola com 1 item' }).tap();
  await expect(page.locator('#cart-drawer-container')).toBeVisible();
  await expect(page.locator('#koma-art-dock')).toBeHidden();
  await expect(page.locator('#orders-drawer-panel')).toBeHidden();
  await page.locator('#btn-close-cart').tap();
  await expect(page.locator('#koma-art-dock')).toBeVisible();
  await page.locator('#mobile-nav-orders').tap();
  await expect(page.locator('#orders-drawer-panel')).toBeVisible();
  await page.locator('#mobile-nav-cart').tap();
  await expect(page.locator('#cart-drawer-container')).toBeVisible();
  await expect(page.locator('#koma-art-dock')).toBeHidden();
  await expect(page.locator('#orders-drawer-panel')).toBeHidden();
});

async function openReceiving(page: Page) {
  await page.locator('[data-step-id=contact]').click();
  await page.locator('#input-guest-phone').fill('85999999999');
  await page.locator('#input-guest-name').fill('Maria QA');
  await page.locator('[data-step-id=delivery]').click();
}

async function fillDeliveryAddress(page: Page) {
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
  await page.locator('#delivery-address-bairro').fill('Centro');
  await page.locator('#delivery-address-logradouro').fill('Rua das Flores');
  await page.locator('#delivery-address-numero').fill('123');
}

test('cartão do produto mantém detalhes e adição como controles separados', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders);

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  const card = page.locator('#product-card-101');
  await expect(card).not.toHaveAttribute('role', 'button');
  await expect(card.locator('button button, [role="button"] button')).toHaveCount(0);

  const detailsButton = card.getByRole('button', { name: /Pizza Margherita.*ver detalhes/ });
  await detailsButton.focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('button', { name: 'Fechar detalhes do produto' })).toBeVisible();
  await page.getByRole('button', { name: 'Fechar detalhes do produto' }).click();

  await card.getByRole('button', { name: 'Adicionar Pizza Margherita à sacola' }).click();
  const closeCart = page.getByRole('button', { name: 'Fechar sacola' });
  if (await closeCart.isVisible()) await closeCart.click();
  await card.getByRole('button', { name: 'Adicionar mais uma unidade de Pizza Margherita' }).click();
  if (await closeCart.isVisible()) await closeCart.click();
  await expect(card.locator('#qty-101')).toHaveText('2');
  await expect(page.getByRole('button', { name: 'Fechar detalhes do produto' })).toHaveCount(0);
  await card.getByRole('button', { name: 'Remover uma unidade de Pizza Margherita' }).click();
  await expect(card.locator('#qty-101')).toHaveText('1');
  await expect(page.getByRole('button', { name: 'Fechar detalhes do produto' })).toHaveCount(0);
  await openCart(page);
  await expect(page.getByRole('heading', { name: 'Sua sacola', exact: true })).toBeVisible();
  expect(capturedOrders).toHaveLength(0);
});

test('sacola orienta o visitante até cada campo inválido e bloqueia a página de fundo', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders, {
    restaurant: { pagamento_online_ativo: true },
  });

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  const cartHeader = page.locator('#btn-cart-header');
  if (await cartHeader.isVisible()) {
    await expect(cartHeader).toHaveAttribute('aria-label', 'Sua sacola, 0 itens');
  }
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  if (await cartHeader.isVisible()) {
    await expect(cartHeader).toHaveAttribute('aria-label', 'Sua sacola, 1 item');
  }
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('hidden');

  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.locator('#btn-confirm-order').click();
  const phone = page.locator('#input-guest-phone');
  await expect(phone).toBeFocused();
  await expect(phone).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#cart-checkout-error')).toHaveText('Informe um celular válido com DDD e seu nome.');

  await phone.fill('85999999999');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.locator('#btn-confirm-order').click();
  const name = page.locator('#input-guest-name');
  await expect(name).toBeFocused();
  await expect(name).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#cart-checkout-error')).toHaveText('Informe seu nome para o restaurante identificar o pedido.');

  await name.fill('Cliente Teste');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
  await page.getByRole('button', { name: /^Entrega\b/ }).click();
  await page.locator('#btn-confirm-order').click();
  const address = page.locator('#delivery-address-logradouro');
  await expect(address).toBeFocused();
  await expect(page.locator('#cart-checkout-error')).toHaveText('Informe o logradouro.');
  await fillDeliveryAddress(page);
  await page.locator('#btn-confirm-order').click();
  await page.locator('#btn-confirm-order').click();
  await expect(page.locator('#payment-option-pix')).toBeFocused();
  await expect(page.locator('#cart-checkout-error')).toHaveText('Escolha uma forma de pagamento disponível para este restaurante.');

  await page.locator('#payment-option-pix').click();
  await page.locator('#btn-confirm-order').click();
  const email = page.locator('#input-customer-email');
  await expect(email).toBeFocused();
  await expect(email).toHaveAttribute('aria-invalid', 'true');
  await expect(page.locator('#cart-checkout-error')).toHaveText('Informe um e-mail válido para gerar o Pix.');

  await page.locator('#btn-close-cart').click();
  await expect.poll(() => page.evaluate(() => document.body.style.overflow)).toBe('');
  expect(capturedOrders).toHaveLength(0);
});

test('modalidade removida ao vivo exige escolha explícita na sacola e na revisão', async ({ page }) => {
  const orders: CapturedOrder[] = [];
  const restaurant = { tipos_pedido_ativos: ['delivery', 'retirada', 'consumo_local'] };
  await mockPublicMenuBackend(page, orders, { restaurant });
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws/cliente?*', ws => { socket = ws; });
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  const cart = page.locator('#cart-drawer-container');
  await cart.getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Ana Teste');
  await cart.getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await cart.getByRole('button', { name: 'Receber', exact: true }).click();
  const dineIn = cart.getByRole('button', { name: /^Consumo local/ });
  await dineIn.click();
  await expect(dineIn).toHaveAttribute('aria-pressed', 'true');
  await expect.poll(() => Boolean(socket)).toBe(true);
  restaurant.tipos_pedido_ativos = ['delivery', 'retirada'];
  socket!.send(JSON.stringify({ type: 'config_updated' }));
  await expect(dineIn).toBeDisabled();
  await expect(cart.getByText(/Consumo local não está mais disponível/)).toBeVisible();
  await expect(cart.getByRole('button', { name: /^Entrega\b/ })).toHaveAttribute('aria-pressed', 'false');
  await expect(cart.getByRole('button', { name: /^Retirada/ })).toHaveAttribute('aria-pressed', 'false');
  await expect(cart.locator('#btn-confirm-order')).toBeDisabled();
  restaurant.tipos_pedido_ativos = ['delivery', 'retirada', 'consumo_local'];
  socket!.send(JSON.stringify({ type: 'config_updated' }));
  await expect(dineIn).toBeEnabled();
  await expect(dineIn).toHaveAttribute('aria-pressed', 'true');
  await cart.getByRole('button', { name: 'Pagamento', exact: true }).click();
  await cart.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await cart.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  restaurant.tipos_pedido_ativos = ['delivery', 'retirada'];
  socket!.send(JSON.stringify({ type: 'config_updated' }));
  const checkout = page.locator('#checkout-card');
  await expect(checkout.getByText(/Consumo local não está mais disponível/)).toBeVisible();
  await checkout.getByRole('button', { name: 'Escolher outra modalidade' }).click();
  await expect(cart.locator('#cart-receive-methods-content')).toBeVisible();
  await expect(dineIn).toBeDisabled();
  await expect(cart.getByRole('button', { name: /^Retirada/ })).toHaveAttribute('aria-pressed', 'false');
  await cart.getByRole('button', { name: /^Retirada/ }).click();
  await cart.getByRole('button', { name: 'Pagamento', exact: true }).click();
  await cart.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await cart.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  await checkout.getByRole('button', { name: 'Enviar pedido', exact: true }).click();
  await expect(page.getByText('Pedido recebido', { exact: true })).toBeVisible();
  expect(orders).toHaveLength(1);
  expect(orders[0].tipo_pedido).toBe('retirada');
});

test('preflight bloqueia modalidade revogada sem evento websocket antes do POST', async ({ page }) => {
  const orders: CapturedOrder[] = [];
  const restaurant = { tipos_pedido_ativos: ['delivery', 'retirada', 'consumo_local'] };
  await mockPublicMenuBackend(page, orders, { restaurant });
  await page.routeWebSocket('**/ws/**', () => {});
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  const cart = page.locator('#cart-drawer-container');
  await cart.getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Ana Teste');
  await cart.getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await cart.getByRole('button', { name: 'Receber', exact: true }).click();
  await cart.getByRole('button', { name: /^Consumo local/ }).click();
  await cart.getByRole('button', { name: 'Pagamento', exact: true }).click();
  await cart.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await cart.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  restaurant.tipos_pedido_ativos = ['retirada'];
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.getByText(/Consumo local não está mais disponível/)).toBeVisible();
  expect(orders).toHaveLength(0);
  await page.getByRole('button', { name: 'Revisar sacola' }).click();
  await expect(cart.locator('#cart-receive-methods-content')).toBeVisible();
  await expect(cart.getByRole('button', { name: /^Consumo local/ })).toBeDisabled();
});

test('replay de envio incerto conserva chave mesmo com modalidade desativada', async ({ page }) => {
  const restaurant = { tipos_pedido_ativos: ['delivery', 'retirada', 'consumo_local'] };
  await mockPublicMenuBackend(page, [], { restaurant });
  let socket: WebSocketRoute | undefined;
  await page.routeWebSocket('**/ws/cliente?*', ws => { socket = ws; });
  const sent: Array<{ key: string | undefined; body: unknown }> = [];
  await page.route(`${API_ORIGIN}/cardapio/pedidos`, async route => {
    sent.push({ key: route.request().headers()['x-idempotency-key'], body: route.request().postDataJSON() });
    await route.fulfill(sent.length === 1
      ? { status: 503, json: { detail: 'Resposta indisponível' } }
      : { status: 201, json: { comanda_id: 'pedido-replay', numero_pedido: 4321, total: 48 } });
  });
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  const cart = page.locator('#cart-drawer-container');
  await cart.getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Ana Teste');
  await cart.getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await cart.getByRole('button', { name: 'Receber', exact: true }).click();
  await cart.getByRole('button', { name: /^Consumo local/ }).click();
  await cart.getByRole('button', { name: 'Pagamento', exact: true }).click();
  await cart.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await cart.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();
  const recover = page.getByRole('button', { name: 'Conferir tentativa anterior' });
  await expect(recover).toBeVisible();
  const refresh = page.waitForResponse(res => res.url().includes('/api/cardapio-digital/public') && res.ok());
  restaurant.tipos_pedido_ativos = ['retirada'];
  await expect.poll(() => Boolean(socket)).toBe(true);
  socket!.send(JSON.stringify({ type: 'config_updated' }));
  await refresh;
  await expect(page.getByRole('list', { name: 'Modalidades disponíveis' }).getByText('Consumo local')).toHaveCount(0);
  await recover.click();
  await expect(page.getByText('Pedido recebido', { exact: true })).toBeVisible();
  expect(sent).toHaveLength(2);
  expect(sent[0].key).toBeTruthy();
  expect(sent[1]).toEqual(sent[0]);
});

test('visitante conclui retirada sem depender do WhatsApp em todos os tamanhos de tela', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  const backend = await mockPublicMenuBackend(page, capturedOrders);

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);

  await expect(page.getByText('Pizzeria Bella Italia', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pizza Margherita', exact: true }).first()).toBeVisible();
  await expect(page.getByRole('searchbox')).toBeVisible();
  await expect(page.getByText('Pizzas & Massas', { exact: true }).first()).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await page.locator('#btn-fast-add-101').click();
  await openCart(page);

  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Ana Teste');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
  await page.getByRole('button', { name: /Retirada/ }).click();
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
  await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();

  await expect(page.getByRole('heading', { name: 'Confira seu pedido', exact: true })).toBeVisible();
  await expect(page.locator('#checkout-whatsapp-status-opt-in')).toHaveCount(0);
  const paymentSummary = page.locator('#checkout-card');
  await expect(paymentSummary.getByText('Não há cobrança online nesta etapa.', { exact: true })).toBeVisible();
  await expect(paymentSummary.getByText(/^Dinheiro\s*· na retirada$/)).toBeVisible();
  await expect(page.getByText('Ana Teste', { exact: true })).toBeVisible();
  await expect(page.getByText(/R\$\s*48,00/).last()).toBeVisible();

  await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();

  await expect(page.getByText('Pedido recebido', { exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pedido #4321', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Acompanhar pedido ao vivo', exact: true }).click();
  await expect(page.locator('#orders-drawer-panel').getByText('Aguardando aceite', { exact: true })).toBeVisible();

  expect(capturedOrders).toHaveLength(1);
  expect(capturedOrders[0]).toMatchObject({
    restaurante_id: 2,
    cliente_nome: 'Ana Teste',
    cliente_telefone: '85999999999',
    tipo_pedido: 'retirada',
    taxa_entrega: 0,
    forma_pagamento: 'na_entrega',
    forma_pagamento_detalhe: 'dinheiro',
  });
  expect(capturedOrders[0].itens).toEqual([
    expect.objectContaining({ produto_id: '101', quantidade: 1 }),
  ]);
  expect(backend.getOtpRequests()).toBe(0);
  await expectNoHorizontalOverflow(page);
});

test('visitante consegue revisar delivery com endereço sem OTP', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  const backend = await mockPublicMenuBackend(page, capturedOrders);

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Bruno Cliente');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85988887777');
  const deliveryButton = page.getByRole('button', { name: /^Entrega\b/ });
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
  await deliveryButton.click();
  await expect(deliveryButton).toHaveAttribute('aria-pressed', 'true');
  await fillDeliveryAddress(page);
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();

  const canonicalAddress = 'Rua das Flores, 123, Centro';
  await expect(page.locator('#checkout-card').getByText(canonicalAddress, { exact: true })).toBeVisible();
  await expect(page.locator('#checkout-card').getByRole('heading', { name: 'Entrega', exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();
  await expect(page.getByText('Pedido recebido', { exact: true })).toBeVisible();

  expect(capturedOrders).toHaveLength(1);
  expect(capturedOrders[0]).toMatchObject({
    cliente_nome: 'Bruno Cliente',
    cliente_telefone: '85988887777',
    tipo_pedido: 'delivery',
    taxa_entrega: 0,
    endereco_entrega: canonicalAddress,
  });
  expect(backend.getOtpRequests()).toBe(0);
});

test('consulta de CEP alimenta o snapshot universal e permite correção manual', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1366', 'Fluxo de CEP coberto uma vez por matriz.');
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders);
  await page.route('https://viacep.com.br/ws/60000000/json/', route => route.fulfill({ json: {
    cep: '60000-000', logradouro: 'Rua Antiga', bairro: 'Centro', localidade: 'Fortaleza', uf: 'CE',
  } }));
  await page.route('https://viacep.com.br/ws/60165121/json/', route => route.fulfill({ json: {
    cep: '60165-121', logradouro: 'Avenida Beira Mar', bairro: 'Meireles',
    localidade: 'Fortaleza', uf: 'CE',
  } }));

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Cliente CEP');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85988887777');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
  await page.getByRole('button', { name: /^Entrega\b/ }).click();
  const toggleCep = page.locator('#delivery-address-toggle-cep');
  if (await toggleCep.isVisible().catch(() => false)) await toggleCep.click();
  await page.locator('#delivery-address-cep').fill('60000000');
  await expect(page.locator('#delivery-address-logradouro')).toHaveValue('Rua Antiga');
  await page.locator('#delivery-address-cep').fill('60165121');

  await expect(page.locator('#delivery-address-logradouro')).toHaveValue('Avenida Beira Mar');
  await expect(page.locator('#delivery-address-bairro')).toHaveValue('Meireles');
  await page.locator('#delivery-address-logradouro').fill('Rua corrigida');
  await page.locator('#delivery-address-cep').fill('60000000');
  await expect(page.locator('[data-postal-code-status=found]')).toContainText('Rua Antiga');
  await expect(page.locator('#delivery-address-logradouro')).toHaveValue('Rua corrigida');
  await page.locator('#delivery-address-cep').fill('60165121');
  await expect(page.locator('[data-postal-code-status=found]')).toContainText('Avenida Beira Mar');
  await page.locator('#delivery-address-logradouro').fill('Avenida Beira Mar');
  await page.locator('#delivery-address-numero').fill('1001');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();
  await expect(page.getByText('Pedido recebido', { exact: true })).toBeVisible();

  expect(capturedOrders).toHaveLength(1);
  expect(capturedOrders[0].address_snapshot).toMatchObject({
    logradouro: 'Avenida Beira Mar',
    numero: '1001',
    bairro: 'Meireles',
    cidade: 'Fortaleza',
    uf: 'CE',
    cep: '60165121',
    latitude: null, longitude: null,
  });
});

test('consulta de CEP ignora resposta antiga que chega fora de ordem', async ({ page }, testInfo) => {
  test.skip(testInfo.project.name !== 'desktop-1366', 'Concorrência de CEP coberta uma vez por matriz.');
  await mockPublicMenuBackend(page, []);
  const requestedPostalCodes: string[] = [];
  await page.route('https://viacep.com.br/ws/**', async route => {
    const first = route.request().url().includes('60000000');
    requestedPostalCodes.push(first ? '60000000' : '60165121');
    if (first) await new Promise(resolve => setTimeout(resolve, 700));
    await route.fulfill({ json: first
      ? { cep: '60000-000', logradouro: 'Rua Antiga', bairro: 'Centro', localidade: 'Fortaleza', uf: 'CE' }
      : { cep: '60165-121', logradouro: 'Rua Atual', bairro: 'Meireles', localidade: 'Fortaleza', uf: 'CE' }
    });
  });

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  await page.locator('[data-step-id=contact]').click();
  await page.locator('#input-guest-phone').fill('85999999999');
  await page.locator('#input-guest-name').fill('Maria QA');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
  await page.getByRole('button', { name: /^Entrega\b/ }).click();
  const toggleCep2 = page.locator('#delivery-address-toggle-cep');
  if (await toggleCep2.isVisible().catch(() => false)) await toggleCep2.click();
  const cep = page.locator('#delivery-address-cep');
  await cep.fill('60000000');
  await expect.poll(() => requestedPostalCodes).toContain('60000000');
  await cep.fill('60165121');
  await expect(page.locator('#delivery-address-logradouro')).toHaveValue('Rua Atual');
  await page.waitForTimeout(800);
  await expect(page.locator('#delivery-address-logradouro')).toHaveValue('Rua Atual');
});

test('delivery pausado mantém retirada abaixo do mínimo e cartão presencial', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders, {
    restaurant: {
      delivery_ativo: false,
      pagamento_online_ativo: false,
      pedido_minimo: 100,
    },
  });

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await expect(page.locator('.km-status-inline')).toContainText('Aberto');
  await expect(page.locator('.km-store-modalities')).toContainText('Somente retirada');
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);

  await page.locator('[data-step-id=contact]').click();
  await page.locator('#input-guest-phone').fill('85999999999');
  await page.locator('#input-guest-name').fill('Maria QA');
  await page.locator('[data-step-id=delivery]').click();
  const deliveryButton = page.getByRole('button', { name: /^Entrega\b/ });
  await expect(deliveryButton).toBeDisabled();
  await expect(deliveryButton).toContainText('Indisponível no momento');
  await expect(page.getByRole('button', { name: 'Pix', exact: true })).toHaveCount(0);
  await expect(page.getByText(/Faltam .* pedido mínimo/)).toHaveCount(0);

  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Carla Retirada');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85977776666');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
  await page.getByRole('button', { name: 'Cartão de crédito', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  await expect(page.locator('#checkout-card').getByText(/^Cartão de crédito\s*· na retirada$/)).toBeVisible();
  await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();

  await expect(page.getByText('Pedido recebido', { exact: true })).toBeVisible();
  expect(capturedOrders).toHaveLength(1);
  expect(capturedOrders[0]).toMatchObject({
    tipo_pedido: 'retirada',
    taxa_entrega: 0,
    forma_pagamento: 'na_entrega',
    forma_pagamento_detalhe: 'cartao_credito',
  });
});

test('loja pausada mantém catálogo consultável e bloqueia criação de pedido', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders, { statusOverride: 'Forçado Fechado' });

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await expect(page.getByText('Pedidos pausados.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pizza Margherita', exact: true }).first()).toBeVisible();
  const pausedAddButton = page.locator('#btn-fast-add-101');
  await expect(pausedAddButton).toBeDisabled();
  await expect(pausedAddButton).toHaveAttribute('aria-label', /O restaurante pausou novos pedidos/);
  await expect(page.locator('#floating-cart-trigger')).toHaveCount(0);
  expect(capturedOrders).toHaveLength(0);
});

test('caixa fechado mantém catálogo consultável e bloqueia pedidos', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders, {
    statusOverride: 'Automático',
    restaurant: {
      aceitando_pedidos: false,
      motivo_indisponibilidade: 'O estabelecimento está fechado até a abertura do caixa.',
      origem_disponibilidade: 'cash_closed',
    },
  });

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await expect(page.locator('#menu-availability')).toContainText('Aguardando abertura do caixa.');
  await expect(page.getByText('Estabelecimento fechado. Aguardando abertura do caixa.', { exact: false })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Pizza Margherita', exact: true }).first()).toBeVisible();
  const closedAddButton = page.locator('#btn-fast-add-101');
  await expect(closedAddButton).toBeDisabled();
  await expect(closedAddButton).toHaveAttribute('aria-label', /Aguardando abertura do caixa\./);
  await expect(page.locator('#floating-cart-trigger')).toHaveCount(0);
  expect(capturedOrders).toHaveLength(0);
});

test('modo automático mostra aberto quando a política do servidor aceita pedidos', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders, {
    statusOverride: 'Automático',
    restaurant: {
      aceitando_pedidos: true,
      origem_disponibilidade: 'cash_open',
    },
  });

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await expect(page.locator('.km-status-inline')).toContainText('Aberto');
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  expect(capturedOrders).toHaveLength(0);
});

test('pedido recusado fica visível até Entendi e permanece no histórico após recarregar', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await page.addInitScript(() => {
    if (sessionStorage.getItem('koma_active_orders')) return;
    localStorage.setItem('koma_active_order', JSON.stringify({
      id: 'pedido-e2e',
      numero_pedido: 4321,
      restaurante_id: 2,
      tipo: 'Retirada',
      total: 48,
      timestamp: Date.now(),
      idempotency_key: 'pedido-e2e-key',
      tracking_token: 'qa-capability-token',
    }));
  });
  await mockPublicMenuBackend(page, capturedOrders, { orderStatus: 'recusado', orderClosed: true });

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await expect(page.getByText('Pedido não aceito', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Entendi', exact: true }).click();
  await expect(page.locator('#active-order-banner')).toHaveCount(0);
  await page.reload();
  await expect(page.locator('#btn-fast-add-101')).toBeVisible();
  await expect(page.locator('#active-order-banner')).toHaveCount(0);
  await page.locator('#mobile-nav-orders:visible, button[aria-label="Ver pedidos"]:visible').first().click();
  await expect(page.locator('#orders-drawer-panel').getByText('Pedido não aceito', { exact: true })).toBeVisible();
  await page.locator('#orders-drawer-panel').getByRole('button', { name: 'Ver detalhes', exact: true }).click();
  await expect(page.locator('#active-order-banner')).toContainText('Pedido não aceito');
  await page.getByRole('button', { name: 'Entendi', exact: true }).click();
  await expect(page.locator('#active-order-banner')).toHaveCount(0);
  await page.locator('#mobile-nav-orders:visible, button[aria-label="Ver pedidos"]:visible').first().click();
  await expect(page.getByRole('button', { name: /Ver motivo/ })).toBeVisible();
  await page.getByRole('button', { name: /Ver motivo/ }).click();
  await expect(page.locator('#inline-order-chat-panel')).toBeVisible();
  expect(capturedOrders).toHaveLength(0);
});

test('cliente consegue acompanhar múltiplos pedidos e alternar entre eles', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await page.addInitScript(() => {
    localStorage.setItem('koma_active_orders', JSON.stringify([
      {
        id: 'pedido-e2e-1',
        numero_pedido: 4321,
        restaurante_id: 2,
        tipo: 'Retirada',
        total: 48,
        timestamp: Date.now() - 5000,
        idempotency_key: 'key-1',
        status: 'pendente',
      },
      {
        id: 'pedido-e2e-2',
        numero_pedido: 4322,
        restaurante_id: 2,
        tipo: 'Delivery',
        total: 60,
        timestamp: Date.now(),
        idempotency_key: 'key-2',
        status: 'producao',
      },
    ]));
  });
  await mockPublicMenuBackend(page, capturedOrders);

  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);

  // Banner com seletor de múltiplos pedidos
  await expect(page.locator('#active-order-banner')).toBeVisible();
  await expect(page.getByRole('button', { name: /#4322/ })).toBeVisible();
  await expect(page.getByRole('button', { name: /#4321/ })).toBeVisible();

  // Alterna para o outro pedido
  await page.getByRole('button', { name: /#4321/ }).click();
  await expect(page.getByRole('heading', { name: 'Aguardando aceite' })).toBeVisible();

  // Abre a gaveta de Meus Pedidos pelo header
  await page.locator('#mobile-nav-orders:visible, button[aria-label="Ver pedidos"]:visible').first().click();
  await expect(page.locator('#orders-drawer-panel')).toBeVisible();
  await expect(page.locator('#orders-drawer-panel').getByRole('heading', { name: 'Pedidos', exact: true })).toBeVisible();
  await expect(page.getByText('Em andamento (2)')).toBeVisible();
});


test('observação do produto chega à revisão e ao envio', async ({ page }) => {
  const capturedOrders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, capturedOrders);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.getByRole('button', { name: /Pizza Margherita.*ver detalhes/ }).click();
  await page.locator('#notes-textarea').fill('Sem manjericão');
  await page.getByRole('button', { name: /Adicionar/ }).last().click();
  await openCart(page);
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Itens', exact: true }).click();
  await expect(page.locator('#cart-drawer-container').getByText('Obs.: Sem manjericão')).toBeVisible();
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Ana Teste');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
  await page.getByRole('button', { name: /Retirada/ }).click();
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
  await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  await expect(page.locator('#checkout-card').getByText('Obs.: Sem manjericão')).toBeVisible();
  await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();
  await expect.poll(() => capturedOrders.length).toBe(1);
  expect(capturedOrders[0].itens?.[0]).toMatchObject({ observacao: 'Sem manjericão' });
});


test('recuperação do cardápio envia o restaurante e mantém visitante disponível quando envio está desligado', async ({ page }) => {
  await mockPublicMenuBackend(page, []);
  let submitted: unknown;
  await page.route('**/auth/password-recovery/request', async route => {
    submitted = route.request().postDataJSON();
    await route.fulfill({ status: 503, contentType: 'application/json', body: JSON.stringify({ detail: 'Recuperação de senha indisponível no momento. Tente novamente mais tarde.' }) });
  });
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-login-trigger:visible, #koma-art-dock button:has-text("Conta"):visible').first().click();
  await page.getByRole('button', { name: 'Esqueci minha senha' }).click();
  await page.getByLabel('E-mail da conta', { exact: true }).fill('customer@example.test');
  await page.getByRole('button', { name: 'Enviar link de recuperação' }).click();
  await expect(page.getByRole('status')).toContainText('indisponível');
  expect(submitted).toEqual({ kind: 'customer', email: 'customer@example.test', restaurante_id: 2 });
  await expect(page.getByText('Você também pode continuar seu pedido como visitante.')).toBeVisible();
});

test('sugestões usam bebidas e sobremesas do catálogo real e adicionam sem erro', async ({ page }) => {
  const product = basePublicMenuPayload.produtos[0];
  await mockPublicMenuBackend(page, [], { menu: {
    categorias: [...basePublicMenuPayload.categorias, { id: 11, nome: 'Bebidas' }, { id: 12, nome: 'Sobremesas' }],
    produtos: [product, { ...product, id: 102, nome: 'Suco de laranja', categoria_id: 11 }, { ...product, id: 103, nome: 'Pudim', categoria_id: 12 }],
  } });
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Itens', exact: true }).click();
  const suggestions = page.getByRole('region', { name: 'Sugestões para acompanhar' });
  await expect(suggestions).toContainText('Suco de laranja');
  await expect(suggestions).toContainText('Pudim');
  await expect(suggestions).not.toContainText('Pizza Margherita');
  const before = await suggestions.locator('[id^=upsell-card-]').evaluateAll(es => es.map(e => e.id));
  await suggestions.getByRole('button', { name: 'Adicionar Suco de laranja', exact: true }).click();
  await expect(suggestions.locator('#upsell-card-102')).toHaveCount(0);
  expect(await suggestions.locator('[id^=upsell-card-]').evaluateAll(es => es.map(e => e.id))).toEqual(before.filter(id => id !== 'upsell-card-102'));
  await expect(page.getByText('Suco de laranja', { exact: true }).last()).toBeVisible();
});

test('default entrega e escolha manual sobrevivem ao fechamento da sacola e revisão', async ({ page }) => {
  const orders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, orders);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  await openReceiving(page);
  const delivery = page.getByRole('button', { name: /^Entrega\b/ });
  const pickup = page.getByRole('button', { name: /Retirada/ });
  await expect(delivery).toHaveAttribute('aria-pressed', 'true');
  await pickup.click();
  await page.getByRole('button', { name: 'Fechar sacola' }).click();
  await openCart(page);
  await page.locator('[data-step-id=delivery]').click();
  await expect(pickup).toHaveAttribute('aria-pressed', 'true');
  await delivery.click();
  await page.getByRole('button', { name: 'Fechar sacola' }).click();
  await openCart(page);
  await expect(delivery).toHaveAttribute('aria-pressed', 'true');
  await pickup.click();
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Ana Teste');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
  await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  await page.getByRole('button', { name: 'Fechar revisão do pedido' }).click();
  await openCart(page);
  await page.locator('[data-step-id=delivery]').click();
  await expect(pickup).toHaveAttribute('aria-pressed', 'true');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('Como devemos chamar você?').fill('Ana Teste');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
  await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
  await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
  await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();
  await expect.poll(() => orders.length).toBe(1);
  expect(orders[0].tipo_pedido).toBe('retirada');
  expect(orders[0].taxa_entrega).toBe(0);
});


test('configuração assíncrona não seleciona retirada antes de carregar', async ({ page }) => {
  await mockPublicMenuBackend(page, []);
  let release!: () => void;
  const ready = new Promise<void>(resolve => { release = resolve; });
  await page.route(`${API_ORIGIN}/api/cardapio-digital/public**`, async route => {
    await ready;
    await route.fallback();
  });
  await page.goto('/cardapio?restaurante_id=2', { waitUntil: 'domcontentloaded' });
  await expect(page.getByRole('status', { name: 'Carregando cardápio' })).toBeVisible();
  await expect(page.getByRole('button', { name: /Retirada/ })).toHaveCount(0);
  release();
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  await openReceiving(page);
  await expect(page.getByRole('button', { name: /^Entrega\b/ })).toHaveAttribute('aria-pressed', 'true');
});

test('avançar valida entrega e troco antes da revisão, preservando os dados', async ({ page }) => {
  const orders: CapturedOrder[] = [];
  await mockPublicMenuBackend(page, orders);
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  const cart = page.locator('#cart-drawer-container');
  const advance = cart.locator('#btn-confirm-order');
  await advance.click();
  await expect(cart.locator('#cart-identification-content')).toBeVisible();
  await cart.locator('#input-guest-name').fill('Cliente Teste');
  await cart.getByPlaceholder('(00) 00000-0000').fill('85999999999');
  await advance.click();
  await expect(cart.locator('#cart-receive-methods-content')).toBeVisible();
  await expect(cart.locator('#cart-payment-methods-content')).toBeHidden();
  await advance.click();
  await expect(cart.locator('#delivery-address-logradouro')).toBeFocused();
  await cart.locator('#delivery-address-logradouro').fill('Rua Teste');
  await cart.locator('#delivery-address-numero').fill('12');
  await cart.locator('#delivery-address-bairro').fill('Centro');
  await advance.click();
  await expect(cart.locator('#cart-payment-methods-content')).toBeVisible();
  await cart.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await cart.getByRole('button', { name: 'Sim', exact: true }).click();
  await cart.locator('#payment-change-for').fill('10');
  await advance.click();
  await expect(cart.locator('#cart-payment-methods-content')).toBeVisible();
  await expect(cart.locator('#payment-change-for')).toBeFocused();
  await cart.locator('#payment-change-for').fill('100');
  await advance.click();
  await expect(page.getByRole('heading', { name: 'Confira seu pedido' })).toBeVisible();
  await page.getByRole('button', { name: 'Fechar revisão do pedido' }).click();
  await openCart(page);
  await expect(cart.locator('#delivery-address-logradouro')).toHaveValue('Rua Teste');
  await expect(cart.locator('#input-guest-name')).toHaveValue('Cliente Teste');
  expect(orders).toHaveLength(0);
});

test('mínimo é validado ao avançar e retirada ignora endereço de entrega', async ({ page }) => {
  await mockPublicMenuBackend(page, [], { restaurant: { pedido_minimo: 100 } });
  await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
  await page.locator('#btn-fast-add-101').click();
  await openCart(page);
  const cart = page.locator('#cart-drawer-container');
  await expect(cart.locator('#btn-confirm-order')).toContainText('para entrega · Adicionar itens');
  await cart.locator('#btn-confirm-order').click();
  await expect(cart).toBeHidden();
  await openCart(page);
  await expect(cart).toContainText('Pizza Margherita');
  await cart.locator('#btn-cart-switch-pickup').click();
  await cart.locator('[data-step-id=contact]').click();
  await cart.locator('#input-guest-phone').fill('85999999999');
  await cart.locator('#input-guest-name').fill('Maria QA');
  await cart.locator('#btn-confirm-order').click();
  await expect(cart.locator('#cart-receive-methods-content')).toBeVisible();
  await cart.locator('#btn-confirm-order').click();
  await expect(cart.locator('#cart-payment-methods-content')).toBeVisible();
});

for (const optedIn of [false, true]) {
  test(`WhatsApp voluntário por pedido: escolha ${optedIn} sem cadastro ou OTP`, async ({ page }) => {
    const captured: CapturedOrder[] = [];
    const backend = await mockPublicMenuBackend(page, captured, { restaurant: { avisos_whatsapp_disponiveis: true } });
    await page.goto(`/cardapio?restaurante_id=2&vitrine=${variant}`);
    await page.locator('#btn-fast-add-101').click();
    await openCart(page);
    await page.locator('#cart-drawer-container').getByRole('button', { name: 'Contato', exact: true }).click();
    await page.getByPlaceholder('Como devemos chamar você?').fill('Cliente teste');
    await page.getByPlaceholder('(00) 00000-0000').fill('85999999999');
    await page.locator('#cart-drawer-container').getByRole('button', { name: 'Receber', exact: true }).click();
    await page.getByRole('button', { name: /Retirada/ }).click();
    await page.locator('#cart-drawer-container').getByRole('button', { name: 'Pagamento', exact: true }).click();
    await page.getByRole('button', { name: 'Dinheiro', exact: true }).click();
    await page.getByRole('button', { name: 'Revisar pedido', exact: true }).click();
    const checkbox = page.locator('#checkout-whatsapp-status-opt-in');
    await expect(checkbox).toBeVisible();
    await expect(checkbox).not.toBeChecked();
    if (optedIn) await checkbox.check();
    await page.getByRole('button', { name: 'Enviar pedido', exact: true }).click();
    await expect(page.getByText('Pedido recebido', { exact: true })).toBeVisible();
    expect(captured).toHaveLength(1);
    expect(captured[0].whatsapp_status_opt_in).toBe(optedIn);
    expect(backend.getOtpRequests()).toBe(0);
  });
}

});
}
