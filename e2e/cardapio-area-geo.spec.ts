import { expect, test } from '@playwright/test';

const catalog = {
  restaurante: {
    id: 942, nome: 'Loja QA Local', slug: 'qa-area', status_override: 'Forçado Aberto',
    aceitando_pedidos: true, delivery_ativo: true, formas_pagamento_aceitas: ['Dinheiro'],
    tipo_taxa_entrega: 'bairro', taxa_entrega_fixa: 8,
    tabela_taxas_bairros: [
      { bairro: 'São José', cidade: 'Fortaleza', uf: 'CE', taxa: 7.45, area_id: 'a'.repeat(32) },
      { bairro: 'São José', cidade: 'Natal', uf: 'RN', taxa: 4, area_id: 'b'.repeat(32) },
    ],
  },
  categorias: [{ id: 10, nome: 'Lanches' }],
  produtos: [{ id: 9101, nome: 'Lanche QA', preco: 32, categoria_id: 10, grupos_modificadores: [] }],
};

for (const theme of ['light', 'dark']) {
  test(`GPS e CEP não substituem área confirmada, recarga preserva endereço • ${theme}`, async ({ page, baseURL }) => {
    test.setTimeout(65_000);
    let gpsCalls = 0;
    let cepCalls = 0;
    let release = () => {};
    const pending = new Promise<void>(resolve => { release = resolve; });
    const local = new URL(baseURL!);
    await page.routeWebSocket('**/ws/**', () => {});
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      if (url.hostname === 'viacep.com.br') {
        cepCalls++;
        await pending;
        await route.fulfill({ json: { cep: '60000-000', bairro: 'Antigo', logradouro: 'Rua antiga', localidade: 'Aquiraz', uf: 'CE' } });
      } else if (url.hostname === 'api.bigdatacloud.net') {
        gpsCalls++;
        if (gpsCalls > 1) await pending;
        await route.fulfill({ json: { countryCode: 'BR', principalSubdivisionCode: 'BR-RN', city: 'Natal', locality: 'São José' } });
      } else if (url.hostname === local.hostname && url.port === '8000') {
        await route.fulfill({ json: url.pathname === '/api/cardapio-digital/public' ? catalog : {} });
      } else if (url.host === local.host && !url.pathname.startsWith('/api/')) {
        // O navegador navega em HTTPS, mas cada arquivo vem somente do Vite de teste local.
        url.protocol = 'http:';
        await route.fulfill({ response: await route.fetch({ url: url.href }) });
      } else await route.abort();
    });
    await page.addInitScript(() => {
      let count = 0;
      Object.defineProperty(navigator, 'geolocation', {
        value: { getCurrentPosition(success: Function, error: Function) {
          count++;
          if (count === 1) error({ code: 1 });
          else success({ coords: { latitude: -3.731915, longitude: -38.526745, accuracy: 10 }, timestamp: Date.now() });
        } },
      });
    });
    await page.goto(`https://${local.host}/c/qa-area?tema=${theme}`);
    await page.locator('#btn-fast-add-9101').click();
    const cart = page.locator('#cart-drawer-container');
    const next = cart.locator('#btn-confirm-order');
    const open = async () => {
      if (!(await cart.isVisible())) await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
      await next.click();
    };
    await open();
    await cart.locator('#input-guest-phone').fill('85988887777');
    await cart.locator('#input-guest-name').fill('Maria QA');
    await next.click();
    await cart.getByRole('button', { name: /^Entrega\b/ }).click();
    const gps = cart.getByRole('button', { name: 'Usar minha localização' });
    const bairro = cart.locator('#input-search-bairro');
    const street = cart.locator('#delivery-address-logradouro');
    await gps.click();
    await expect(cart.getByText(/Permissão negada/)).toBeVisible();
    expect(gpsCalls).toBe(0);
    await gps.click();
    const confirm = cart.getByRole('button', { name: /Confirmar São José.*Natal/ });
    await expect(confirm).toBeVisible();
    await expect(bairro).toHaveValue('');
    await confirm.click();
    await expect(bairro).toHaveValue('São José');
    await expect(cart.locator('#delivery-address-cidade')).toHaveValue('Natal');
    await cart.locator('#delivery-address-toggle-cep').click();
    await cart.locator('#delivery-address-cep').fill('60000000');
    await expect.poll(() => cepCalls).toBe(1);
    await gps.click();
    await expect.poll(() => gpsCalls).toBe(2);
    await bairro.fill('sao jose');
    await cart.locator('#bairro-picker-panel').getByRole('button', { name: /Fortaleza/ }).click();
    await street.fill('Rua Nova');
    await cart.locator('#delivery-address-numero').fill('12');
    release();
    await expect(cart.locator('[data-postal-code-status="found"]')).toBeVisible();
    await expect(street).toHaveValue('Rua Nova');
    await expect(cart.locator('#delivery-address-cidade')).toHaveValue('Fortaleza');
    await expect(confirm).not.toBeVisible();
    await expect(cart.locator('#cart-receive-methods')).toContainText('7,45');
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    expect(await cart.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    await page.reload();
    await open();
    await expect(cart.locator('#input-guest-name')).toHaveValue('Maria QA');
    await next.click();
    await expect(street).toHaveValue('Rua Nova');
    await expect(bairro).toHaveValue('São José');
    await expect(cart.locator('#delivery-address-cidade')).toHaveValue('Fortaleza');
    const storage = await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]));
    expect(storage).not.toMatch(/-3\.731|-38\.526/);
    await next.click();
    await cart.locator('#payment-option-dinheiro').click();
    await next.click();
    await expect(page.locator('#checkout-card')).toContainText('39,45');
  });
}
