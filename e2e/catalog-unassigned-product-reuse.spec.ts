import { openCatalogMenuPicker, selectCatalogMenu } from './fixtures/catalogMenuPicker';
import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const multiple of [false, true]) {
  test(`localiza produto sem cardápio e reutiliza o mesmo cadastro (${multiple ? 'dois turnos' : 'um turno'})`, async ({ page }, info) => {
    await mockCashierBackend(page);
    await seedCashierSession(page, { preserveNavigationOnReload: true });
    await page.addInitScript(() => {
      sessionStorage.setItem('koma_active_tab', 'cardapio');
      sessionStorage.setItem('koma_active_subtab', 'produtos');
    });
    if (multiple) {
      await page.route('**/caixa/configuracoes', route => route.fulfill({
        json: { ...cashierConfig, operation_profile: 'marmitaria' },
      }));
    }
    const menus = [
      ...(multiple ? [{ id: 'manha', nome: 'Manhã' }] : []),
      { id: 'noite', nome: 'Noite' },
    ];
    const pudim = {
      id: 'pudim-pronto', nome: 'Pudim caseiro', categoria_id: 'doces', cardapio_id: null as string | null,
      preco: 8.5, ativo: false, descricao: 'Uma fatia.', cardapios_extras_ids: [] as string[],
    };
    const bolo = {
      ...pudim, id: 'bolo-pronto', nome: 'Bolo caseiro', cardapio_id: 'manha', ativo: true, cardapios_extras_ids: [] as string[],
    };
    await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
      cardapio_ativo_id: multiple ? 'manha' : 'noite',
      cardapios_ativos_ids: [multiple ? 'manha' : 'noite'],
      cardapios: menus,
      categorias: [
        { id: 'doces', nome: 'Sobremesas' },
        { id: 'quentinhas', nome: 'Quentinhas', marmitaria_tamanho: true },
      ],
      produtos: multiple ? [
        pudim, bolo,
        { ...pudim, id: 'marmita-p', nome: 'Quentinha P', categoria_id: 'quentinhas', cardapio_id: null, marmitaria_tamanho: 'p' },
      ] : [pudim],
    } }));

    const mutations: Array<{ method: string; path: string; body: string | null }> = [];
    page.on('request', request => {
      const path = new URL(request.url()).pathname;
      if (!['GET', 'OPTIONS', 'HEAD'].includes(request.method())
        && (path.startsWith('/produtos') || path.startsWith('/cardapio') || path === '/caixa/configuracoes')) {
        mutations.push({ method: request.method(), path, body: request.postData() });
      }
    });
    let rejectPudim = multiple;
    let confirmPut = () => {};
    const responseGate = new Promise<void>(resolve => { confirmPut = resolve; });
    await page.route('**/produtos/pudim-pronto/cardapios/noite', async route => {
      if (rejectPudim) {
        rejectPudim = false;
        return route.fulfill({ status: 409, json: { detail: 'Não foi possível confirmar a inclusão. Tente novamente.' } });
      }
      await responseGate;
      pudim.cardapio_id = 'noite';
      return route.fulfill({ json: pudim });
    });
    await page.route('**/produtos/bolo-pronto/cardapios/noite', route => {
      bolo.cardapios_extras_ids = ['noite'];
      return route.fulfill({ json: bolo });
    });

    await page.goto('/?view=caixa');
    const capture = process.env.KOMA_REUSE_CAPTURE;
    const list = page.getByRole('region', { name: 'Lista de produtos' });
    if (multiple) await selectCatalogMenu(page, /^Noite/);
    const search = page.getByRole('searchbox', { name: 'Buscar produtos' });
    const trigger = page.getByRole('button', { name: 'Abrir busca de produtos', exact: true });
    const searchFor = async (query: string, close = true) => {
      if (!await search.isVisible()) await trigger.click();
      await search.fill(query);
      if (close) await search.press('Enter');
    };
    const outside = page.getByRole('region', { name: 'Encontrado fora deste cardápio' });
    await expect(page.getByText('Pudim caseiro', { exact: true })).toHaveCount(0);
    if (!process.env.KOMA_REUSE_BASELINE) {
      await expect(page.getByRole('heading', { name: 'Nenhum produto neste cardápio' })).toBeVisible();
    }
    if (!process.env.KOMA_REUSE_BASELINE) {
      const findExisting = page.getByRole('button', { name: 'Buscar produto existente', exact: true });
      await expect(findExisting).toBeInViewport();
      if (capture && multiple && info.project.name === 'mobile-390') {
        await page.screenshot({ path: `${capture}/depois-vazio.png`, animations: 'disabled' });
      }
      await findExisting.click();
      await expect(search).toBeFocused();
    }
    await searchFor('pudim');
    if (capture && process.env.KOMA_REUSE_BASELINE) {
      await expect(outside).toHaveCount(0);
      expect(mutations).toHaveLength(0);
      await page.screenshot({ path: `${capture}/${info.project.name}-${multiple ? 'vários' : 'único'}.png`, animations: 'disabled' });
      return;
    }
    await expect(outside).toContainText('Pudim caseiro');
    await expect(outside).toContainText('Sem cardápio');
    await expect(outside).toContainText('Pausado');
    await expect(outside.getByRole('button')).toHaveCount(1);
    const include = outside.getByRole('button', { name: 'Incluir Pudim caseiro em Noite', exact: true });
    await expect(include).toBeInViewport();
    if (capture) await page.screenshot({ path: `${capture}/${info.project.name}-${multiple ? 'vários' : 'único'}.png`, animations: 'disabled' });
    expect(mutations).toHaveLength(0);
    if (multiple) {
      await include.press('Enter');
      await expect(outside.getByRole('alert')).toHaveText('Não foi possível confirmar a inclusão. Tente novamente.');
      await expect(include).toBeFocused();
      await expect(include).toBeEnabled();
      expect(pudim.cardapio_id).toBeNull();
    }
    await include.click();
    await expect(include).toBeDisabled();
    await include.dispatchEvent('click');
    expect(mutations).toHaveLength(multiple ? 2 : 1);
    confirmPut();
    await expect(list.getByRole('heading', { name: 'Pudim caseiro', exact: true })).toHaveCount(1);
    const pudimCard = list.locator('article').filter({ has: page.getByRole('heading', { name: 'Pudim caseiro', exact: true }) });
    await expect(pudimCard.getByRole('switch')).toHaveAttribute('aria-checked', 'false');
    await expect(pudimCard).toContainText('8,50');
    await expect(outside).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await expect(page.getByTestId('cashier-status-notice')).toContainText('Pudim caseiro');
    if (capture) await page.screenshot({ path: `${capture}/${info.project.name}-incluído-${multiple ? 'vários' : 'único'}.png`, animations: 'disabled' });
    if (multiple) {
      await pudimCard.getByRole('button', { name: 'Editar Pudim caseiro', exact: true }).click();
      const editor = page.getByRole('dialog', { name: 'Editar produto' });
      await expect(editor.getByLabel('Nome do produto')).toHaveValue(pudim.nome);
      await page.keyboard.press('Escape');
      await expect(editor).toBeHidden();
      const editing = await openCatalogMenuPicker(page);
      await expect(editing.getByRole('button', { name: /Manhã.*Publicado/ })).toBeVisible();
      await page.keyboard.press('Escape');
      await searchFor('bolo', false);
      const otherMenus = page.getByRole('region', { name: 'Encontrado em outros cardápios' });
      await expect(otherMenus).toContainText('Manhã');
      await otherMenus.getByRole('button', { name: 'Incluir Bolo caseiro em Noite', exact: true }).click();
      await expect(list.getByRole('heading', { name: 'Bolo caseiro', exact: true })).toHaveCount(1);
      await expect(list).toContainText('Compartilhado: Manhã, Noite');
      await expect(otherMenus).toHaveCount(0);
      expect(bolo.cardapio_id).toBe('manha');

      // A descoberta não torna um tamanho de marmita elegível ao vínculo comum.
      await searchFor('quentinha');
      await expect(outside).toContainText('Quentinha P');
      await expect(outside.getByRole('button', { name: /^Incluir/ })).toHaveCount(0);
    }

    const includePudim = { method: 'PUT', path: '/produtos/pudim-pronto/cardapios/noite', body: null };
    expect(mutations).toEqual([
      ...(multiple ? [includePudim] : []),
      includePudim,
      ...(multiple ? [{ method: 'PUT', path: '/produtos/bolo-pronto/cardapios/noite', body: null }] : []),
    ]);
  });
}
