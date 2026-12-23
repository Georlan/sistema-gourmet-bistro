import { expect, test } from '@playwright/test';

test('ranking atrasado mantém o primeiro card da categoria no lugar e o preço visível', async ({page}) => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('http://127.0.0.1:8000/**', async route => {
    const path = new URL(route.request().url()).pathname;
    if (path.endsWith('/populares')) {
      await pending;
      return route.fulfill({ json: { produtos: [2, 3, 4].map(produto_id => ({ produto_id })) } });
    }
    return route.fulfill({ json: path.endsWith('/public') ? {
      restaurante: { id: 902, nome: 'Loja teste', slug: 'qa-layout', aceitando_pedidos: true,
        status_override: 'Forçado Aberto', formas_pagamento_aceitas: ['Dinheiro'] },
      categorias: [{ id: 1, nome: 'Pratos' }],
      produtos: [1, 2, 3, 4].map(id => ({ id, nome: 'Prato ' + id, descricao: 'Feito na hora.',
        categoria_id: 1, preco: 20, grupos_modificadores: [] })),
    } : {} });
  });
  await page.goto('/c/qa-layout');
  await expect(page.locator('.km-search-bar').getByRole('button', { name: 'Buscar no cardápio' })).toBeVisible();
  const card = page.locator('#product-card-1');
  await expect(card).toBeVisible();
  const before = (await card.boundingBox())!;
  release();
  await expect(page.locator('#popular-products-home')).toContainText('Populares');
  await expect(page.locator('.km-product-grid article').first()).toHaveId('product-card-1');
  const after = (await card.boundingBox())!;
  expect(Math.abs(before.y - after.y)).toBeLessThan(1);
  expect(after.x).toBe(before.x);
  const hero = page.locator('#koma-art-hero-showcase');
  await hero.locator('.km-add-circle').click();
  await expect(hero.locator('.km-qty-value')).toHaveText('1');
  await expect(hero.locator('.km-price')).toHaveText(/20,00/);
  await expect(hero.locator('.km-qty-btn').first()).toHaveCSS('width', '44px');
});
