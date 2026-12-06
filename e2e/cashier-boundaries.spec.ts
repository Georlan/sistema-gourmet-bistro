import { expect, type Page, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function navigate(page: Page, label: string) {
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await sidebar.getByRole('button', { name: new RegExp(`^${label}(?: \\d+)?$`) }).click();
}

async function open(page: Page) {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.goto('/?view=caixa');
  await expect(page.locator('.orders-board')).toBeVisible({ timeout: 15000 });
}

test('caixa não baixa código ou CSS de rotas independentes', async ({ page }) => {
  const paths: string[] = [];
  page.on('request', request => paths.push(new URL(request.url()).pathname));
  await open(page);
  expect(paths.filter(path => /\/(?:CardapioPage|LandingPage|SuperAdminGate|CaixaAtivarPage|MotoboyPwaPage)[-.]/.test(path))).toEqual([]);
});

test('falha de rota após interação exige recarga explícita e recupera sem atravessar autenticação', async ({ page }) => {
  await page.route(/\/CaixaAtivarPage(?:\.tsx|(?:-[^/]+)?\.js)(?:\?|$)/, async route => {
    // Fresh entries can recover one chunk automatically. An interacted entry
    // must instead preserve the operator's choice and require explicit reload.
    await page.mouse.click(5, 5);
    await route.abort('failed');
  }, { times: 1 });
  await page.goto('/ativar');
  await expect(page.getByRole('alert')).toContainText('Uma atualização do Kôma interrompeu o carregamento de ativação.');
  page.once('dialog', dialog => dialog.dismiss());
  await page.getByRole('button', { name: 'Recarregar página' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', { name: 'Recarregar página' }).click();
  await expect(page.getByRole('heading', { name: 'Ative sua Conta' })).toBeVisible();
  await page.goto('/super-admin');
  await expect(page.getByTestId('superadmin-login')).toBeVisible();
  await expect(page.locator('#superadmin-root')).toHaveCount(0);
});

test('mesa preserva formulário após falha e usa os mesmos dados na repetição', async ({ page }) => {
  await open(page);
  const bodies: unknown[] = [];
  await page.route('**/mesas/', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ status: bodies.length === 1 ? 503 : 200, json: bodies.length === 1 ? { detail: 'Falha controlada de mesa' } : { id: 31 } });
  });
  await navigate(page, 'Configurações');
  await page.getByLabel('Telas desta área').getByRole('button', { name: 'Mesas', exact: true }).click();
  await page.getByRole('button', { name: 'Adicionar mesa', exact: true }).click();
  const form = page.locator('form').filter({ has: page.getByPlaceholder('Ex: 31') });
  await form.getByPlaceholder('Ex: 31').fill('31');
  await form.getByPlaceholder('Ex: 4').fill('6');
  await form.getByPlaceholder('Ex.: Varanda, Deck ou Mesa VIP').fill('Varanda de teste');
  await form.getByRole('button', { name: 'Adicionar mesa', exact: true }).click();
  await expect(form).toContainText('Falha controlada de mesa');
  await expect(form.getByPlaceholder('Ex: 31')).toHaveValue('31');
  await form.getByRole('button', { name: 'Cancelar', exact: true }).click();
  await navigate(page, 'Vendas');
  await navigate(page, 'Configurações');
  await page.getByRole('button', { name: 'Adicionar mesa', exact: true }).click();
  await expect(form.getByPlaceholder('Ex.: Varanda, Deck ou Mesa VIP')).toHaveValue('Varanda de teste');
  await form.getByRole('button', { name: 'Adicionar mesa', exact: true }).click();
  await expect(form).toBeHidden();
  expect(bodies).toEqual([{ id: 31, capacidade: 6, nome: 'Varanda de teste' }, { id: 31, capacidade: 6, nome: 'Varanda de teste' }]);
});

test('edição e exclusão de mesa usam o ID escolhido e aguardam confirmação', async ({ page }) => {
  await open(page);
  const writes: { method: string; body: unknown }[] = [];
  await page.route('**/mesas/10', async route => {
    writes.push({ method: route.request().method(), body: route.request().postDataJSON() });
    await route.fulfill({ status: 200, json: { id: 10 } });
  });
  await navigate(page, 'Configurações');
  await page.getByLabel('Telas desta área').getByRole('button', { name: 'Mesas', exact: true }).click();
  await page.getByRole('button', { name: 'Editar Mesa 10' }).click();
  const form = page.locator('form').filter({ has: page.getByPlaceholder('Mesa 10') });
  await form.getByPlaceholder('Mesa 10').fill('Terraço');
  await form.getByPlaceholder('Ex: 4').fill('8');
  await form.getByRole('button', { name: 'Salvar alterações', exact: true }).click();
  await expect(form).toBeHidden();
  expect(writes).toEqual([{ method: 'PUT', body: { capacidade: 8, nome: 'Terraço' } }]);
  await page.getByRole('button', { name: 'Editar Mesa 10' }).click();
  await form.getByRole('button', { name: 'Remover mesa do salão', exact: true }).click();
  expect(writes).toHaveLength(1);
  // Confirmation replaces the editable fields, so the old form locator no longer matches.
  await expect(page.getByText('Remover Mesa 10?', { exact: true })).toBeVisible();
  await test.info().attach('table-removal-confirmation', { body: await page.screenshot(), contentType: 'image/png' });
  await page.getByRole('button', { name: 'Remover', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Editar Mesa 10', exact: true })).toBeHidden();
  expect(writes[1]?.method).toBe('DELETE');
});

test('ingrediente conserva rascunho após erro e não muda o contrato monetário', async ({ page }) => {
  await open(page);
  const bodies: unknown[] = [];
  await page.route('**/estoque/insumos', async route => {
    if (route.request().method() !== 'POST') return route.fallback();
    bodies.push(route.request().postDataJSON());
    await route.fulfill({ status: bodies.length === 1 ? 503 : 200, json: { detail: 'Falha controlada de ingrediente' } });
  });
  let nativeDialogs = 0;
  page.on('dialog', async dialog => { nativeDialogs += 1; await dialog.dismiss(); });
  await navigate(page, 'Estoque & compras');
  await page.getByRole('button', { name: 'Novo ingrediente', exact: true }).click();
  const form = page.locator('form').filter({ has: page.getByPlaceholder('ex: Contra Filé') });
  const close = page.getByRole('button', { name: 'Fechar cadastro de ingrediente', exact: true });
  await close.click({ trial: true });
  const bounds = await close.boundingBox();
  expect(bounds?.width).toBeGreaterThanOrEqual(44);
  expect(bounds?.height).toBeGreaterThanOrEqual(44);
  await form.getByPlaceholder('ex: Contra Filé').fill('   ');
  await form.getByRole('button', { name: 'Criar Ingrediente', exact: true }).click();
  await expect(page.getByText('Informe o nome e a unidade do ingrediente.', { exact: true })).toBeVisible();
  expect(bodies).toEqual([]);
  await form.getByPlaceholder('ex: Contra Filé').fill('Ingrediente de teste');
  await form.getByPlaceholder('ex: kg, un, l').fill('kg');
  await form.getByRole('button', { name: 'Criar Ingrediente', exact: true }).click();
  await expect.poll(() => bodies.length).toBe(1);
  await expect(page.getByText('Falha controlada de ingrediente', { exact: true })).toBeVisible();
  await expect(form.getByPlaceholder('ex: Contra Filé')).toHaveValue('Ingrediente de teste');
  await page.evaluate(() => window.dispatchEvent(new Event('koma-open-impressoras')));
  await expect(form).toBeHidden();
  await navigate(page, 'Estoque & compras');
  await expect(form.getByPlaceholder('ex: Contra Filé')).toHaveValue('Ingrediente de teste');
  await form.getByRole('button', { name: 'Criar Ingrediente', exact: true }).click();
  await expect(form).toBeHidden();
  await expect(page.getByText('Ingrediente cadastrado com sucesso!', { exact: true })).toBeVisible();
  expect(nativeDialogs).toBe(0);
  expect(bodies).toEqual([
    { nome: 'Ingrediente de teste', estoque_minimo: 10, estoque_maximo: 50, unidade_medida: 'kg', preco_medio_custo: 0 },
    { nome: 'Ingrediente de teste', estoque_minimo: 10, estoque_maximo: 50, unidade_medida: 'kg', preco_medio_custo: 0 },
  ]);
});

test('taxa compartilhada preserva o percentual entre telas e não altera permissões', async ({ page }) => {
  await open(page);
  const updates: unknown[] = [];
  await page.route('**/caixa/configuracoes', async route => {
    if (route.request().method() !== 'PUT') return route.fallback();
    updates.push(route.request().postDataJSON());
    await route.fulfill({ status: 200, json: {} });
  });
  await navigate(page, 'Configurações');
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Atendimento', exact: true }).click();
  await page.getByRole('spinbutton').fill('12');
  await expect.poll(() => updates.length).toBe(1);
  expect(updates).toEqual([{ taxa_servico_padrao: 12 }]);
  await navigate(page, 'Vendas');
  await navigate(page, 'Configurações');
  await page.locator('.cashier-subnav').getByRole('button', { name: 'Atendimento', exact: true }).click();
  await expect(page.getByRole('spinbutton')).toHaveValue('12');
  await test.info().attach('shared-service-tax', { body: await page.screenshot(), contentType: 'image/png' });
  expect(updates).toHaveLength(1);
});


test('atalho do turno abre a conferência sem fechar o caixa', async ({ page }) => {
  await open(page);
  const mutations: string[] = [];
  page.on('request', request => {
    if (request.method() !== 'GET' && /\/caixa\/turno/.test(request.url())) mutations.push(request.url());
  });
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await sidebar.getByRole('button', { name: 'Fechar caixa', exact: true }).click();
  await expect(page.getByText('Conferir e fechar o caixa', { exact: true })).toBeVisible();
  await expect(page.getByText('Conferência rápida', { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Menu principal' })).toHaveCount(0);
  expect(mutations).toEqual([]);
});


test('fechamento confirmado atualiza o turno mesmo se a leitura do resumo falhar', async ({ page }) => {
  await open(page);
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await sidebar.getByRole('button', { name: 'Fechar caixa', exact: true }).click();
  await expect(page.getByText('R$ 100,00', { exact: true }).first()).toBeVisible();
  await page.locator('#closing-cash').fill('10000');
  await expect(page.locator('#closing-cash')).toHaveValue('100,00');
  await page.getByRole('button', { name: 'Revisar fechamento' }).click();
  await page.getByRole('heading', { name: 'Confirmar fechamento?' }).waitFor();
  await page.route('**/caixa/fechamento', route => route.fulfill({ json: {
    turno_id: 1, status: 'fechado', fechado_em: new Date().toISOString(), fechado_por_nome: 'Caixa E2E',
    declarado_dinheiro: 100, esperado_dinheiro: 100, diferenca_dinheiro: 0,
    declarado_cartao: 0, esperado_cartao: 0, diferenca_cartao: 0,
    declarado_pix: 0, esperado_pix: 0, diferenca_pix: 0,
    total_declarado: 100, total_esperado: 100, diferenca_total: 0,
  }}));
  await page.route('**/caixa/turno-atual/resumo', route => route.fulfill({ status: 503, json: { detail: 'Resumo indisponível' } }));
  await page.getByRole('button', { name: 'Fechar caixa', exact: true }).last().click();
  if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await expect(sidebar).toContainText('Caixa Fechado');
  await expect(sidebar.getByRole('button', { name: 'Abrir caixa', exact: true })).toBeVisible();
  await expect(sidebar.getByRole('button', { name: 'Fechar caixa', exact: true })).toHaveCount(0);
});
