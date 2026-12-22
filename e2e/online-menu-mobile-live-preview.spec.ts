import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const draftPng = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNg2DEFhCAUACIOBTF32VL+AAAAAElFTkSuQmCC',
  'base64',
);

for (const { width, height, theme } of [
  { width: 390, height: 844, theme: 'light' },
  { width: 1366, height: 800, theme: 'dark' },
] as const) {
  test(`prévia real em ${width}px (${theme}) sem WS duplicado, com populares e publicação conjunta #1930`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.addInitScript((nextTheme) => {
      localStorage.setItem('@koma:theme', nextTheme);
    }, theme);

    let publishedProfile = {
      id: 99,
      nome: 'Cozinha de QA',
      slug: 'cozinha-qa',
      subtitulo: 'Pratos artesanais',
      sobre_nos: 'Feito na hora.',
      endereco: 'Rua das Flores, 100',
      google_maps_url: '',
      status_override: 'Forçado Aberto',
      cor_primaria: '#00b894',
      logo_url: '/qa-logo.svg',
      banner_url: '/qa-banner.svg',
      socials: { whatsapp: '85999999999', instagram: '@cozinhaqa' },
      horarios_funcionamento: [{ days: 'Seg a Dom', hours: '11:00 - 23:00' }],
    };

    const wsUrls: string[] = [];
    let emitCashierCatalogUpdated: (() => void) | undefined;
    await page.routeWebSocket(/\/ws\//, socket => {
      wsUrls.push(socket.url());
      if (socket.url().includes('/ws/caixa')) {
        emitCashierCatalogUpdated = () => socket.send(JSON.stringify({ event: 'catalog_updated' }));
      }
      socket.onMessage(() => {});
    });

    await page.route('**/qa-logo.svg', r => r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#00b894"/></svg>',
    }));
    await page.route('**/qa-banner.svg', r => r.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="132"><rect width="390" height="132" fill="#143e34"/></svg>',
    }));

    let publicLoads = 0;
    let popularLoads = 0;
    let immediateAssetWrites = 0;
    let configPuts = 0;
    let publishCalls = 0;
    let dishName = 'Prato da casa';

    await page.route('**/api/cardapio-digital/assets/*', route => {
      immediateAssetWrites++;
      return route.fulfill({ status: 500, json: { detail: 'Não deve gravar asset isolado' } });
    });

    await page.route('**/api/cardapio-digital/config*', async route => {
      if (route.request().method() === 'PUT') {
        configPuts++;
        publishedProfile = { ...publishedProfile, ...route.request().postDataJSON() };
      }
      await route.fulfill({ json: publishedProfile });
    });

    await page.route('**/api/cardapio-digital/public?*', async route => {
      expect(new URL(route.request().url()).searchParams.get('restaurante_id')).toBe('99');
      expect(route.request().headers().authorization).toBeUndefined();
      publicLoads++;
      await route.fulfill({
        json: {
          restaurante: { ...publishedProfile, aceitando_pedidos: true },
          categorias: [{ id: 1, nome: 'Almoço' }],
          produtos: [
            { id: 9901, nome: dishName, preco: 19.9, categoria_id: 1 },
            { id: 9902, nome: 'Risoto Popular', preco: 42.5, categoria_id: 1 },
          ],
        },
      });
    });

    await page.route('**/api/cardapio-digital/populares*', async route => {
      popularLoads++;
      await route.fulfill({ json: { produtos: [{ produto_id: 9902, escolhas: 12 }] } });
    });

    await page.route('**/api/cardapio-digital/publish', async route => {
      publishCalls++;
      const body = route.request().postDataBuffer()!.toString('latin1');
      expect(body).toContain('name="logo"; filename=');
      expect(body).toContain('name="remove_banner"');
      const cfg = JSON.parse(body.match(/name="config"\r\n\r\n([^\r]+)/)![1]);
      expect(cfg.nome).toBe('Cozinha Publicada Junto');
      if (publishCalls === 1) {
        return route.fulfill({ status: 502, json: { detail: 'Falha temporária no envio.' } });
      }
      publishedProfile = { ...publishedProfile, nome: cfg.nome, logo_url: '/qa-logo.svg', banner_url: '' };
      return route.fulfill({ json: publishedProfile });
    });

    await page.goto('/?view=caixa&go=online_perfil');
    const nameInput = page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true });
    await expect(nameInput).toHaveValue('Cozinha de QA');
    expect(publicLoads).toBe(0);

    // 1. Abre prévia real: sem segundo WebSocket, com /populares (P2) e reload via evento do Caixa (P1)
    const previewButton = page.getByRole('button', { name: 'Ver prévia', exact: true });
    await previewButton.click();
    const dialog = page.getByRole('dialog', { name: 'Prévia do rascunho' });
    await expect(dialog.locator('.km-store-name')).toHaveText('Cozinha de QA');
    await expect(dialog.locator('.km-product-grid')).toContainText('Prato da casa');
    await expect(dialog.locator('.km-product-grid')).toContainText(/19,90/);
    await expect.poll(() => popularLoads).toBeGreaterThanOrEqual(1);
    await expect(dialog.locator('.km-hero-showcase__title')).toHaveText('Risoto Popular');

    // Mesmo no viewport desktop (1366px), a prévia mobile mantém grade de 1 coluna fiel ao celular
    const gridTrackCount = await dialog.locator('.km-product-grid').evaluate(
      el => getComputedStyle(el).gridTemplateColumns.trim().split(/\s+/).length,
    );
    expect(gridTrackCount).toBe(1);

    // Nenhum WS /ws/cliente aberto pela prévia (P1 do Codex)
    expect(wsUrls.some(url => url.includes('/ws/cliente'))).toBe(false);

    // Atualização de catálogo via WS existente do Caixa recarrega a prévia
    const loadsBeforeWs = publicLoads;
    dishName = 'Prato atualizado pelo Caixa';
    emitCashierCatalogUpdated?.();
    await expect(dialog.locator('.km-product-grid')).toContainText('Prato atualizado pelo Caixa');
    expect(publicLoads).toBe(loadsBeforeWs + 1);

    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(previewButton).toBeFocused();

    // 2. Validação de arquivo inválido antes de qualquer edição mantém erro visível (não limpa no useEffect)
    const fileInputs = page.locator('#online-menu-brand-section input[type="file"]');
    await fileInputs.nth(0).setInputFiles({
      name: 'logo.svg',
      mimeType: 'image/svg+xml',
      buffer: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="16" height="16"><rect width="16" height="16" fill="#0f0"/></svg>'),
    });
    await expect(page.getByText('Use PNG, JPG ou WEBP.', { exact: true })).toBeVisible();
    expect(immediateAssetWrites).toBe(0);

    // Edita nome + seleciona logo em rascunho -> prévia reflete blob: e nome sem publicar
    await nameInput.fill('Rascunho Temporário');
    await fileInputs.nth(0).setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: draftPng });
    await expect(page.getByRole('status').filter({ hasText: 'Imagem no rascunho' })).toHaveCount(1);

    await previewButton.click();
    await expect(dialog.locator('.km-store-name')).toHaveText('Rascunho Temporário');
    await expect(dialog.locator('img[src^="blob:"]').first()).toBeVisible();
    await page.keyboard.press('Escape');

    // Descartar rascunho restaura perfil + imagem sem nenhuma escrita no servidor
    await page.getByRole('button', { name: 'Descartar rascunho', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Descartar', exact: true }).click();
    await expect(nameInput).toHaveValue('Cozinha de QA');
    await expect(page.getByRole('status').filter({ hasText: 'Imagem no rascunho' })).toHaveCount(0);
    expect(immediateAssetWrites).toBe(0);
    expect(configPuts).toBe(0);
    expect(publishCalls).toBe(0);

    // 3. Trocar logo + remover capa + alterar nome + falha na 1ª tentativa + retentativa atômica (#1930)
    await nameInput.fill('Cozinha Publicada Junto');
    await fileInputs.nth(0).setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: draftPng });
    await page.getByRole('button', { name: 'Remover banner', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remover do rascunho', exact: true }).click();

    const saveBtn = page.getByRole('button', { name: 'Salvar e publicar', exact: true });
    await saveBtn.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Falha temporária no envio.' })).toBeVisible();
    expect(publishedProfile.nome).toBe('Cozinha de QA');
    expect(publishedProfile.banner_url).toBe('/qa-banner.svg');
    expect(immediateAssetWrites).toBe(0);

    await saveBtn.click();
    await expect(page.getByText('Cardápio atualizado e publicado.', { exact: true })).toBeVisible();
    expect(publishCalls).toBe(2);
    expect(immediateAssetWrites).toBe(0);
    expect(publishedProfile.nome).toBe('Cozinha Publicada Junto');
    expect(publishedProfile.banner_url).toBe('');

    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(width + 1);
  });
}
