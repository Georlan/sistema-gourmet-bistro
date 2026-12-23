import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';

// Exercise the actual build artifact with the existing browser infrastructure.
// Cloudflare host selection is covered separately by publicSeo.test.ts.
const artifact = () => readFile(new URL('../dist/seo-landing.html', import.meta.url), 'utf8');

test('public landing is readable and styled without JavaScript', async ({ browser, baseURL }) => {
  const context = await browser.newContext({ javaScriptEnabled: false });
  const page = await context.newPage();
  await page.route(`${baseURL}/`, route => artifact().then(body => route.fulfill({ contentType: 'text/html', body })));
  await page.goto(baseURL!);
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page).toHaveTitle(/KÔMA.*Sistema para restaurantes/);
  await expect(page.locator('link[rel="canonical"]')).toHaveAttribute('href', 'https://komafood.com.br/');
  await expect(page.locator('script[src="/ga4-landing.js"]')).toHaveAttribute('data-measurement-id', 'G-71DWSMX2JM');
  await expect(page.locator('meta[name="description"]')).toHaveAttribute('content', /PDV, mesas, comandas/);
  const images = await page.locator('img').evaluateAll<{ src: string | null; loaded: boolean }[], HTMLImageElement>(elements => elements.map(element => ({ src: element.getAttribute('src'), loaded: element.complete && element.naturalWidth > 0 })));
  expect(images.length).toBeGreaterThan(5);
  expect(images.every(image => !image.src?.startsWith('/src/assets/'))).toBe(true);
  expect(images.filter(image => !image.loaded)).toEqual([]);
  expect(await page.locator('h1').evaluate(element => getComputedStyle(element).fontSize)).not.toBe('32px');
  await context.close();
});

test('prerendered public landing boots the interactive application', async ({ page, baseURL }) => {
  const errors: string[] = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route(`${baseURL}/`, route => artifact().then(body => route.fulfill({ contentType: 'text/html', body })));
  await page.goto('/');
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await expect(page.getByRole('tab').first()).toBeVisible();
  await page.getByRole('tab').nth(1).click();
  await expect(page.getByRole('tab').nth(1)).toHaveAttribute('aria-selected', 'true');
  expect(errors).toEqual([]);
  await expect(page.locator('#koma-software-schema')).toHaveCount(1);
});

test('a click started on a prerendered plan link survives startup', async ({ page, baseURL }) => {
  await page.setViewportSize({ width: 749, height: 912 });
  const html = await artifact();
  const manifest = JSON.parse(await readFile(new URL('../dist/.vite/manifest.json', import.meta.url), 'utf8'));
  const entry = manifest['src/landing/publicMain.tsx'];
  let startLanding!: () => void;
  const startup = new Promise<void>(resolve => { startLanding = resolve; });

  await page.route(`${baseURL}/${entry.file}`, async route => {
    await startup;
    await route.continue();
  });
  await page.route(`${baseURL}/`, route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('/#planos', { waitUntil: 'commit' });

  const pro = page.getByRole('link', { name: 'CONTRATAR PRO', exact: true });
  try {
    await expect(pro).toBeVisible();
    await page.evaluate(() => document.fonts.ready.then(() => undefined));
    await pro.evaluate(link => link.scrollIntoView({ block: 'center' }));
    const bounds = (await pro.boundingBox())!;
    const x = bounds.x + bounds.width / 2;
    const y = bounds.y + bounds.height / 2;
    const link = (await pro.elementHandle())!;
    const hitLink = () => link.evaluate((element, { x, y }) => ({
      hit: element.contains(document.elementFromPoint(x, y)),
      connected: element.isConnected,
      scrollY: window.scrollY,
      top: element.getBoundingClientRect().top,
      target: document.elementFromPoint(x, y)?.className,
    }), { x, y });
    const before = await hitLink();
    expect(before.hit).toBe(true);
    await page.mouse.move(x, y);
    await page.mouse.down();
    startLanding();
    await page.waitForLoadState('load');
    const after = await hitLink();
    expect(after.hit, JSON.stringify({ before, after })).toBe(true);
    await page.mouse.up();
  } finally {
    startLanding();
  }

  await expect(page).toHaveURL(/\/contratar\/pro\?cobranca=mensal$/);
  await expect(page.getByRole('heading', { name: 'Escolha o KÔMA certo para sua operação.' })).toBeVisible();
});

test('dedicated landing entry keeps KDS styled without shipping operational CSS', async ({ page, baseURL }) => {
  const html = await artifact();
  const manifest = JSON.parse(await readFile(new URL('../dist/.vite/manifest.json', import.meta.url), 'utf8'));
  const publicEntry = manifest['src/landing/publicMain.tsx'];
  const operationalEntry = manifest['index.html'];
  expect(publicEntry).toBeTruthy();
  expect(operationalEntry).toBeTruthy();
  expect(html).toContain('src="/' + publicEntry.file + '"');
  expect(html).not.toContain('src="/' + operationalEntry.file + '"');
  for (const stylesheet of operationalEntry.css ?? []) {
    expect(html).not.toContain('href="/' + stylesheet + '"');
  }
  await page.route(`${baseURL}/`, route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto(baseURL!);
  await page.getByRole('tab', { name: /Cozinha/ }).click();
  const toolbar = page.locator('#salao .kds-workspace__toolbar');
  await expect(toolbar).toBeVisible();
  expect(await toolbar.evaluate(element => getComputedStyle(element).display)).toBe('flex');
  expect(await toolbar.evaluate(element => getComputedStyle(element).backgroundColor)).not.toBe('rgba(0, 0, 0, 0)');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1)).toBe(true);
});
