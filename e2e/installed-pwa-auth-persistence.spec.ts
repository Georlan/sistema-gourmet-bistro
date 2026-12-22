import { expect, test, type Page } from '@playwright/test';

const APP_ORIGIN = `http://127.0.0.1:${process.env.KOMA_E2E_PORT || 4173}`;
const API_ORIGIN = 'http://127.0.0.1:8000';
const OPERATIONAL_ORIGIN = 'https://app.komafood.com.br';

function testJwt(restaurantId: number): string {
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return [
    encode({ alg: 'HS256', typ: 'JWT' }),
    encode({ sub: 'operator-pwa', restaurante_id: restaurantId, exp: Math.floor(Date.now() / 1000) + 3600 }),
    'playwright-fixture',
  ].join('.');
}

async function mockOperationalApi(page: Page, token: string) {
  let closing = false;
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === APP_ORIGIN) return route.continue();
    // Exercise the deployed host routing without sending any request to production.
    if (url.origin === OPERATIONAL_ORIGIN) {
      try {
        const response = await route.fetch({ url: APP_ORIGIN + url.pathname + url.search, maxRedirects: 0 });
        await route.fulfill({ response });
      } catch (error) {
        // Closing the page also disposes local asset requests still being proxied.
        if (!closing || !/Target page, context or browser has been closed|Fetch response has been disposed/.test(String(error))) {
          throw error;
        }
      }
      return;
    }
    if (url.origin !== API_ORIGIN && url.origin !== 'https://sistema-gourmet-bistro-production.up.railway.app') return route.abort();
    if (request.method() === 'POST' && url.pathname === '/auth/login') {
      return route.fulfill({ json: {
        access_token: token,
        usuario: { id: 'operator-pwa', nome: 'Operador PWA', role: 'admin', cargo: 'admin', restaurante_id: 7 },
      } });
    }
    let body: unknown = [];
    if (url.pathname === '/api/onboarding/status') {
      body = { restaurant: { id: '7', name: 'Operação QA', plan: 'pro' }, onboarding: { releaseState: 'released', operationReleased: true } };
    } else if (url.pathname === '/produtos/catalogo') body = { categorias: [], produtos: [] };
    else if (url.pathname === '/caixa/configuracoes') body = { plano: 'pro', plano_efetivo: 'pro' };
    else if (url.pathname === '/caixa/turno-atual') body = null;
    else if (url.pathname === '/caixa/turno-atual/resumo') body = { total_vendas: 0, comandas_abertas_count: 0 };
    return route.fulfill({ json: body });
  });
  return () => {
    closing = true;
    return page.close();
  };
}

async function simulateInstalledPwa(page: Page) {
  await page.addInitScript(() => {
    Object.defineProperty(window.navigator, 'standalone', { configurable: true, value: true });
  });
}

async function encryptedSnapshot(page: Page): Promise<{ size: number; isPlaintext: boolean } | null> {
  return page.evaluate(async () => {
    const databases = typeof indexedDB.databases === 'function' ? await indexedDB.databases() : [];
    if (!databases.some(db => db.name === 'koma-installed-operator-v1')) return null;
    return new Promise<{ size: number; isPlaintext: boolean } | null>(resolve => {
      const open = indexedDB.open('koma-installed-operator-v1');
      open.onerror = () => resolve(null);
      open.onsuccess = () => {
        const db = open.result;
        const req = db.transaction('credentials', 'readonly').objectStore('credentials').get('session');
        req.onsuccess = () => {
          const record = req.result as { ciphertext?: ArrayBuffer } | undefined;
          resolve(record ? {
            size: record.ciphertext?.byteLength || 0,
            isPlaintext: JSON.stringify(record).includes('operator-pwa'),
          } : null);
          db.close();
        };
        req.onerror = () => { db.close(); resolve(null); };
      };
    });
  });
}

test('PWA retoma restaurante após fechar, navegador comum não herda e logout apaga retomada', async ({ page, context }) => {
  const token = testJwt(7);
  await simulateInstalledPwa(page);
  const closeInstalledPage = await mockOperationalApi(page, token);
  await page.goto(OPERATIONAL_ORIGIN + '/');

  await page.getByLabel('E-MAIL').fill('pwa@example.test');
  await page.getByLabel('Senha', { exact: true }).fill('senha-exemplo');
  await page.getByRole('button', { name: 'Entrar', exact: true }).click();
  await expect.poll(() => page.evaluate(() => JSON.parse(sessionStorage.getItem('koma_operator_session_caixa') || 'null')?.user?.restaurante_id)).toBe(7);
  await expect.poll(() => encryptedSnapshot(page)).toEqual({ size: expect.any(Number), isPlaintext: false });

  // Mesmo origin, mas não instalado: mantém o contrato de login isolado por aba.
  const browserTab = await context.newPage();
  const closeBrowserTab = await mockOperationalApi(browserTab, token);
  await browserTab.goto(OPERATIONAL_ORIGIN + '/');
  await expect(browserTab.getByLabel('E-MAIL')).toBeVisible();
  await closeBrowserTab();

  // Novo documento/atalho (sem sessionStorage herdado): somente o PWA restaura.
  await closeInstalledPage();
  const reopened = await context.newPage();
  await simulateInstalledPwa(reopened);
  const closeReopened = await mockOperationalApi(reopened, token);
  await reopened.goto(OPERATIONAL_ORIGIN + '/ir/online_pagamentos');
  await expect(reopened.getByRole('navigation', { name: 'Telas desta área' })
    .getByRole('button', { name: 'Recebimento', exact: true })).toHaveAttribute('aria-current', 'page');
  await expect(reopened.getByLabel('E-MAIL')).toHaveCount(0);
  await expect.poll(() => reopened.evaluate(() => JSON.parse(sessionStorage.getItem('koma_operator_session_caixa') || 'null')?.user?.restaurante_id)).toBe(7);

  if ((reopened.viewportSize()?.width || 1366) < 1024) {
    await reopened.getByRole('button', { name: 'Abrir menu principal' }).click();
  }
  await reopened.getByRole('button', { name: 'Abrir conta e preferências', exact: true }).click();
  await reopened.getByRole('button', { name: 'Sair / trocar operador' }).click();
  await expect(reopened.getByLabel('E-MAIL')).toBeVisible();
  await expect.poll(() => encryptedSnapshot(reopened)).toBeNull();

  await closeReopened();
  const afterLogout = await context.newPage();
  await simulateInstalledPwa(afterLogout);
  const closeAfterLogout = await mockOperationalApi(afterLogout, token);
  await afterLogout.goto(OPERATIONAL_ORIGIN + '/ir/online_pagamentos');
  await expect(afterLogout).toHaveURL(OPERATIONAL_ORIGIN + '/ir/online_pagamentos');
  await expect(afterLogout.getByLabel('E-MAIL')).toBeVisible();
  await closeAfterLogout();
});
