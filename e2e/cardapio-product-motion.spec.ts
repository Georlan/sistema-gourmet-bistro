import { expect, test } from '@playwright/test';
import { publicMenuPayload } from './fixtures/menu-parity';

for (const reducedMotion of ['reduce', 'no-preference'] as const) {
  test(`detalhes abrem sem bloquear ações e respeitam movimento ${reducedMotion}`, async ({ page }) => {
    await page.emulateMedia({ reducedMotion });
    await page.routeWebSocket('**/ws/**', () => {});
    await page.route('http://127.0.0.1:8000/**', route => {
      const path = new URL(route.request().url()).pathname;
      return route.fulfill({ json: path.endsWith('/public') ? publicMenuPayload : {} });
    });
    await page.goto('/cardapio?restaurante_id=2');
    await page.locator('#product-card-101 .km-product-card__hitbox').click();
    const overlay = page.locator('#product-details-modal');
    const sheet = overlay.getByRole('dialog');
    const reduce = reducedMotion === 'reduce';
    await expect(overlay).toHaveCSS('animation-name', reduce ? 'none' : 'km-dim-product');
    await expect(sheet).toHaveCSS('animation-name', reduce ? 'none' : 'km-open-product');
    await expect(sheet).toHaveCSS('animation-duration', reduce ? '0s' : '0.28s');
    await expect(sheet.locator('#btn-close-modal')).toBeEnabled();
    const handle = sheet.locator('[aria-hidden=true].touch-none');
    if (await handle.isVisible()) {
      await sheet.evaluate(node => Promise.all(node.getAnimations().map(a => a.finished)));
      const box = (await handle.boundingBox())!;
      const pull = async (distance: number) => {
        const x = box.x + box.width / 2, y = box.y + box.height / 2;
        await page.mouse.move(x, y);
        await page.mouse.down();
        await page.mouse.move(x, y + distance, { steps: 4 });
        await expect(sheet).toHaveCSS('translate', reduce ? 'none' : `0px ${distance}px`);
        await page.mouse.up();
      };
      await pull(32);
      await expect(sheet).toHaveCSS('translate', 'none');
      await expect(sheet).toBeVisible();
      await pull(100);
    } else {
      await page.locator('#btn-close-modal').click();
    }
    await expect(overlay).toHaveCount(0);
  });
}

test('desmarcar uma escolha cancela o avanço pendente sem bloquear a próxima escolha', async ({ page }) => {
  const catalog = structuredClone(publicMenuPayload);
  Object.assign(catalog.produtos[0], {
    familia_id: 'pizza', familia_nome: 'Pizza', familia_eixo: 'tamanho', variacao_rotulo: 'Média',
    grupos_modificadores: ['Base', 'Molho'].map((nome, i) => ({
    id: 'grupo' + i, nome, min_selecoes: 1, max_selecoes: 2, modo_selecao: 'tipos', tipo: 'obrigatorio',
    opcoes: ['A', 'B'].map(letra => ({ id: nome + letra, nome: nome + letra, ativo: true, preco_adicional: 0 })),
    })),
  });
  catalog.produtos.push(Object.assign(structuredClone(catalog.produtos[0]), {
    id: 102, nome: 'Pizza grande', variacao_rotulo: 'Grande',
  }));
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('http://127.0.0.1:8000/**', route => route.fulfill({
    json: new URL(route.request().url()).pathname.endsWith('/public') ? catalog : {},
  }));
  await page.goto('/cardapio?restaurante_id=2');
  await page.locator('#product-card-family-pizza .km-product-card__hitbox').click();
  await page.locator('#variant-btn-101').click();
  const option = page.getByRole('checkbox', { name: 'Selecionar BaseA' });
  const next = page.locator('section[aria-label="Molho"]');
  await option.waitFor();
  await page.clock.install();
  await page.clock.pauseAt(new Date(Date.now() + 1000));
  await option.evaluate(el => (el as HTMLElement).click());
  await expect(option).toBeChecked();
  await option.evaluate(el => (el as HTMLElement).click());
  await expect(option).not.toBeChecked();
  await page.clock.runFor(400);
  await expect(next).not.toBeFocused();
  await option.evaluate(el => (el as HTMLElement).click());
  await page.clock.runFor(400);
  await expect(next).toBeFocused();
});
