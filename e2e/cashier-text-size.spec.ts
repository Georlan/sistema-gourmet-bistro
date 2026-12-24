import { openCashierArea } from './fixtures/cashier';
import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

async function navigate(page: Page, area: string) {
  if (area === 'Equipe' || area === 'Cardápio online' || area === 'Conta & assinatura') {
    return openCashierArea(page, area === 'Equipe' ? 'team' : area === 'Cardápio online' ? 'online' : 'account');
  }
  await expect(page.locator('.cashier-shell')).toBeVisible();
  if (!await page.locator('.cashier-sidebar:visible').isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
  await page.locator('.cashier-sidebar:visible').getByRole('button', { name: new RegExp(`^${area}(?: \\d+)?$`) }).first().click();
}
async function setSize(page: Page, size: string) {
  await page.evaluate(size => {
    localStorage.setItem('koma_font_size', size);
    window.dispatchEvent(new Event('koma_font_size_changed'));
  }, size);
  await expect(page.locator('html')).toHaveAttribute('data-koma-text-size', size);
}
for (const width of [360, 390, 1366]) {
  test(`all operator workspaces scale text without page overflow at ${width}px`, async ({ page }) => {
    test.setTimeout(60000);
    await page.setViewportSize({ width, height: width === 390 ? 844 : 768 });
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.goto('/?view=caixa');
    const areas = ['Pedidos', 'Caixa', 'Cardápio', 'Cardápio online', 'Estoque & compras', 'Relacionamento', 'Relatórios', 'Equipe', 'Configurações', 'Conta & assinatura'];
    const baseSizes: Record<string, number> = {};
    for (const [size, scale] of [['padrao', 1], ['grande', 1.2], ['gigante', 1.4]] as const) {
      await setSize(page, size);
      for (const area of areas) {
        await navigate(page, area);
        const button = page.locator('.cashier-subnav__button').first();
        await expect(button).toBeVisible();
        const font = await button.evaluate(el => parseFloat(getComputedStyle(el).fontSize));
        if (size === 'padrao') baseSizes[area] = font;
        else expect(font / baseSizes[area], area).toBeCloseTo(scale, 1);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), `${size} ${area}`).toBe(true);
        const clipped = await button.evaluate(el => el.scrollHeight > el.clientHeight + 2);
        expect(clipped, `${size} ${area} tab height`).toBe(false);
      }
    }
    await navigate(page, 'Pedidos');
    await page.locator('.cashier-subnav').getByRole('button', { name: 'Novo pedido', exact: true }).click();
    await expect(page.getByPlaceholder('Buscar item, descrição ou código')).toBeVisible();
    const add = page.locator('.cashier-pdv-product-actions > button').first();
    expect(await add.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    const price = page.getByTestId('cashier-pdv-product-card').first().locator('.cashier-pdv-product-card__price');
    await expect(price).toBeVisible();
    expect(await price.evaluate(el => {
      const text = document.createRange();
      text.selectNodeContents(el);
      return text.getClientRects().length;
    })).toBe(1);
    await page.screenshot({ path: test.info().outputPath(`texto-gigante-${width}.png`), fullPage: true });
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('data-koma-text-size', 'gigante');
  });
}

test('real preference controls scale summaries and portal dialogs, and reset the default', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.goto('/?view=caixa');
  await expect(page.locator('#btn-caixa-resumo')).toHaveCount(0);
  const baseTitle = await page.locator('.cashier-topbar h2').evaluate(el => parseFloat(getComputedStyle(el).fontSize));
  await setSize(page, 'gigante');
  expect(await page.locator('.cashier-topbar h2').evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeGreaterThanOrEqual(baseTitle);
  await navigate(page, 'Equipe');
  await page.getByRole('button', { name: 'Convidar pessoa', exact: true }).click();
  const invite = page.getByRole('dialog', { name: 'Convidar para a equipe' });
  await expect(invite).toBeVisible();
  expect(await invite.getByRole('heading').evaluate(el => parseFloat(getComputedStyle(el).fontSize))).toBeCloseTo(25.2, 1);
  expect(await invite.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
  await invite.getByRole('button', { name: 'Fechar convite' }).click();
  await setSize(page, 'padrao');
  await expect(page.locator('html')).toHaveAttribute('data-koma-text-size', 'padrao');
});
