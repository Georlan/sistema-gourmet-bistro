import { expect, test, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

test.setTimeout(55_000);

const category = { id: 'bebidas', nome: 'Bebidas', destino_impressao: 'BAR' };
const quentinhas = { id: 'quentinhas', nome: 'Quentinhas', destino_impressao: 'COZINHA' };
const menus = ['Manhã', 'Meio-Dia', 'Noite'].map((nome, i) => ({
  id: `turno-${i}`, nome, identificador: `turno-${i}`, ordem_exibicao: i,
}));
const soda = { id: 'bebida-qa', nome: 'Refrigerante artesanal em lata', categoria_id: category.id,
  cardapio_id: 'turno-1', cardapios_extras_ids: [], preco: 6, ativo: false, descricao: 'Bebida gelada, lata de 350 ml.' };
const portions = ['P', 'M', 'G'].map((letra, i) => ({
  id: `marmita-${letra}`, nome: `Quentinha ${letra}`, categoria_id: quentinhas.id, preco: 12 + i * 6,
  ativo: true, marmitaria_tamanho: letra.toLowerCase(), cardapio_id: 'turno-1',
  tamanho: letra, regras: [], configurado: true,
}));

async function openSetup(page: Page, profile: 'marmitaria' | 'generic', theme: 'dark' | 'light') {
  await mockCashierBackend(page);
  await seedCashierSession(page, { preserveNavigationOnReload: true });
  await page.addInitScript(theme => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
    localStorage.setItem('koma_theme', theme);
    localStorage.setItem('koma_catalog_view_mode', 'cards');
  }, theme);
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: { ...cashierConfig, restaurante_id: profile === 'marmitaria' ? 99382 : 99406, operation_profile: profile },
  }));
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    cardapio_ativo_id: 'turno-1', cardapios_ativos_ids: ['turno-1'], cardapios: menus,
    categorias: [quentinhas, category], produtos: [soda, ...(profile === 'marmitaria' ? portions : [])],
  } }));
  await page.route('**/cardapio/marmitaria/tamanhos**', route => route.fulfill({ json: { enabled: true, tamanhos: portions } }));
  const group = { id: 'extra-qa', nome: 'Gelo', tipo: 'opcional', min_selecoes: 0, max_selecoes: 1, opcoes: [], produto_ids: [], categoria_ids: [] };
  await page.route('**/cardapio/modificadores/grupos', route => route.fulfill({ json: [group] }));
  await page.route('**/produtos/bebida-qa/personalizacoes', route => route.fulfill({ json: { grupos_diretos: [group.id], grupos_herdados: [] } }));
  const writes: string[] = [];
  const familyCalls: string[] = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/produto-familias')) familyCalls.push(path);
    if (/^(POST|PUT|PATCH|DELETE)$/.test(request.method()) && /^\/(produtos|produto-familias|cardapio\/marmitaria)/.test(path)) {
      writes.push(`${request.method()} ${path}`);
    }
  });
  await page.goto('/?view=caixa');
  await page.evaluate(async theme => {
    document.documentElement.setAttribute('data-koma-theme', theme);
    await document.fonts.ready;
  }, theme);
  const editProduct = (name: string) => page.getByRole('button', { name: `Editar ${name}`, exact: true });
  return { editProduct, writes, familyCalls };
}

for (const profile of ['marmitaria', 'generic'] as const) {
  for (const theme of ['dark', 'light'] as const) {
    test(`editor canônico de avulso · ${profile} · ${theme}`, async ({ page }, info) => {
      const { editProduct, writes, familyCalls } = await openSetup(page, profile, theme);
      const opener = editProduct(soda.nome);
      await opener.click();
      const editor = page.getByRole('dialog', { name: 'Editar produto' });
      await expect(editor.getByLabel('Nome do produto')).toHaveValue(soda.nome);
      await expect(editor.getByLabel('Nome do produto')).toBeFocused();
      const capture = process.env.KOMA_EDITOR_CAPTURE;
      const file = capture ? `${capture}-${info.project.name}-${profile}-${theme}` : '';
      const measure = () => editor.evaluate(el => ({
        dialog: Math.round(el.getBoundingClientRect().height),
        scrollHeight: el.querySelector('.overflow-y-auto')?.scrollHeight,
        viewport: el.querySelector('.overflow-y-auto')?.clientHeight,
        buttons: [...el.querySelectorAll('[role="tab"]')].map(tab => ({ label: tab.textContent?.trim(), height: tab.getBoundingClientRect().height })),
      }));
      if (file) {
        await page.screenshot({ path: file + '-produto.png', animations: 'disabled' });
        writeFileSync(file + '.json', JSON.stringify(await measure(), null, 2));
      }
      if (process.env.KOMA_EDITOR_BASELINE) return;
      const tab = (name: string) => editor.getByRole('tab', { name, exact: true });
      const visibleTabs = profile === 'marmitaria'
        ? ['Produto', 'Venda', 'Adicionais', 'Fotos'] : ['Produto', 'Venda', 'Variações', 'Adicionais', 'Fotos'];
      await expect(editor.getByRole('tablist', { name: 'Seções do produto' }).getByRole('tab')).toHaveText(visibleTabs);
      await expect(editor.getByRole('tabpanel')).toHaveCount(1);
      await expect.poll(async () => (await measure()).buttons.every(tabBox => tabBox.height >= 44)).toBe(true);
      await expect(editor.getByRole('switch', { name: 'Produto à venda' })).toBeHidden();
      await expect(editor.locator('#product-category')).toHaveValue(category.id);
      await editor.getByLabel('Nome do produto').fill('Rascunho que atravessa abas');
      await tab('Produto').focus();
      await page.keyboard.press('ArrowRight');
      const sale = editor.getByRole('tabpanel', { name: 'Venda' });
      await expect(tab('Venda')).toBeFocused();
      await expect(sale.getByRole('switch', { name: 'Produto à venda' })).not.toBeChecked();
      const available = sale.getByRole('group', { name: 'Disponível em' });
      await expect(available.getByRole('checkbox', { name: /^Meio.Dia/ })).toBeChecked({ timeout: 12_000 });
      await expect(available.getByRole('checkbox', { name: /Noite/ })).not.toBeChecked();
      await available.getByRole('checkbox', { name: /Noite/ }).check();
      if (file) await page.screenshot({ path: file + '-venda.png', animations: 'disabled' });
      await tab('Adicionais').click();
      const modifiers = editor.getByRole('tabpanel', { name: 'Adicionais' });
      await expect(modifiers.getByText('Gelo', { exact: true })).toBeVisible();
      if (file) await page.screenshot({ path: file + '-adicionais.png', animations: 'disabled' });
      await tab('Adicionais').focus();
      await page.keyboard.press('End');
      await expect(tab('Fotos')).toBeFocused();
      await expect(editor.getByRole('button', { name: 'Adicionar foto do produto' })).toBeVisible();
      await page.keyboard.press('Home');
      await expect(tab('Produto')).toBeFocused();
      await expect(editor.getByLabel('Nome do produto')).toHaveValue('Rascunho que atravessa abas');
      await editor.getByLabel('Nome do produto').fill('');
      await tab('Venda').click();
      await expect(available.getByRole('checkbox', { name: /Noite/ })).toBeChecked();
      await editor.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(tab('Produto')).toHaveAttribute('aria-selected', 'true');
      await expect(editor.getByRole('alert')).toHaveText('Digite o nome do produto.');
      await expect(editor.getByLabel('Nome do produto')).toBeFocused();
      expect(await editor.evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
      await page.keyboard.press('Escape');
      await expect(editor).toHaveCount(0);
      await expect(opener).toBeFocused();
      expect(writes).toEqual([]);
      if (profile === 'marmitaria') expect(familyCalls).toEqual([]);
    });
  }
}

test('tamanhos de marmita preservam preço, categoria e editor de composição próprios', async ({ page }, info) => {
  const { editProduct, writes, familyCalls } = await openSetup(page, 'marmitaria', 'dark');
  for (const portion of portions) {
    await editProduct(portion.nome).click();
    const editor = page.getByRole('dialog', { name: 'Editar produto' });
    await expect(editor.getByLabel('Nome do produto')).toHaveAttribute('readonly', '');
    const file = process.env.KOMA_EDITOR_CAPTURE;
    if (file && portion.tamanho === 'G') {
      await page.screenshot({ path: `${file}-${info.project.name}-marmitaria-dark-quentinha.png`, animations: 'disabled' });
    }
    if (process.env.KOMA_EDITOR_BASELINE) { await page.keyboard.press('Escape'); continue; }
    await expect(editor.getByRole('tab')).toHaveText(['Produto', 'Venda', 'Fotos']);
    await expect(editor.locator('#product-category')).toBeDisabled();
    await editor.getByRole('tab', { name: 'Venda' }).click();
    await expect(editor.getByRole('switch', { name: 'Produto à venda' })).toBeChecked();
    await expect(editor.getByRole('checkbox', { name: 'Vender somente em promoções' })).toHaveCount(0);
    await editor.getByRole('tab', { name: 'Produto' }).click();
    await editor.getByRole('button', { name: 'Abrir composição diretamente sem salvar dados básicos' }).click();
    const composition = page.getByRole('dialog', { name: 'Nova marmita' });
    await expect(composition.getByLabel('Preço da marmita')).toHaveValue(`${portion.preco},00`);
    await composition.getByRole('button', { name: 'Cancelar', exact: true }).click();
    await composition.getByRole('button', { name: 'Fechar', exact: true }).click();
    await expect(composition).toHaveCount(0);
  }
  expect(writes).toEqual([]);
  expect(familyCalls).toEqual([]);
});
