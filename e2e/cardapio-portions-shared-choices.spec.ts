import { expect, test } from '@playwright/test';
import { publicMenuPayload } from './fixtures/menu-parity';

test('vitrine mantém preços de Cuscuz P/G e até três recheios inclusos', async ({ page }) => {
  const payload = structuredClone(publicMenuPayload);
  payload.restaurante.id = 905;
  payload.restaurante.nome = 'Bancada de cuscuz';
  payload.restaurante.slug = 'bancada-tamanhos';
  payload.categorias = [{ id: 10, nome: 'Cuscuz' }];
  const includedChoices = [
    {
      id: 'qa-recheios', nome: 'Recheios incluídos', min_selecoes: 1, max_selecoes: 3, tipo: 'obrigatorio',
      opcoes: ['Calabresa', 'Ovo', 'Frango', 'Queijo'].map((nome, index) => ({
        id: `qa-recheio-${index}`, nome, preco_adicional: 0, ativo: true,
      })),
    },
    {
      id: 'qa-finalizacao', nome: 'Finalização', min_selecoes: 0, max_selecoes: 3, tipo: 'opcional',
      opcoes: ['Vinagrete', 'Molho branco', 'Cheiro-verde'].map((nome, index) => ({
        id: `qa-finalizacao-${index}`, nome, preco_adicional: 0, ativo: true,
      })),
    },
  ];
  payload.produtos = [
    { ...payload.produtos[0], id: 9051, nome: 'Cuscuz P', preco: 8.5, descricao: '', grupos_modificadores: includedChoices },
    { ...payload.produtos[0], id: 9052, nome: 'Cuscuz G', preco: 14.25, descricao: '', grupos_modificadores: includedChoices },
  ];

  const writes: string[] = [];
  await page.routeWebSocket('**/ws/cliente**', () => {});
  await page.route('http://127.0.0.1:8000/**', route => {
    const { pathname } = new URL(route.request().url());
    if (route.request().method() !== 'GET') {
      writes.push(pathname);
      return route.abort();
    }
    return route.fulfill({ json: pathname === '/api/cardapio-digital/public' ? payload : { produtos: [] } });
  });

  await page.goto('/cardapio?restaurante_id=905&vitrine=editorial');
  await expect(page.locator('#product-card-9051 img')).toHaveAttribute('src', /^data:image\/svg\+xml/);
  await page.getByRole('button', { name: /Cuscuz P, R\$ 8,50, ver detalhes/ }).click();
  const modal = page.locator('#product-details-modal');
  const add = modal.locator('#btn-add-to-cart-action');
  for (const nome of ['Calabresa', 'Ovo', 'Frango']) {
    await modal.getByRole('button', { name: `Adicionar uma unidade de ${nome}`, exact: true }).click();
  }
  const fourthOption = modal.getByRole('button', { name: 'Adicionar uma unidade de Queijo', exact: true });
  await expect(fourthOption).toBeDisabled();
  const finishButton = modal.locator('button[aria-expanded]').filter({ hasText: 'Finalização' }).first();
  if (await finishButton.count() && await finishButton.getAttribute('aria-expanded') !== 'true') {
    await finishButton.click();
  }
  await modal.getByRole('button', { name: 'Adicionar uma unidade de Vinagrete', exact: true }).click();
  await expect(add).toContainText('8,50');
  await add.click();
  await expect(modal).toHaveCount(0);
  const cart = page.locator('#cart-drawer-container');
  if (await cart.isVisible()) await page.locator('#btn-close-cart').click();
  await expect(cart).not.toBeVisible();

  await page.getByRole('button', { name: /Cuscuz G, R\$ 14,25, ver detalhes/ }).click();
  await modal.getByRole('button', { name: 'Adicionar uma unidade de Calabresa', exact: true }).click();
  await expect(add).toContainText('14,25');
  await add.click();
  if (!await cart.isVisible()) await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  await expect(cart.locator('#cart-items')).toContainText('Cuscuz P');
  await expect(cart.locator('#cart-items')).toContainText('Cuscuz G');
  await expect(cart.locator('#cart-items')).toContainText('Vinagrete');
  await expect(cart).toContainText('22,75');
  expect(writes).toEqual([]);
});
