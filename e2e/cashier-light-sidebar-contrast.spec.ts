import { expect, test, type Locator } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

function channelToLinear(channel: number) {
  const normalized = channel / 255;
  return normalized <= 0.04045 ? normalized / 12.92 : ((normalized + 0.055) / 1.055) ** 2.4;
}

function luminance(rgb: [number, number, number]) {
  return 0.2126 * channelToLinear(rgb[0])
    + 0.7152 * channelToLinear(rgb[1])
    + 0.0722 * channelToLinear(rgb[2]);
}

function parseRgb(value: string): [number, number, number] {
  const channels = value.match(/[\d.]+/g)?.slice(0, 3).map(Number) ?? [];
  if (channels.length !== 3) throw new Error(`Cor CSS inesperada: ${value}`);
  return channels as [number, number, number];
}

async function contrastRatio(locator: Locator) {
  const { color, backgroundColor } = await locator.evaluate((element) => {
    const style = getComputedStyle(element);
    return { color: style.color, backgroundColor: style.backgroundColor };
  });
  const foreground = luminance(parseRgb(color));
  const background = luminance(parseRgb(backgroundColor));
  const lighter = Math.max(foreground, background);
  const darker = Math.min(foreground, background);
  return (lighter + 0.05) / (darker + 0.05);
}

test('sidebar do Caixa mantém controles persistentes legíveis no tema claro', async ({ page }) => {
  await page.setViewportSize({ width: 1024, height: 768 });
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/api/online-orders/control', route => route.fulfill({
    status: 200,
    contentType: 'application/json',
    body: JSON.stringify({
      paused: false,
      pause_reason: null,
      pause_until: null,
      max_active_orders: null,
      auto_pause: false,
      counts: { analise: 2, pendente: 4, producao: 0, pronto: 0, active: 6 },
      capacity_ratio: null,
      level: 'normal',
    }),
  }));
  await page.addInitScript(() => localStorage.setItem('@koma:theme', 'light'));

  await page.goto('/?view=caixa');
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'light');

  const emergency = page.locator('#online-orders-emergency-trigger');
  await expect(emergency).toBeVisible();
  await expect(emergency).toContainText('Aberta');
  expect(await contrastRatio(emergency)).toBeGreaterThanOrEqual(4.5);

  const help = page.getByRole('button', { name: 'Abrir ajuda e feedback' });
  const appearance = page.getByRole('button', { name: 'Abrir conta e preferências', exact: true });
  for (const control of [help, appearance]) {
    await expect(control).toBeVisible();
    expect(await contrastRatio(control)).toBeGreaterThanOrEqual(4.5);
  }
  await appearance.click();
  await expect(page.getByRole('dialog', { name: 'Conta e preferências' })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.locator('.cashier-sidebar:visible').getByRole('button',{name:'Configurações',exact:true}).click();
  await page.locator('.cashier-subnav').getByRole('button',{name:'Aparência',exact:true}).click();
  await expect(page.getByRole('heading', { name: 'Aparência deste caixa' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Tamanho do texto do caixa' })).toBeVisible();
});
