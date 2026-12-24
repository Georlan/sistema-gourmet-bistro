import { openCashierArea } from './fixtures/cashier';
import { expect, type Page, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function navigate(page: Page, label: string) {
  if (label === 'Equipe' || label === 'Cardápio online') return openCashierArea(page, label === 'Equipe' ? 'team' : 'online');
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await sidebar.getByRole('button', { name: new RegExp(`^${label}(?: \\d+)?$`) }).click();
}

function cashierSubnavButton(page: Page, name: string) {
  if (name === 'Novo pedido' && (page.viewportSize()?.width || 0) < 769) return page.getByRole('button', { name: '+ Pedido', exact: true });
  return page.locator('.cashier-subnav').getByRole('button', { name, exact: true });
}

async function open(page: Page) {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible();
}

async function showCart(page: Page) {
  const cart = page.getByRole('button', { name: /^Carrinho \(/ });
  if (await cart.isVisible()) await cart.click();
  await expect(page.locator('#pdv-submit-btn')).toBeVisible();
}

test('abertura não baixa módulos administrativos e atraso de módulo não bloqueia Pedidos', async ({ page }, testInfo) => {
  const bootScripts: string[] = [];
  const allScripts: string[] = [];
  let ordersBoardVisible = false;
  page.on('request', request => {
    if (request.resourceType() !== 'script') return;
    const pathname = new URL(request.url()).pathname;
    allScripts.push(pathname);
    if (!ordersBoardVisible) bootScripts.push(pathname);
  });

  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  await page.route('**/*CashierTeam*', async route => { await gate; await route.continue(); });

  await open(page);
  ordersBoardVisible = true;
  // Módulos administrativos não pertencem ao boot síncrono nem bloqueiam a fila de pedidos.
  expect(bootScripts.filter(path => /\/Cashier(Inventory|Catalog|Customers|Settings|OnlineMenu|Team|Reports)/.test(path))).toEqual([]);
  await testInfo.attach('initial-script-resources.json', {
    body: JSON.stringify(await page.evaluate(() => performance.getEntriesByType('resource')
      .filter(entry => /\.js(?:\?|$)/.test(entry.name)).map(entry => ({
        url: new URL(entry.name).pathname,
        bytes: (entry as PerformanceResourceTiming).encodedBodySize,
        duration: entry.duration,
      }))), null, 2), contentType: 'application/json',
  });

  try {
    await navigate(page, 'Equipe');
    await expect(page.getByRole('status').filter({ hasText: 'Carregando Equipe' })).toBeVisible();
    await navigate(page, 'Pedidos');
    await expect(page.locator('.orders-board')).toBeVisible();
    release();
    await navigate(page, 'Equipe');
    await expect(page.getByLabel('Buscar pessoa')).toBeVisible();
    expect(allScripts.some(path => path.includes('CashierTeam'))).toBe(true);
  } finally { release(); }
});

test('rascunho administrativo e carrinho sobrevivem à navegação entre módulos', async ({ page }) => {
  await open(page);
  await cashierSubnavButton(page, 'Novo pedido').click();
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente', exact: true }).click();
  await showCart(page);
  await page.locator('summary').filter({ hasText: 'Identificação do cliente' }).click();
  await page.locator('#pdv-customer-name-input').fill('Cliente do rascunho');
  await navigate(page, 'Cardápio');
  await page.getByRole('button', { name: 'Novo produto', exact: true }).click();
  const dialog = page.getByRole('dialog', { name: 'Novo produto', exact: true });
  await dialog.getByLabel('Nome do produto').fill('Produto ainda não salvo');
  // Existing operator shortcut can change the page while a form is open.
  await page.evaluate(() => window.dispatchEvent(new Event('koma-open-impressoras')));
  await expect(dialog).toBeHidden();
  await expect(cashierSubnavButton(page, 'Mesas')).toBeVisible();
  await navigate(page, 'Cardápio');
  await expect(dialog.getByLabel('Nome do produto')).toHaveValue('Produto ainda não salvo');
  await dialog.getByRole('button', { name: 'Fechar', exact: true }).click();
  await navigate(page, 'Pedidos');
  await cashierSubnavButton(page, 'Novo pedido').click();
  await showCart(page);
  await expect(page.locator('#pdv-customer-name-input')).toHaveValue('Cliente do rascunho');
  await expect(page.locator('#pdv-submit-btn').locator('..').getByText('R$ 42,00', { exact: true })).toBeVisible();
});

test('falha ao carregar relatórios fica isolada e preserva o carrinho', async ({ page }) => {
  let failReports = true;
  await page.route('**/*CashierReports*', route => (failReports ? route.abort('failed') : route.continue()));
  await open(page);
  await cashierSubnavButton(page, 'Novo pedido').click();
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente', exact: true }).click();
  await navigate(page, 'Relatórios');
  await expect(page.getByRole('alert').filter({ hasText: 'Uma atualização do Kôma interrompeu o carregamento de Relatórios' })).toBeVisible();
  await navigate(page, 'Pedidos');
  await expect(page.locator('.orders-board')).toBeVisible();
  await cashierSubnavButton(page, 'Novo pedido').click();
  await showCart(page);
  await expect(page.locator('#pdv-submit-btn').locator('..').getByText('R$ 42,00', { exact: true })).toBeVisible();
  await navigate(page, 'Relatórios');
  await page.getByRole('button', { name: 'Recarregar página' }).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Continuar nesta tela'}).click();
  await expect(page.getByRole('alert').filter({ hasText: 'Uma atualização do Kôma interrompeu o carregamento de Relatórios' })).toBeVisible();
  await navigate(page, 'Pedidos');
  await cashierSubnavButton(page, 'Novo pedido').click();
  await showCart(page);
  await expect(page.locator('#pdv-submit-btn').locator('..').getByText('R$ 42,00', { exact: true })).toBeVisible();
  await navigate(page, 'Relatórios');
  failReports = false;
  // Reload is an explicit user decision after acknowledging the unsaved draft.
  await page.getByRole('button', { name: 'Recarregar página' }).click();
  await page.getByRole('alertdialog').getByRole('button',{name:'Recarregar página'}).click();
  await expect(page.locator('.orders-board')).toBeVisible();
  await navigate(page, 'Relatórios');
  await expect(page.getByText('Recebido no dia do pagamento, menos estornos do período', { exact: true })).toBeVisible();
});

test('PDV preserva tentativa e carrinho após falha mesmo fora da tela', async ({ page }) => {
  const sales: { body: unknown; key: unknown }[] = [];
  await open(page);
  let releaseFailure!: () => void;
  const failureGate = new Promise<void>(release => { releaseFailure = release; });
  await page.route('**/cardapio/modificadores/venda-direta', async route => {
    const body = route.request().postDataJSON();
    sales.push({ body, key: body.idempotency_key });
    if (sales.length === 1) await failureGate;
    await route.fulfill({ status: sales.length === 1 ? 503 : 200, contentType: 'application/json',
      body: JSON.stringify(sales.length === 1 ? { detail: 'Falha controlada' } : { id: 'sale-confirmed' }) });
  });
  await cashierSubnavButton(page, 'Novo pedido').click();
  await page.getByRole('button', { name: 'Adicionar Risoto da casa rapidamente', exact: true }).click();
  await showCart(page);
  if ((page.viewportSize()?.width ?? 1366) < 1280) {
    await page.locator('.cashier-pdv-cart__modality-option').filter({ hasText: 'Consumo local' }).click();
  } else {
    await page.getByRole('button', { name: 'Consumo local', exact: true }).click();
  }
  await page.locator('#pdv-target-table').click();
      await page.locator('#pdv-table-picker').getByRole('button', { name: /^Mesa 10 / }).click();
  try {
    await page.locator('#pdv-submit-btn').click();
    await expect.poll(() => sales.length).toBe(1);
    await expect(page.locator('.orders-board')).toBeVisible();
    // Move out of the operating workspace while the sale is pending.
    await navigate(page, 'Cardápio');
    await expect(page.getByRole('button', { name: 'Novo produto', exact: true })).toBeVisible();
  } finally { releaseFailure(); }
  await expect(page.getByText('Erro ao registrar venda: Falha controlada')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Novo produto', exact: true })).toBeVisible();
  expect(sales).toHaveLength(1);
  await navigate(page, 'Pedidos');
  await cashierSubnavButton(page, 'Novo pedido').click();
  await showCart(page);
  await expect(page.locator('#pdv-target-table')).toHaveAttribute('data-table-id', '10');
  await expect(page.locator('#pdv-submit-btn').locator('..').getByText('R$ 42,00', { exact: true })).toBeVisible();
  await page.locator('#pdv-submit-btn').click();
  await expect(page.getByText('Pedido confirmado e enviado à cozinha.', { exact: true })).toBeVisible();
  expect(sales).toHaveLength(2);
  expect(sales[1]).toEqual(sales[0]);
});
