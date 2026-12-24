import { openCashierArea } from './fixtures/cashier';
import { expect, test, type Page, type WebSocketRoute } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function setup(page: Page, onSocket?: (socket: WebSocketRoute) => void) {
  // Behavior tests must not depend on the availability of the external font CDN.
  // Production styles are unchanged; visual density is covered by the salon suites.
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => {
    socket.onMessage(() => {});
    onSocket?.(socket);
  });
}

async function open(page: Page) {
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible();
}

async function navigate(page: Page, label: string) {
  if (label === 'Equipe' || label === 'Cardápio online') return openCashierArea(page, label === 'Equipe' ? 'team' : 'online');
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await sidebar.getByRole('button', { name: new RegExp('^' + label + '(?: \\d+)?$') }).click();
}

function cashierSubnavButton(page: Page, name: string) {
  return page.locator('.cashier-subnav').getByRole('button', { name, exact: true });
}

const profile = {
  id: 99001, nome: 'Restaurante de teste', endereco: 'Rua de teste',
  status_override: 'Forçado Aberto', formas_pagamento_aceitas: ['Pix'],
  socials: {}, horarios_funcionamento: [], logo_url: '', banner_url: '',
};
// Development StrictMode probes mount/cleanup/mount; production mounts once.
const mountReads = process.env.KOMA_E2E_PREVIEW === 'true' ? 1 : 2;
const catalog = (name: string) => ({
  categorias: [{ id: 'cat-pratos', nome: 'Pratos', destino_impressao: 'COZINHA' }],
  produtos: [
    { id: '101', nome: name, preco: 42, categoria_id: 'cat-pratos', ativo: true },
    { id: '201', nome: 'Produto inativo', preco: 12, categoria_id: 'cat-pratos', ativo: false },
  ],
});

test('catálogo compartilha snapshot e reconcilia ao voltar da aba ou reconectar WebSocket', async ({ page }) => {
  const sockets: WebSocketRoute[] = [];
  await setup(page, socket => sockets.push(socket));
  let reads = 0;
  let name = 'Produto antes da pausa';
  await page.route('**/produtos/catalogo', route => {
    reads += 1;
    return route.fulfill({ json: catalog(name) });
  });

  await open(page);
  await navigate(page, 'Cardápio');
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect.poll(() => sockets.length).toBeGreaterThan(0);
  // The first handshake has no extra reload; the authenticated catalog owner
  // already loaded its initial snapshot.
  await page.waitForTimeout(150);
  const beforeResume = reads;

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  name = 'Produto alterado durante a pausa';
  await page.waitForTimeout(150);
  expect(reads).toBe(beforeResume);

  await page.evaluate(() => {
    Object.defineProperty(document, 'hidden', { configurable: true, value: false });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  expect(reads).toBe(beforeResume + 1);

  // Simulates a message missed while the socket was offline: no new event is
  // sent, but the new connection must load the authoritative snapshot.
  name = 'Produto atualizado com conexão restaurada';
  sockets.at(-1)!.close();
  await expect.poll(() => sockets.length, { timeout: 12_000 }).toBeGreaterThan(1);
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  expect(reads).toBe(beforeResume + 2);
});

test('cardápio online usa um painel, preserva rascunho e repete publicação após erro', async ({ page }) => {
  await setup(page);
  const paths: string[] = [];
  const configMethods: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    paths.push(path);
    if (path === '/api/cardapio-digital/config') configMethods.push(request.method());
  });
  const writes: any[] = [];
  await page.route('**/api/cardapio-digital/config', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: profile });
    writes.push(route.request().postDataJSON());
    await route.fulfill(writes.length === 1
      ? { status: 503, json: { detail: 'Publicação indisponível no teste' } }
      : { json: { ...profile, ...writes.at(-1) } });
  });
  await open(page);
  await navigate(page, 'Cardápio online');
  const name = page.getByPlaceholder('Ex.: Pizzeria Bella Italia');
  await expect(name).toHaveValue(profile.nome);
  await name.fill('Nome atualizado');
  await navigate(page, 'Pedidos');
  await navigate(page, 'Cardápio online');
  await expect(name).toHaveValue('Nome atualizado');
  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect(page.getByText('Publicação indisponível no teste', { exact: true })).toBeVisible();
  await expect(name).toHaveValue('Nome atualizado');
  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect(page.getByText('Cardápio atualizado e publicado.', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Salvar e publicar', exact: true })).toBeDisabled();
  expect(writes).toHaveLength(2);
  expect(writes[1]).toEqual(writes[0]);
  expect(writes[0].nome).toBe('Nome atualizado');
  // Authenticated cache/in-flight owner deduplicates even StrictMode mount probes.
  // Retrying the write must not reload or clone the panel snapshot.
  expect(configMethods.filter(method => method === 'GET')).toHaveLength(1);
  expect(configMethods.filter(method => method !== 'GET')).toHaveLength(2);
  expect(configMethods).toHaveLength(3);
  expect(paths).not.toContain('/caixa/config-cardapio');
});

test('cardápio online não permite sobrescrever configuração quando a leitura falha', async ({ page }) => {
  await setup(page);
  let canRead = false;
  const writes: string[] = [];
  await page.route('**/api/cardapio-digital/config', async route => {
    const method = route.request().method();
    if (method !== 'GET') {
      writes.push(method);
      return route.fulfill({ status: 500, json: { detail: 'gravação não deveria ocorrer' } });
    }
    return route.fulfill(canRead
      ? { json: profile }
      : { status: 503, json: { detail: 'Failed to fetch' } });
  });

  await open(page);
  await navigate(page, 'Cardápio online');
  await expect(page.getByRole('heading', { name: 'Não conseguimos carregar o cardápio online' })).toBeVisible();
  await expect(page.getByText('Failed to fetch', { exact: true })).toHaveCount(0);
  await expect(page.getByPlaceholder('Ex.: Pizzeria Bella Italia')).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Salvar e publicar', exact: true })).toHaveCount(0);

  canRead = true;
  await page.getByRole('button', { name: 'Tentar novamente', exact: true }).click();
  await expect(page.getByRole('heading', { name: '1. Dados da loja', exact: true })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Loja e aparência', exact: true })).toHaveCount(0);
  await expect(page.getByLabel('Nome público do restaurante')).toHaveValue(profile.nome);
  await expect(page.getByRole('button', { name: 'Salvar e publicar', exact: true })).toBeDisabled();
  expect(writes).toEqual([]);
});

test('Loja e aparência distingue as ações de logotipo e banner pelo nome acessível', async ({ page }) => {
  await setup(page);
  await page.route('**/api/cardapio-digital/config', route => route.fulfill({
    json: { ...profile, logo_url: '/logo-koma.png', banner_url: '/brand/koma-hero-corner.svg' },
  }));
  await open(page);
  await navigate(page, 'Cardápio online');

  const brand = page.locator('#online-menu-brand-section');
  for (const asset of ['logotipo', 'banner']) {
    await expect(brand.getByRole('button', { name: `Trocar imagem do ${asset}`, exact: true })).toHaveText('Trocar imagem');
    await expect(brand.getByRole('button', { name: `Remover ${asset}`, exact: true })).toHaveText('Remover');
  }
});

test('upload único valida arquivo e mantém logo e banner independentes', async ({ page }) => {
  await setup(page);
  await page.route('**/api/cardapio-digital/config', route => route.fulfill({ json: profile }));
  const writes: { path: string; method: string; contentType: string; body: string }[] = [];
  const testPng = 'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFUlEQVR4nGOUrM38z4AEmBjQAGEBAIKCAga4/KRfAAAAAElFTkSuQmCC';
  await page.route('**/api/cardapio-digital/publish', async route => {
    const path = new URL(route.request().url()).pathname;
    writes.push({
      path,
      method: route.request().method(),
      contentType: route.request().headers()['content-type'] || '',
      body: route.request().postDataBuffer()?.toString('latin1') || '',
    });
    await route.fulfill({
      json: {
        ...profile,
        logo_url: `data:image/png;base64,${testPng}`,
        banner_url: `data:image/png;base64,${testPng}`,
      },
    });
  });
  await open(page);
  await navigate(page, 'Cardápio online');
  await expect(page.getByRole('heading', { name: '3. Identidade', exact: true })).toBeVisible();
  const inputs = page.locator('input[type=file]');
  await expect(inputs).toHaveCount(2);
  await inputs.nth(0).setInputFiles({ name: 'invalido.txt', mimeType: 'text/plain', buffer: Buffer.from('teste') });
  await expect(page.getByText('Use PNG, JPG ou WEBP.', { exact: true })).toBeVisible();
  await inputs.nth(0).setInputFiles({ name: 'grande.png', mimeType: 'image/png', buffer: Buffer.alloc(20 * 1024 * 1024 + 1) });
  await expect(page.getByText('A imagem deve ter no máximo 20 MB.', { exact: true })).toBeVisible();
  expect(writes).toHaveLength(0);
  for (const index of [0, 1]) {
    await inputs.nth(index).setInputFiles({ name: 'imagem.png', mimeType: 'image/png', buffer: Buffer.from(testPng, 'base64') });
    await expect(page.getByRole('status').filter({ hasText: 'Imagem no rascunho' })).toHaveCount(index + 1);
  }
  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect(page.getByText('Cardápio atualizado e publicado.', { exact: true })).toBeVisible();
  expect(writes).toHaveLength(1);
  expect(writes[0].path).toBe('/api/cardapio-digital/publish');
  expect(writes[0].method).toBe('POST');
  expect(writes[0].contentType).toContain('multipart/form-data; boundary=');
  expect(writes[0].body).toContain('name="logo"; filename=');
  expect(writes[0].body).toContain('name="banner"; filename=');
  await test.info().attach('shared-asset-uploader', { body: await page.screenshot(), contentType: 'image/png' });
});

test('catálogo administrativo e venda usam o mesmo snapshot sem GET ao trocar de aba', async ({ page }) => {
  await setup(page);
  let reads = 0;
  let name = 'Produto inicial';
  await page.route('**/produtos/catalogo', route => { reads++; return route.fulfill({ json: catalog(name) }); });
  await open(page);
  await navigate(page, 'Cardápio');
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect(page.getByText('Produto inativo', { exact: true })).toBeVisible();
  const before = reads;
  await navigate(page, 'Pedidos');
  await cashierSubnavButton(page, 'Novo pedido').click();
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  await expect(page.getByText('Produto inativo', { exact: true })).toBeHidden();
  expect(reads).toBe(before);
  name = 'Produto atualizado';
  await page.evaluate(() => window.dispatchEvent(new Event('koma-sync-all')));
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  expect(reads).toBe(before + 1);
  await navigate(page, 'Cardápio');
  await expect(page.getByText(name, { exact: true })).toBeVisible();
  expect(reads).toBe(before + 1);
});

test('catálogo aplica a atualização enfileirada depois da leitura em andamento', async ({ page }) => {
  await setup(page);
  await open(page);
  await navigate(page, 'Cardápio');
  const initialProduct = page.getByText('Risoto da casa', { exact: true });
  await expect(initialProduct).toBeVisible();

  let reads = 0;
  let releaseFirstRead!: () => void;
  const pending = new Promise<void>(resolve => { releaseFirstRead = resolve; });
  await page.route('**/produtos/catalogo', async route => {
    const index = ++reads;
    if (index === 1) await pending;
    await route.fulfill({ json: catalog(index === 1 ? 'Resposta antiga' : 'Resposta atual') });
  });

  try {
    await page.evaluate(() => window.dispatchEvent(new Event('koma-sync-all')));
    await expect.poll(() => reads).toBe(1);
    await page.evaluate(() => {
      window.dispatchEvent(new Event('koma-sync-all'));
      window.dispatchEvent(new Event('koma-sync-all'));
    });
    await expect(initialProduct).toBeVisible();
    expect(reads).toBe(1);
  } finally {
    releaseFirstRead();
  }

  await expect(page.getByText('Resposta atual', { exact: true })).toBeVisible();
  await expect(page.getByText('Resposta antiga', { exact: true })).toHaveCount(0);
  expect(reads).toBe(2);
});

test('401 antigo não encerra nova sessão, mas 401 da sessão atual retorna ao login', async ({ page }) => {
  await setup(page);
  await open(page);
  await navigate(page, 'Cardápio');
  await expect(page.getByText('Risoto da casa', { exact: true })).toBeVisible();
  let oldReads = 0;
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/produtos/catalogo', async route => {
    if (route.request().headers().authorization === 'Bearer session-new-fixture') {
      return route.fulfill({ json: catalog('Catálogo da nova sessão') });
    }
    oldReads++;
    await pending;
    await route.fulfill({ status: 401, json: { detail: 'Sessão antiga expirada' } });
  });
  await page.evaluate(() => window.dispatchEvent(new Event('koma-sync-all')));
  await expect.poll(() => oldReads).toBe(1);
  await page.evaluate(() => {
    sessionStorage.setItem('koma_caixa_token', 'session-new-fixture');
    sessionStorage.setItem('koma_active_operational_portal', 'caixa');
    sessionStorage.setItem('koma_caixa_id', 'operator-new-fixture');
    const previous = JSON.parse(sessionStorage.getItem('koma_operator_session_caixa') || '{}');
    sessionStorage.setItem('koma_operator_session_caixa', JSON.stringify({
      ...previous, token:'session-new-fixture', user:{...previous.user,id:'operator-new-fixture'},
    }));
    window.dispatchEvent(new Event('popstate'));
  });
  await expect(page.getByText('Catálogo da nova sessão', { exact: true })).toBeVisible();
  release();
  await page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve()))));
  await expect(page.getByText('Catálogo da nova sessão', { exact: true })).toBeVisible();
  expect(await page.evaluate(() => sessionStorage.getItem('koma_caixa_token'))).toBe('session-new-fixture');
  await page.route('**/produtos/catalogo', route => route.fulfill({ status: 401, json: { detail: 'Sessão atual expirada' } }));
  await page.evaluate(() => window.dispatchEvent(new Event('koma-sync-all')));
  await expect(page.getByRole('button', { name: /Entrar/ })).toBeVisible();
  await expect(page.getByText('Catálogo da nova sessão', { exact: true })).toHaveCount(0);
});

test('estoque lê somente recursos da aba e mantém histórico completo', async ({ page }) => {
  await setup(page);
  const reads: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (request.method() === 'GET' && path.startsWith('/estoque/')) reads.push(path);
  });
  await open(page);
  expect(reads).toEqual([]);
  await navigate(page, 'Estoque & compras');
  await expect(page.getByText('Arroz arbóreo', { exact: true }).first()).toBeVisible();
  expect(reads.sort()).toEqual(Array.from({ length: mountReads }, () => ['/estoque/fichas-tecnicas', '/estoque/insumos']).flat().sort());
  reads.length = 0;
  await cashierSubnavButton(page, 'Fornecedores').click();
  await expect(page.getByText('Distribuidora E2E', { exact: true }).first()).toBeVisible();
  expect(reads.sort()).toEqual(['/estoque/distribuidores', '/estoque/insumos']);
  reads.length = 0;
  await cashierSubnavButton(page, 'Compras').click();
  await expect(page.getByText('Distribuidora E2E · NF-900', { exact: true })).toBeVisible();
  expect(reads.sort()).toEqual(['/estoque/distribuidores', '/estoque/entradas', '/estoque/insumos', '/estoque/movimentacoes', '/estoque/notas']);
});

test('permissões compartilham definição sem habilitar integrações pendentes', async ({ page }) => {
  await setup(page);
  const writes: any[] = [];
  await page.route('**/caixa/configuracoes', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    writes.push(route.request().postDataJSON());
    await route.fulfill({ status: 503, json: { detail: 'Permissão não salva no teste' } });
  });
  await open(page);
  await navigate(page, 'Configurações');
  await cashierSubnavButton(page, 'Atendimento').click();
  await page.locator('summary').filter({ hasText: 'App do Garçom — permissões' }).click();
  const permissions = page.getByRole('region', { name: 'Permissões da equipe' });
  const stages = permissions.getByRole('navigation');
  const future = permissions.getByRole('region', { name: 'Ainda não disponível' });
  await expect(permissions.getByRole('checkbox')).toHaveCount(5);
  await expect(future.getByText('Abrir mesa sem lançar itens', { exact: true })).toBeVisible();
  await expect(future.getByRole('checkbox')).toHaveCount(0);

  const delivery = permissions.getByRole('checkbox', { name: 'Criar pedidos de delivery', exact: true });
  await expect(delivery).toBeChecked();
  await delivery.press('Space');
  await expect(page.getByText('Permissão não salva no teste', { exact: true })).toBeVisible();
  await expect(delivery).toBeChecked();
  expect(writes).toEqual([{ perm_garcom_delivery: false }]);

  await stages.getByRole('button', { name: /^Fechamento/ }).click();
  await expect(permissions.getByRole('checkbox')).toHaveCount(1);
  await expect(future.getByText('Aplicar desconto', { exact: true })).toBeVisible();
  await expect(future.getByRole('checkbox')).toHaveCount(0);
  await stages.getByRole('button', { name: /^Atendimento/ }).click();
  await expect(permissions.getByRole('checkbox')).toHaveCount(2);
  await expect(future.getByText('Receber chamado do cliente', { exact: true })).toBeVisible();
  await expect(future.getByRole('checkbox')).toHaveCount(0);
});
