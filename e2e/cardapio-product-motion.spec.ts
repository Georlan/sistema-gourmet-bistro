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
