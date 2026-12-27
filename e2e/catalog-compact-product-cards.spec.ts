import { writeFileSync } from 'node:fs';
import { expect, test, type Page, type Route } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const description = 'Pão brioche tostado, hambúrguer de 160 g, queijo prato e molho da casa.';
const products = [
  { id: 'burger-a', nome: 'Hambúrguer da Casa', preco: 26.9, categoria_id: 'cat-lanches', cardapio_id: 'noite', ativo: true, descricao: description, imagem: '/qa-catalog-card.svg' },
  { id: 'burger-b', nome: 'Hambúrguer Especial de Alho Assado', preco: 39.9, categoria_id: 'cat-lanches', cardapio_id: 'noite', ativo: false, descricao: 'Creme de alho assado na casa.', preco_promocional: 34.9 },
  { id: 'burger-c', nome: 'Hambúrguer Simples', preco: 0, categoria_id: 'cat-lanches', cardapio_id: 'noite', ativo: false, descricao: '' },
  { id: 'burger-d', nome: 'Hambúrguer de Frango', preco: 19.9, categoria_id: 'cat-lanches', cardapio_id: 'noite', ativo: true, descricao: 'Filé de frango.' },
  { id: 'burger-e', nome: 'Hambúrguer Vegetal', preco: 29.9, categoria_id: 'cat-lanches', cardapio_id: 'noite', ativo: true, descricao: 'Grão-de-bico.', destaque: true, selo: 'novidade', somente_promocao: true, preco_promocional: 25 },
];

async function prepare(page: Page, selectedTheme = 'dark', viewMode = 'cards') {
  await mockCashierBackend(page);
  await seedCashierSession(page, { scopedTheme: true });
  await page.addInitScript(({ theme, mode }) => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
    localStorage.setItem('@koma:theme:v2:caixa:99001', theme);
    localStorage.setItem('koma_catalog_view_mode', mode);
  }, { theme: selectedTheme, mode: viewMode });
  await page.route('**/caixa/configuracoes', route => route.fulfill({ json: { ...cashierConfig, restaurante_id: 99001, operation_profile: 'generic' } }));
  const fixture = products.map((p) => ({ ...p }));
  const mutations: Array<{ method: string; url: string; patch: Record<string, unknown> | null }> = [];
  let response: ((route: Route) => Promise<void>) | undefined;
  let catalogReads = 0;
  await page.route('**/qa-catalog-card.svg', (route) => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 56 56"><rect width="56" height="56" rx="8" fill="#503326"/><path fill="#e5a052" d="M7 24c0-16 42-16 42 0zM7 37h42c0 8-42 8-42 0z"/><path fill="#f5c055" d="M7 27h42v3l-9 4-9-4H7z"/><path fill="#99ab55" d="M7 33h42v2H7z"/></svg>',
  }));
  await page.route('**/produtos/catalogo', (route) => {
    catalogReads += 1;
    return route.fulfill({ json: {
      categorias: [{ id: 'cat-lanches', nome: 'Lanches', destino_impressao: 'COZINHA' }],
      cardapio_ativo_id: 'noite', cardapios_ativos_ids: ['noite'], cardapio_ativo_nome: 'Noite',
      cardapios: [{ id: 'noite', nome: 'Noite', identificador: 'noite', ordem_exibicao: 1 }],
      produtos: fixture,
    } });
  });
  await page.route(/\/produtos\/burger-[abcde]$/, async (route) => {
    const req = route.request();
    const patch = req.method() === 'PUT' ? req.postDataJSON() as Record<string, unknown> : null;
    mutations.push({ method: req.method(), url: req.url(), patch });
    const handler = response;
    if (handler) {
      response = undefined;
      return handler(route);
    }
    const product = fixture.find((p) => req.url().endsWith('/' + p.id));
    Object.assign(product!, patch);
    await route.fulfill({ json: product });
  });
  await page.goto('/?view=caixa');
  const list = page.getByRole('region', { name: 'Lista de produtos' });
  await expect(list.locator('article')).toHaveCount(5);
  const card = (name: string) => list.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
  return { list, card, mutations, catalogReads: () => catalogReads, nextResponse: (fn: (route: Route) => Promise<void>) => { response = fn; } };
}

test('grade limita a três chips e preserva o resumo das exceções restantes', async ({ page }) => {
  const { card } = await prepare(page);
  const tags = card('Hambúrguer Vegetal').locator('.koma-catalog-exception-tag');
  await expect(tags).toHaveCount(3);
  await expect(tags.last()).toHaveText('+2');
  await expect(tags.last()).toHaveAttribute('title', /Destaque.*Novidade/);
});

test('a área do cartão abre uma vez; o foco volta ao botão nativo', async ({ page }, info) => {
  const { card } = await prepare(page);
  const product = card('Hambúrguer da Casa');
  const category = product.getByText('Lanches', { exact: true });
  await category.scrollIntoViewIfNeeded();
  const point = (await category.boundingBox())!;
  const x = point.x + point.width / 2;
  const y = point.y + point.height / 2;
  if (info.project.use.hasTouch) await page.touchscreen.tap(x, y);
  else await page.mouse.click(x, y);
  const editor = page.getByRole('dialog', { name: 'Editar produto' });
  const editButton = product.getByRole('button', { name: 'Editar Hambúrguer da Casa' });
  await expect(editor).toHaveCount(1);
  await expect(editor.locator('#product-name')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(editor).toHaveCount(0);
  await expect(editButton).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(editor).toHaveCount(1);
});

test('descrição fica recolhida, abre por hover ou toque e por teclado; não abre editor', async ({ page }, info) => {
  const { card, mutations, catalogReads } = await prepare(page);
  const initialReads = catalogReads();
  const product = card('Hambúrguer da Casa');
  const trigger = product.getByRole('button', { name: 'Descrição de Hambúrguer da Casa' });
  await expect(trigger).toBeVisible();
  await expect(product.getByText(description, { exact: true })).toBeHidden();
  if (info.project.use.hasTouch) await trigger.tap();
  else await trigger.hover();
  await expect(product.getByText(description, { exact: true })).toBeVisible();
  await expect(page.getByRole('dialog', { name: 'Editar produto' })).toHaveCount(0);
  await trigger.focus();
  await page.keyboard.press('Escape');
  await expect(product.getByText(description, { exact: true })).toBeHidden();
  await trigger.press('Enter');
  await expect(product.getByText(description, { exact: true })).toBeVisible();
  await trigger.press('Escape');
  await expect(product.getByText(description, { exact: true })).toBeHidden();
  await expect(card('Hambúrguer Simples').getByRole('button', { name: /Descrição/ })).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Editar produto' })).toHaveCount(0);
  await page.getByRole('searchbox', { name: 'Buscar produtos' }).fill('queijo prato');
  await expect(product).toBeVisible();
  expect(catalogReads()).toBe(initialReads);
  expect(mutations).toEqual([]);
});

test('destacar diretamente registra uma ação confirmada sem abrir editor', async ({ page }) => {
  const { card, mutations, nextResponse } = await prepare(page);
  const product = card('Hambúrguer da Casa');
  const highlight = product.getByRole('button', { name: 'Destacar Hambúrguer da Casa' });
  nextResponse(route => route.fulfill({ status: 422, json: { detail: 'Indisponível' } }));
  await highlight.click();
  await expect(page.getByText('Não foi possível atualizar o destaque.', { exact: true })).toBeVisible();
  await expect(highlight).toHaveAttribute('aria-pressed', 'false');
  await highlight.click();
  const removeHighlight = product.getByRole('button', { name: 'Remover destaque de Hambúrguer da Casa' });
  await expect(removeHighlight).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByRole('dialog', { name: 'Editar produto' })).toHaveCount(0);
  expect(mutations.map(mutation => mutation.patch)).toEqual([{ destaque: true }, { destaque: true }]);
});

test('preço, pausa e menu são controles independentes e conservam seus retornos', async ({ page }) => {
  const { card, mutations, nextResponse } = await prepare(page);
  const product = card('Hambúrguer da Casa');
  const editor = page.getByRole('dialog', { name: 'Editar produto' });
  const price = product.getByRole('button', { name: /Editar preço de Hambúrguer da Casa/ });
  await price.click();
  const input = product.getByRole('textbox', { name: 'Novo preço de Hambúrguer da Casa' });
  await expect(input).toBeFocused();
  await input.fill('29,90');
  nextResponse((route) => route.fulfill({ status: 422, json: { detail: 'Não foi possível atualizar o preço.' } }));
  await input.press('Enter');
  await expect(page.getByText('Não foi possível atualizar o preço.', { exact: true })).toBeVisible();
  await expect(input).toHaveValue('29,90');
  expect(mutations).toHaveLength(1);
  await input.press('Enter');
  await expect(price).toContainText('29,90');
  await expect(price).toBeFocused();

  const toggle = product.getByRole('switch', { name: /Hambúrguer da Casa/ });
  nextResponse((route) => route.abort('failed'));
  await toggle.click();
  await expect(page.getByText('Erro de conexão ao atualizar a disponibilidade.', { exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  expect(mutations.map((call) => call.patch)).toEqual([{ preco: 29.9 }, { preco: 29.9 }, { ativo: false }, { ativo: false }, { ativo: true }]);

  const menu = product.getByRole('button', { name: 'Ações de Hambúrguer da Casa' });
  await expect(product.getByRole('button', { name: 'Destacar Hambúrguer da Casa' })).toBeVisible();
  await expect(product.getByRole('button', { name: 'Duplicar Hambúrguer da Casa' })).toBeVisible();
  await menu.click();
  const shortcuts = product.getByRole('group', { name: 'Atalhos de Hambúrguer da Casa' });
  await expect(shortcuts.getByRole('button', { name: 'Destacar Hambúrguer da Casa' })).toHaveCount(0);
  await expect(shortcuts.getByRole('button', { name: 'Duplicar Hambúrguer da Casa' })).toHaveCount(0);
  await shortcuts.getByRole('button', { name: 'Excluir Hambúrguer da Casa' }).focus();
  await page.keyboard.press('Escape');
  await expect(shortcuts).toBeHidden();
  await expect(menu).toBeFocused();
  await menu.click();
  await shortcuts.getByRole('button', { name: 'Excluir Hambúrguer da Casa' }).click();
  const confirm = page.getByRole('alertdialog').filter({ hasText: 'O histórico das vendas será preservado.' });
  await expect(confirm).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(confirm).toHaveCount(0);
  await expect(editor).toHaveCount(0);
  expect(mutations).toHaveLength(5);
});

test('preço, estado e mais ações ficam no mesmo alinhamento e não se sobrepõem', async ({ page }) => {
  const { card } = await prepare(page);
  for (const name of ['Hambúrguer da Casa', 'Hambúrguer Especial de Alho Assado', 'Hambúrguer Simples']) {
    const product = card(name);
    const controls = [
      product.getByRole('button', { name: /Editar preço|Definir preço/ }),
      product.getByRole('switch'),
      product.getByRole('button', { name: `Editar ${name}`, exact: true }),
      product.getByRole('button', { name: /Ações de / }),
      product.getByRole('button', { name: `Duplicar ${name}`, exact: true }),
      product.getByRole('button', { name: `Destacar ${name}`, exact: true }),
    ];
    const boxes = await Promise.all(controls.map(control => control.boundingBox()));
    for (const box of boxes) expect(box, 'controle presente').not.toBeNull();
    // The enlarged editing control may create a second row for long prices.
    // All four targets stay inside the card and are pairwise collision-free.
    const bounds = (await product.boundingBox())!;
    for (let i = 0; i < boxes.length; i++) {
      const x = boxes[i]!;
      expect(x.x).toBeGreaterThanOrEqual(bounds.x - 1);
      expect(x.x + x.width).toBeLessThanOrEqual(bounds.x + bounds.width + 1);
      for (let j = i + 1; j < boxes.length; j++) {
        const y = boxes[j]!;
        expect(Math.min(x.x + x.width, y.x + y.width) - Math.max(x.x, y.x) <= 1 ||
          Math.min(x.y + x.height, y.y + y.height) - Math.max(x.y, y.y) <= 1).toBe(true);
      }
    }
  }
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
});

test('uma pausa pendente não muda o estado nem envia outro PUT', async ({ page }) => {
  const { card, mutations, nextResponse } = await prepare(page);
  const product = card('Hambúrguer da Casa');
  const toggle = product.getByRole('switch', { name: /Hambúrguer da Casa/ });
  let complete!: () => void;
  const finish = new Promise<void>((resolve) => { complete = resolve; });
  nextResponse(async (route) => {
    await finish;
    await route.fulfill({ status: 409, json: { detail: 'Não foi possível atualizar a disponibilidade.' } });
  });
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-busy', 'true');
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(toggle).toContainText('Salvando');
  await toggle.evaluate(el => el.scrollIntoView({ block: 'center' }));
  const bounds = (await toggle.boundingBox())!;
  expect(await toggle.evaluate(el => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)); })).toBe(true);
  await page.mouse.click(bounds.x + bounds.width / 2, bounds.y + bounds.height / 2);
  await expect.poll(() => mutations.length).toBe(1);
  complete();
  await expect(page.getByText('Não foi possível atualizar a disponibilidade.', { exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(toggle).not.toHaveAttribute('aria-busy', 'true');
  expect(mutations).toHaveLength(1);
});

test('modo lista conserva Editar, preço, pausa e descrição pesquisável no cadastro', async ({ page }) => {
  const { card } = await prepare(page, 'dark', 'list');
  const product = card('Hambúrguer da Casa');
  await expect(product.getByRole('button', { name: /Editar preço/ })).toBeVisible();
  await expect(product.getByRole('switch', { name: 'Disponibilidade de Hambúrguer da Casa', exact: true })).toBeVisible();
  await expect(product.getByRole('heading', { name: 'Hambúrguer da Casa', exact: true })).toHaveCount(1);
  await expect(product.getByRole('button', { name: 'Editar Hambúrguer da Casa', exact: true })).toHaveCount(1);
  await expect(product.getByText(description)).toBeHidden();
  await page.getByRole('searchbox', { name: 'Buscar produtos' }).fill('queijo prato');
  await expect(product).toBeVisible();
  await product.getByRole('button', { name: 'Editar Hambúrguer da Casa', exact: true }).click();
  const editor=page.getByRole('dialog', { name: 'Editar produto' });
  await expect(editor).toHaveCount(1);
  await expect(editor.locator('#product-description')).toHaveValue(description);
});

test('captura comparativa da mesma loja sintética', async ({ page }) => {
  const path = process.env.KOMA_CATALOG_CARD_CAPTURE;
  test.skip(!path, 'Somente quando solicitado para gerar evidência visual');
  for (const theme of ['dark', 'light']) {
    await prepare(page, theme);
    await page.mouse.move(1, 1);
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    await page.evaluate(() => document.fonts.ready);
    const width = page.viewportSize()!.width;
    const list = page.getByRole('region', { name: 'Lista de produtos' });
    await list.locator('article').first().evaluate((first) => {
      first.scrollIntoView({ block: 'start' });
      let container = first.parentElement;
      while (container && !['auto', 'scroll'].includes(getComputedStyle(container).overflowY)) container = container.parentElement;
      (container || document.scrollingElement)?.scrollBy(0, -125);
    });
    const metrics = await list.locator('article').evaluateAll((cards) => cards.map((card) => {
      const bounds = card.getBoundingClientRect();
      return { title: card.querySelector('h3')?.textContent, height: bounds.height, width: bounds.width };
    }));
    writeFileSync(path + '-' + width + '-' + theme + '.json', JSON.stringify(metrics, null, 2));
    for (const [name, file] of [
      ['Hambúrguer da Casa', 'ativo'],
      ['Hambúrguer Especial de Alho Assado', 'pausado-promocao'],
      ['Hambúrguer Simples', 'sem-preco'],
    ]) {
      const card = list.locator('article').filter({ has: page.getByRole('heading', { name, exact: true }) });
      await card.evaluate((el) => el.scrollIntoView({ block: 'center' }));
      if (process.env.KOMA_CATALOG_CARD_CANDIDATE) {
        await expect(card.getByRole('button', { name: /^Descrição de /, expanded: true })).toHaveCount(0);
      }
      await card.screenshot({ path: path + '-' + width + '-' + theme + '-' + file + '.png', animations: 'disabled' });
    }
    if (process.env.KOMA_CATALOG_CARD_CANDIDATE) {
      await list.locator('article').first().evaluate((el) => el.scrollIntoView({ block: 'center' }));
      const trigger = list.getByRole('button', { name: 'Descrição de Hambúrguer da Casa' });
      if (width < 600) await trigger.tap();
      else await trigger.hover();
      await expect(list.getByText(description, { exact: true })).toBeVisible();
      await page.screenshot({ path: path + '-' + width + '-' + theme + '-descricao.png', animations: 'disabled' });
    }
    await page.unrouteAll();
  }
});

test('desfazer restaura disponibilidade confirmada e permite nova tentativa se a API rejeitar', async ({ page }) => {
  const { card, mutations, nextResponse } = await prepare(page);
  const toggle = card('Hambúrguer da Casa').getByRole('switch');
  await toggle.click();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  const undo = page.getByTestId('catalog-inline-undo');
  await expect(undo).toContainText('Hambúrguer da Casa pausado');
  nextResponse(route => route.fulfill({ status: 409, json: { detail: 'Não foi possível desfazer.' } }));
  await undo.getByRole('button', { name: 'Desfazer' }).click();
  await expect(page.getByText('Não foi possível atualizar a disponibilidade.', { exact: true })).toBeVisible();
  await expect(toggle).toHaveAttribute('aria-checked', 'false');
  await expect(undo.getByRole('button', { name: 'Desfazer' })).toBeEnabled();
  await undo.getByRole('button', { name: 'Desfazer' }).click();
  await expect(toggle).toHaveAttribute('aria-checked', 'true');
  await expect(undo).toHaveCount(0);
  expect(mutations.map(m => m.patch)).toEqual([{ ativo: false }, { ativo: true }, { ativo: true }]);
});
