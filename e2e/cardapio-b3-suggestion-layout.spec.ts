import { expect, test } from '@playwright/test';
import { publicMenuPayload } from './fixtures/menu-parity';

test('B3: sugestão de família conserva nome e valor legíveis e montagem com alvos úteis em 320–430px', async ({ page }) => {
  const payload: any = structuredClone(publicMenuPayload);
  payload.categorias.push({ id: 30, nome: 'Batatas Fritas' });
  payload.produtos.push(
    { id: 'batata-p', nome: 'Batata Frita Tradicional Pequena (200 g)', preco: 12,
      categoria_id: 30, imagem_url: '', familia_id: 'batata-tradicional',
      familia_nome: 'Batata Frita Tradicional com Molho Especial da Casa',
      familia_eixo: 'tamanho', variacao_rotulo: 'Pequena · 200 g', grupos_modificadores: [] },
    { id: 'batata-g', nome: 'Batata Frita Tradicional Grande (400 g)', preco: 18,
      categoria_id: 30, imagem_url: '', familia_id: 'batata-tradicional',
      familia_nome: 'Batata Frita Tradicional com Molho Especial da Casa',
      familia_eixo: 'tamanho', variacao_rotulo: 'Grande · 400 g', grupos_modificadores: [] },
  );
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('http://127.0.0.1:8000/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/public')) return route.fulfill({ json: payload });
    if (path.endsWith('/populares')) return route.fulfill({ json: { produtos: [] } });
    return route.fulfill({ json: {} });
  });
  await page.goto('/cardapio?restaurante_id=2&vitrine=artistic-total');
  const card = page.locator('#product-card-family-batata-tradicional');
  await expect(card).toBeVisible();
  await expect(card.locator('.km-product-card__title')).toContainText('Batata Frita Tradicional com Molho Especial da Casa');
  await expect(card.locator('.km-price')).toContainText('A partir de');
  await expect(card.locator('.km-price')).toContainText('R$ 12,00');

  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 740 });
    const metrics = await card.evaluate(el => {
      const title = el.querySelector('.km-product-card__title') as HTMLElement;
      const amount = el.querySelector('.km-price') as HTMLElement;
      const footer = el.querySelector('.km-product-card__price-row') as HTMLElement;
      const titleRange = document.createRange();
      titleRange.selectNodeContents(title);
      const textBounds = titleRange.getBoundingClientRect();
      const titleBounds = title.getBoundingClientRect();
      return {
        scrollOverflow: document.documentElement.scrollWidth > innerWidth,
        cardOverflow: el.scrollWidth > el.clientWidth + 1,
        footerOverflow: footer.scrollWidth > footer.clientWidth + 1,
        amountOverflow: amount.scrollWidth > amount.clientWidth + 1,
        fullTitleVisible: textBounds.bottom <= titleBounds.bottom + 2,
      };
    });
    expect(metrics).toEqual({
      scrollOverflow: false, cardOverflow: false, footerOverflow: false,
      amountOverflow: false, fullTitleVisible: true,
    });
  }

  await card.click();
  await expect(page.locator('#product-details-modal')).toBeVisible();
  await page.locator('#variant-btn-batata-p').click();
  await page.locator('#btn-add-to-cart-action').click();
  await expect(page.locator('#product-details-modal')).toBeHidden();
  const edit = page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first();
  await expect(edit).toBeVisible();

  for (const width of [320, 360, 390, 430]) {
    await page.setViewportSize({ width, height: 740 });
    const target = page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first();
    const dimensions = await target.boundingBox();
    expect(dimensions).not.toBeNull();
    expect(dimensions!.height).toBeGreaterThanOrEqual(40);
    expect(await card.locator('.km-product-card__price-row').evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  }

  await card.click();
  await expect(page.locator('#product-details-modal')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('#product-details-modal')).toBeHidden();
});

test('B3: navegação por etapas respeita movimento reduzido sem perder modalidade ou foco', async ({ page }) => {
  const payload: any = structuredClone(publicMenuPayload);
  payload.produtos.push({ id: 301, nome: 'Pizza de batata', preco: 40, categoria_id: 10, grupos_modificadores: [] });
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('http://127.0.0.1:8000/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/public')) return route.fulfill({ json: payload });
    if (path.endsWith('/populares')) return route.fulfill({ json: { produtos: [] } });
    return route.fulfill({ json: {} });
  });
  await page.setViewportSize({ width: 390, height: 740 });
  await page.goto('/cardapio?restaurante_id=2&vitrine=artistic-total');
  await page.locator('#btn-fast-add-301').click();
  if (!await page.locator('#cart-drawer-container').isVisible()) {
    await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  }
  await expect(page.locator('#cart-drawer-container')).toBeVisible();
  await page.evaluate(() => {
    const original = Element.prototype.scrollIntoView;
    (window as Window & { b3ScrollModes?: string[] }).b3ScrollModes = [];
    Element.prototype.scrollIntoView = function (options?: boolean | ScrollIntoViewOptions) {
      if (this.id === 'cart-identification' && typeof options === 'object') {
        (window as Window & { b3ScrollModes?: string[] }).b3ScrollModes?.push(options.behavior || 'auto');
      }
      return original.call(this, options);
    };
  });

  await page.emulateMedia({ reducedMotion: 'no-preference' });
  await page.locator('#btn-confirm-order').click();
  await expect(page.locator('#cart-identification-content')).toBeVisible();
  await expect(page.locator('#cart-identification')).toBeFocused();
  await expect.poll(() => page.evaluate(() => (window as Window & { b3ScrollModes?: string[] }).b3ScrollModes?.at(-1))).toBe('smooth');

  await page.getByRole('button', { name: 'Itens', exact: true }).click();
  await expect(page.locator('#cart-items-content')).toBeVisible();
  await page.emulateMedia({ reducedMotion: 'reduce' });
  await page.locator('#btn-confirm-order').click();
  await expect(page.locator('#cart-identification-content')).toBeVisible();
  await expect(page.locator('#cart-identification')).toBeFocused();
  await expect.poll(() => page.evaluate(() => (window as Window & { b3ScrollModes?: string[] }).b3ScrollModes?.at(-1))).toBe('auto');
});

test('B3: a barra inferior conserva botões clicáveis sem interceptar toque em produto', async ({page}) => {
  const payload: any = structuredClone(publicMenuPayload);
  payload.produtos.push({ id: 301, nome: 'Pizza de batata', preco: 40, categoria_id: 10, grupos_modificadores: [
    { id: 'ponto', nome: 'Ponto da carne', min_selecoes: 1, max_selecoes: 1, tipo: 'obrigatorio',
      opcoes: [{ id: 'ao-ponto', nome: 'Ao ponto', preco_adicional: 0, ativo: true }] },
  ]});
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('http://127.0.0.1:8000/**', route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/public')) return route.fulfill({ json: payload });
    if (path.endsWith('/populares')) return route.fulfill({ json: { produtos: [] } });
    return route.fulfill({ json: {} });
  });
  for (const width of [320, 390, 640]) {
    await page.setViewportSize({width, height: 720});
    await page.goto('/cardapio?restaurante_id=2&vitrine=artistic-total');
    const card = page.locator('#product-card-301');
    await expect(card).toBeVisible();
    const nav = page.locator('.km-dock-wrap');
    // Verifica a região de toque ao redor da barra no navegador.
    expect(await nav.evaluate(el => {
      const rect = el.querySelector('nav')!.getBoundingClientRect();
      const y = (rect.top + rect.bottom) / 2;
      const x = (rect.left + rect.right) / 2;
      return [[rect.left - 4, y], [rect.right + 4, y], [x, rect.top - 2], [x, rect.bottom + 2]]
        .every(([px, py]) => !el.contains(document.elementFromPoint(px, py)));
    })).toBe(true);
    await expect(page.locator('#mobile-nav-cart')).toHaveCSS('pointer-events', 'auto');
    await card.click();
    await expect(page.locator('#product-details-modal')).toBeVisible();
    await expect(page.getByRole('checkbox', {name: 'Selecionar Ao ponto'})).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#product-details-modal')).toBeHidden();
    await page.locator('#mobile-nav-cart').click();
    await expect(page.locator('#cart-drawer-container')).toBeVisible();
    // Com a sacola aberta, as margens pertencem ao fundo do diálogo, nunca à vitrine.
    await expect.poll(() => page.evaluate(() => {
      const y = innerHeight - 40;
      return [[4, y], [innerWidth - 4, y], [innerWidth / 2, innerHeight - 3]]
        .every(([x, y]) => document.elementFromPoint(x, y)?.id === 'cart-overlay');
    })).toBe(true);
    await expect(page.locator('#mobile-nav-cart')).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(page.locator('#cart-drawer-container')).toBeHidden();
  }
});
