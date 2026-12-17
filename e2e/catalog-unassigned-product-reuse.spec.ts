import { expect, test } from '@playwright/test';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const multiple of [false, true]) {
  test(`localiza produto sem cardápio e reutiliza o mesmo cadastro (${multiple ? 'dois turnos' : 'um turno'})`, async ({ page }, info) => {
    await mockCashierBackend(page);
    await seedCashierSession(page);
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
    await page.route('**/produtos/pudim-pronto/cardapios/noite', route => {
      pudim.cardapio_id = 'noite';
      return route.fulfill({ json: pudim });
    });
    await page.route('**/produtos/bolo-pronto/cardapios/noite', route => {
      bolo.cardapios_extras_ids = ['noite'];
      return route.fulfill({ json: bolo });
    });

    await page.goto('/?view=caixa');
    const editing = page.getByRole('group', { name: 'Cardápio em edição' });
    if (multiple) await editing.getByRole('button', { name: /^Noite/ }).click();
    const search = page.getByRole('searchbox', { name: 'Buscar produtos' });
    const outside = page.getByRole('region', { name: 'Encontrado fora deste cardápio' });

    await expect(search).toBeVisible();
    await expect(page.getByText('Pudim caseiro', { exact: true })).toHaveCount(0);
    await expect.soft(page.getByRole('heading', { name: 'Nenhum produto neste cardápio' })).toBeVisible();
    await search.fill('pudim');
    await expect(outside).toContainText('Pudim caseiro');
    await expect(outside).toContainText('Sem cardápio');
    await expect(outside).toContainText('Pausado');
    if (multiple) {
      await info.attach('busca-sem-cardapio', { body: await page.screenshot(), contentType: 'image/png' });
    }
    await outside.getByRole('button', { name: 'Incluir em Noite', exact: true }).click();
    const list = page.getByRole('region', { name: 'Lista de produtos' });
    await expect(list.getByRole('heading', { name: 'Pudim caseiro', exact: true })).toHaveCount(1);
    await expect(list.getByRole('heading', { name: 'Pudim caseiro', exact: true }).locator('xpath=ancestor::article')).toContainText('Pausado');
    await expect(outside).toHaveCount(0);

    if (multiple) {
      await expect(editing.getByRole('button', { name: /Manhã.*Publicado/ })).toBeVisible();
      await search.fill('bolo');
      const otherMenus = page.getByRole('region', { name: 'Encontrado em outros cardápios' });
      await expect(otherMenus).toContainText('Manhã');
      await otherMenus.getByRole('button', { name: 'Incluir em Noite', exact: true }).click();
      await expect(list.getByRole('heading', { name: 'Bolo caseiro', exact: true })).toHaveCount(1);
      await expect(list).toContainText('Compartilhado: Manhã, Noite');
      await expect(otherMenus).toHaveCount(0);
      expect(bolo.cardapio_id).toBe('manha');

      // A descoberta não torna um tamanho de marmita elegível ao vínculo comum.
      await search.fill('quentinha');
      await expect(outside).toContainText('Quentinha P');
      await expect(outside.getByRole('button', { name: 'Incluir em Noite', exact: true })).toHaveCount(0);
    }

    expect(mutations).toEqual([
      { method: 'PUT', path: '/produtos/pudim-pronto/cardapios/noite', body: null },
      ...(multiple ? [{ method: 'PUT', path: '/produtos/bolo-pronto/cardapios/noite', body: null }] : []),
    ]);
  });
}
