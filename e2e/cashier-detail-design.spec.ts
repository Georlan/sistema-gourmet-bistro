import { expect, test } from '@playwright/test';
import { openOperationalScenario, showStage } from './fixtures/operational';

function luminance(css: string) {
  const rgb = (css.match(/[\d.]+/g) ?? []).slice(0, 3).map(Number);
  return rgb.map(c => c / 255).map(c => c <= .04045 ? c / 12.92 : ((c + .055) / 1.055) ** 2.4)
    .reduce((sum, c, i) => sum + c * [.2126, .7152, .0722][i], 0);
}
for (const theme of ['dark', 'light']) {
  test(`detail separates reading, print and cancellation in ${theme}`, async ({ page }) => {
    await page.addInitScript(theme => localStorage.setItem('@koma:theme', theme), theme);
    const scenario = await openOperationalScenario(page);
    await expect(page.locator('.orders-board')).toBeVisible({ timeout: 20_000 });
    await showStage(page, 'Mesas');
    await page.locator('.orders-card--salon').first().click();
    const dialog = page.locator('.orders-detail-modal');
    await expect(dialog.getByRole('heading', { name: 'Mesa 07', exact: true })).toBeVisible();
    await expect.poll(() => dialog.locator('.orders-detail-modal__number img').evaluate((el: HTMLImageElement) => el.complete && el.naturalWidth > 0)).toBe(true);
    const print = dialog.getByRole('button', { name: 'Reimprimir', exact: true });
    const cancel = dialog.getByRole('button', { name: 'Cancelar somente este pedido', exact: true });
    await expect(dialog.locator('.orders-detail-modal__items')).toBeVisible();
    const row = dialog.locator('.orders-detail-modal__item').first();
    const edit = row.locator('.orders-detail-modal__edit > summary');
    const remove = row.getByRole('button', { name: 'Retirar item', exact: true });
    const adjust = dialog.getByRole('button', { name: 'Ajustar itens' });
    await expect(edit).toHaveCount(0);
    await expect(remove).toHaveCount(0);
    await adjust.click();
    await expect(adjust).toHaveAttribute('aria-pressed', 'true');
    await expect(edit).toBeVisible();
    await expect(remove).toBeVisible();
    const editBox = (await edit.boundingBox())!, removeBox = (await remove.boundingBox())!;
    expect(Math.abs(editBox.y - removeBox.y)).toBeLessThanOrEqual(2);
    expect(editBox.height).toBeGreaterThanOrEqual(44);
    expect(removeBox.height).toBeGreaterThanOrEqual(44);
    expect(await edit.evaluate(el => getComputedStyle(el).fontSize)).toBe(await remove.evaluate(el => getComputedStyle(el).fontSize));

    await expect(dialog.getByRole('region', { name: 'Composição do total' })).toBeVisible();
    await adjust.click();
    const more = dialog.locator('.kd-order-options > summary');
    await expect(more).toBeVisible();
    await expect(print).toBeVisible();
    await expect(dialog.locator('.kd-order-options')).not.toHaveAttribute('open', '');
    await expect(cancel).not.toBeVisible();
    await more.focus();
    await page.keyboard.press('Enter');
    await expect(print).toBeVisible();
    await expect(cancel).toBeVisible();
    const printStyle = await print.evaluate(el => ({ foreground: getComputedStyle(el).color, background: getComputedStyle(el).backgroundColor }));
    const foreground = luminance(printStyle.foreground), background = luminance(printStyle.background);
    expect((Math.max(foreground, background) + .05) / (Math.min(foreground, background) + .05)).toBeGreaterThanOrEqual(4.5);
    expect(await cancel.evaluate(el => getComputedStyle(el).backgroundColor)).not.toBe(printStyle.background);
    await page.screenshot({ path: test.info().outputPath(`detail-${theme}.png`), animations: 'disabled' });
    await page.keyboard.press('Enter');
    await expect(dialog.locator('.kd-order-options')).not.toHaveAttribute('open', '');
    await print.click();
    await expect(dialog).toHaveCount(0);
    await page.locator('.orders-card--salon').first().click();
    await more.click();
    await cancel.click();
    await expect(dialog).toHaveCount(0);
    await expect(page.getByRole('dialog').getByRole('button', { name: 'Cancelar pedido', exact: true })).toBeDisabled();
    expect(scenario.actions.filter(action => /cancelar/.test(action.path))).toHaveLength(0);
  });
}

test('converted pickup shows customer name on the table card and detail', async ({ page }) => {
  await openOperationalScenario(page, { customer: { name: 'Aline QA', phone: '85999990000' } });
  await expect(page.locator('.orders-board')).toBeVisible({ timeout: 20_000 });
  await showStage(page, 'Mesas');
  const card = page.locator('.orders-card--salon').first();
  await expect(card.getByText(/Aline QA/)).toBeVisible();
  await card.click();
  const dialog = page.locator('.orders-detail-modal');
  await expect(dialog.locator('.kd-person')).toHaveText('Cliente: Aline QA');
  await expect(dialog.getByText('85999990000', { exact: true })).not.toBeVisible();
  await dialog.getByText('Ver telefone', { exact: true }).click();
  await expect(dialog.getByText('85999990000', { exact: true })).toBeVisible();
});
