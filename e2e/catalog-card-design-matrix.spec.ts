import { test, expect, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import { cashierConfig, mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const photo = '/qa-fachada-catalogo.svg';
const category = { id: 'pratos', nome: 'Pratos da casa', destino_impressao: 'COZINHA' };
const products = [
  { id: 'ref-a', nome: 'Cuscuz recheado da casa', descricao: 'Cuscuz de milho com ovo, queijo e cheiro-verde.', imagem: photo, preco: 14.5, ativo: true },
  { id: 'ref-b', nome: 'Hambúrguer especial de alho assado com cebola caramelizada e molho da casa', descricao: 'Alho assado e cebola caramelizada.', preco: 12345.67, preco_promocional: 11888.88, destaque: true, ativo: false },
  { id: 'ref-c', nome: 'Lasanha de frango', preco: 0, ativo: false, imagem: '/qa-foto-inexistente-catalogo.svg' },
  { id: 'ref-d', nome: 'Pudim caseiro', preco: 6.5, ativo: true },
  { id: 'ref-e', nome: 'Cuscuz M', familia_id: 'mix', variacao_rotulo: 'Médio com frango desfiado', preco: 15, ativo: true },
  { id: 'ref-f', nome: 'Cuscuz G', familia_id: 'mix', variacao_rotulo: 'Grande com queijo e calabresa da casa', preco: 21, ativo: false },
].map(product => ({ ...product, categoria_id: category.id, cardapio_id: 'noite' }));

async function openCatalog(page: Page, theme: 'dark' | 'light', mode: 'cards' | 'list') {
  await mockCashierBackend(page);
  await page.addInitScript(({ theme, mode }) => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
    localStorage.setItem('koma_theme', theme);
    localStorage.setItem('koma_catalog_view_mode', mode);
  }, { theme, mode });
  await seedCashierSession(page, { preserveNavigationOnReload: true });
  await page.route('**/caixa/configuracoes', route => route.fulfill({
    json: { ...cashierConfig, restaurante_id: 99001, operation_profile: 'generic' },
  }));
  await page.route('**/api/cardapio-digital/config?*', route => route.fulfill({ json: { id: 99001, slug: 'catalogo-qa' } }));
  await page.route('**/produtos/catalogo', route => route.fulfill({ json: {
    slug: 'catalogo-qa',
    cardapio_ativo_id: 'noite', cardapios_ativos_ids: ['noite'], cardapio_ativo_nome: 'Noite',
    cardapios: [{ id: 'noite', nome: 'Noite', identificador: 'noite', ordem_exibicao: 1 }],
    categorias: [category], produtos: products,
  } }));
  await page.route('**/produto-familias', route => route.fulfill({ json: [{
    id: 'mix', nome: 'Cuscuz com tamanhos', descricao: '', eixo: 'tamanho', variantes: products.slice(4),
  }] }));
  await page.route('**/qa-fachada-catalogo.svg', route => route.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64"><path fill="#543928" d="M0 0h64v64H0z"/><ellipse cx="32" cy="33" rx="26" ry="19" fill="#d2c6a7"/><ellipse cx="32" cy="30" rx="19" ry="13" fill="#c98232"/><path d="M21 27q15-8 22 0l2 10H19z" fill="#e9b745"/><path d="M25 23l3 5 3-4 4 5 5-3" fill="none" stroke="#587044" stroke-width="2"/></svg>',
  }));
  await page.route('**/qa-foto-inexistente-catalogo.svg', route => route.fulfill({ status: 404, body: '' }));
  await page.goto('/?view=caixa');
  await page.evaluate(async selectedTheme => {
    document.documentElement.setAttribute('data-koma-theme', selectedTheme);
    await document.fonts.ready;
  }, theme);
  const grid = page.getByRole('region', { name: 'Lista de produtos' });
  await expect(grid.locator('article')).toHaveCount(5, { timeout: 15000 });
  await expect(grid.getByRole('heading', { name: 'Cuscuz com tamanhos', exact: true })).toBeVisible({ timeout: 15000 });
  return grid;
}

const capturePath = process.env.KOMA_CARD_DESIGN_CAPTURE;
for (const theme of ['dark', 'light'] as const) {
  for (const mode of ['cards', 'list'] as const) {
    test('catálogo misto ' + theme + ' · ' + mode, async ({ page }, info) => {
      const grid = await openCatalog(page, theme, mode);
      const cards = grid.locator('article');
      const longCard = cards.filter({ has: page.getByRole('heading', { name: products[1].nome, exact: true }) });
      const family = grid.locator('[data-family-id="mix"]');
      await expect(longCard.getByRole('switch', { name: /^Disponibilidade/ })).toHaveAttribute('aria-checked', 'false');
      await expect(family.getByRole('button', { name: 'Editar variações de Cuscuz com tamanhos' })).toBeVisible();
      await expect(family.getByRole('switch')).toHaveCount(0);
      const missingCard = cards.filter({ has: page.getByRole('heading', { name: 'Lasanha de frango', exact: true }) });
      if (capturePath) {
        const path = capturePath + '-' + info.project.name + '-' + theme + '-' + mode;
        await page.screenshot({ path: path + '.png', animations: 'disabled' });
        for (const [key, card] of [['longo', longCard], ['familia', family], ['sem-foto-preco', missingCard]] as const) {
          await card.evaluate(el => el.scrollIntoView({ block: 'center' }));
          await card.screenshot({ path: path + '-' + key + '.png', animations: 'disabled' });
        }
        writeFileSync(path + '.json', JSON.stringify(await cards.evaluateAll(elements => elements.map(el => {
          const r=el.getBoundingClientRect();
          return { name: el.querySelector('h3')?.textContent?.trim(), width:r.width, height:r.height };
        })), null, 2));
      }
      if (process.env.KOMA_CARD_DESIGN_BASELINE) return;
      // Card text, price, state and actions remain discoverable; no clipping by the action cluster.
      await longCard.evaluate(el => el.scrollIntoView({ block: 'center' }));
      const price = longCard.getByRole('button', { name: /Editar preço/ });
      await expect(price).toContainText('11.888,88');
      const visiblePrice = await price.evaluate(el => {
        const number = el.querySelector('.koma-catalog-price-discount > span:last-child');
        if (!number) return false;
        const r = number.getBoundingClientRect();
        return number.contains(document.elementFromPoint(r.right - 1, r.y + r.height / 2));
      });
      expect(visiblePrice).toBe(true);
      await expect(missingCard.locator('[data-photo-fallback]')).toBeVisible();
      await expect(missingCard.getByRole('button', { name: 'Definir preço de Lasanha de frango' })).toBeVisible();
      const first = cards.filter({ has: page.getByRole('heading', { name: 'Cuscuz recheado da casa', exact: true }) });
      const cover = first.locator('[data-testid="catalog-product-thumbnail"]');
      await cover.evaluate(el => el.scrollIntoView({ block: 'center' }));
      const box = (await cover.boundingBox())!;
      if (info.project.use.hasTouch) await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
      else await page.mouse.click(box.x + box.width / 2, box.y + box.height / 2);
      await expect(page.getByRole('dialog', { name: 'Editar produto' })).toBeVisible();
      await page.keyboard.press('Escape');
      await expect(page.getByRole('dialog', { name: 'Editar produto' })).toHaveCount(0);
      await expect(first.getByRole('button', { name: mode === 'list' ? 'Editar' : 'Editar Cuscuz recheado da casa', exact: true })).toBeFocused();
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    });
  }
}
