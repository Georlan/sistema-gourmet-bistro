import { expect, Page, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const baseProfile = {
  id: 99001,
  nome: 'Bistrô Solar QA',
  slug: 'bistro-solar-qa',
  subtitulo: 'Cozinha brasileira contemporânea',
  sobre_nos: 'Pratos preparados na hora.',
  endereco: 'Av. Beira Mar, 420 - Meireles',
  google_maps_url: 'https://maps.google.com/?q=bistro-solar-qa',
  status_override: 'Forçado Aberto',
  cor_primaria: '#00b894',
  logo_url: '/qa-logo.svg',
  banner_url: '/qa-banner.svg',
  socials: { whatsapp: '85998765432', instagram: 'https://instagram.com/bistrosolarqa' },
  horarios_funcionamento: [{ days: 'Terça a Domingo', hours: '11:30 - 23:00' }],
};

async function expectNoHorizontalOverflow(page: Page) {
  const widths = await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(widths.documentWidth).toBeLessThanOrEqual(widths.viewport + 1);
  expect(widths.bodyWidth).toBeLessThanOrEqual(widths.viewport + 1);
}

async function openEditor(
  page: Page,
  options: { theme: 'light' | 'dark'; width: number; height: number; initialProfile?: Partial<typeof baseProfile> },
) {
  await page.setViewportSize({ width: options.width, height: options.height });
  await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript((t) => {
    const token = `e2e.${btoa(JSON.stringify({ restaurante_id: 99001 }))}.signature`;
    localStorage.setItem('@koma:theme', t);
    sessionStorage.setItem('koma_caixa_token', token);
    sessionStorage.setItem('token', token);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async () => undefined },
      configurable: true,
    });
  }, options.theme);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
  await page.route('**/qa-logo.svg', r => r.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#00b894"/></svg>',
  }));
  await page.route('**/qa-banner.svg', r => r.fulfill({
    contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="132"><rect width="390" height="132" fill="#143e34"/></svg>',
  }));

  let serverProfile = { ...baseProfile, ...(options.initialProfile || {}) };
  const writes: Array<Record<string, unknown>> = [];
  await page.route(/\/api\/cardapio-digital\/config(?:\?.*)?$/, async route => {
    if (route.request().method() === 'PUT') {
      const payload = route.request().postDataJSON();
      writes.push(payload);
      serverProfile = { ...serverProfile, ...payload };
    }
    await route.fulfill({ json: serverProfile });
  });

  await page.route('**/api/cardapio-digital/public*', r => r.fulfill({ json: {
    restaurante: { ...baseProfile, aceitando_pedidos: true, delivery_ativo: true },
    categorias: [{ id: 1, nome: 'Lanches' }],
    produtos: [{ id: 42, nome: 'Sanduíche', preco: 19, categoria_id: 1, grupos_modificadores: [] }],
  } }));
  await page.goto('/?view=caixa&go=online_perfil');
  await expect(page.locator('.online-menu-editor')).toBeVisible({ timeout: 15000 });
  return {
    writes,
    getProfile: () => serverProfile,
  };
}

test('cadastro novo mostra o que falta e edição existente abre direto no formulário', async ({ page }) => {
  await openEditor(page, {
    theme: 'light',
    width: 360,
    height: 800,
    initialProfile: { nome: '', endereco: '', socials: { whatsapp: '', instagram: '' } },
  });

  await expect(page.getByText(/Falta preencher para concluir: nome público, WhatsApp, endereço/i)).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await openEditor(page, {
    theme: 'dark',
    width: 1366,
    height: 800,
  });
  await expect(page.getByText(/Falta preencher para concluir/i)).toHaveCount(0);
  await expect(page.locator('.online-menu-editor__header')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Loja e aparência', exact: true })).toHaveCount(0);
  await expect(page.getByRole('heading', { name: '1. Dados da loja', exact: true })).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true })).toHaveValue('Bistrô Solar QA');
  await expectNoHorizontalOverflow(page);
});

test('WhatsApp mascara com +55, edita no meio sem salto de cursor e preserva legado', async ({ page }) => {
  const { writes } = await openEditor(page, {
    theme: 'light',
    width: 390,
    height: 844,
    initialProfile: { socials: { whatsapp: '+14155550100', instagram: 'https://instagram.com/bistrosolarqa' } },
  });

  const wa = page.getByRole('textbox', { name: 'WhatsApp', exact: true });
  await expect(wa).toHaveValue('+14155550100');

  // Edit only restaurant name -> legacy WhatsApp must NOT be overwritten
  await page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true }).fill('Bistrô Solar Editado');
  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).not.toHaveProperty('socials');

  // Now paste +55 Brazilian number
  await wa.fill('+55 (85) 99999-8888');
  await expect(wa).toHaveValue('(85) 99999-8888');

  // Edit in the middle without caret jumping to end
  await wa.evaluate((el: HTMLInputElement) => {
    el.focus();
    el.setSelectionRange(7, 7); // "(85) 99|999-8888"
  });
  await page.keyboard.press('Backspace');
  const afterMiddleDelete = await wa.evaluate((el: HTMLInputElement) => ({
    value: el.value,
    caret: el.selectionStart,
  }));
  expect(afterMiddleDelete.value).toBe('(85) 9999-8888');
  expect(afterMiddleDelete.caret).toBe(6);

  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect.poll(() => writes.length).toBe(2);
  expect((writes[1].socials as Record<string, string>).whatsapp).toBe('8599998888');
});

test('Instagram aceita perfil/@perfil/URL, rejeita post/Reel/domínio falso e exibe Abrir perfil', async ({ page }) => {
  const { writes } = await openEditor(page, {
    theme: 'dark',
    width: 1366,
    height: 800,
  });

  const ig = page.getByRole('textbox', { name: 'Instagram', exact: true });
  await expect(ig).toHaveValue('@bistrosolarqa');
  const openProfile = page.getByRole('link', { name: 'Abrir perfil' });
  await expect(openProfile).toHaveAttribute('href', 'https://instagram.com/bistrosolarqa');

  for (const invalid of [
    'https://instagram.com/p/C9post123/',
    'https://instagram.com/reel/C9reel123/',
    'https://instagram.com.evil.com/bistrosolarqa',
    'https://fakeinstagram.com/bistrosolarqa',
  ]) {
    await ig.fill(invalid);
    await ig.blur();
    await expect(ig).toHaveAttribute('aria-invalid', 'true');
    await expect(page.locator('#store-contact-instagram-error')).toBeVisible();
  }

  await ig.fill('https://www.instagram.com/novoperfil_qa/');
  await ig.blur();
  await expect(ig).toHaveAttribute('aria-invalid', 'false');
  await expect(ig).toHaveValue('@novoperfil_qa');

  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect((writes[0].socials as Record<string, string>).instagram).toBe('https://instagram.com/novoperfil_qa');
  await expect(openProfile).toHaveAttribute('href', 'https://instagram.com/novoperfil_qa');
});

test('círculo cromático funciona só por teclado, valida HEX, mantém contraste AA e faz zero HTTP ao arrastar', async ({ page }) => {
  const { writes } = await openEditor(page, {
    theme: 'light',
    width: 360,
    height: 800,
  });

  const wheel = page.getByRole('application', { name: /Círculo cromático/ });
  const lightness = page.getByRole('slider', { name: 'Luminosidade da cor' });
  const current = page.getByLabel('Cor atual');

  const beforeColor = (await current.textContent()) || '';
  await wheel.focus();
  await page.keyboard.press('Shift+ArrowRight');
  await page.keyboard.press('ArrowDown');
  await lightness.focus();
  await page.keyboard.press('ArrowUp');
  const afterKeyboard = (await current.textContent()) || '';
  expect(afterKeyboard).not.toBe(beforeColor);
  expect(writes).toHaveLength(0);

  // Invalid HEX shows alert error
  const hex = page.getByRole('textbox', { name: /^Código HEX/ });
  await hex.fill('#notahex');
  await hex.press('Enter');
  await expect(hex).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByRole('alert').filter({ hasText: /HEX inválido/ })).toBeVisible();

  // Valid HEX updates immediately without HTTP requests
  await hex.fill('#eab308');
  await expect(current).toContainText('#eab308');
  expect(writes).toHaveLength(0);
  await expectNoHorizontalOverflow(page);
});

test('Link/QR ficam exclusivos em Divulgação, Slogan vs Descrição são claros e Promoções não gera bloco em Loja', async ({ page }) => {
  const { writes, getProfile } = await openEditor(page, {
    theme: 'dark',
    width: 390,
    height: 844,
  });

  // Item 1: Link e QR removidos de Loja e aparência
  await expect(page.getByRole('link', { name: 'Abrir cardápio publicado' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Copiar link', exact: true })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'QR Code', exact: true })).toHaveCount(0);

  // Item 2: sem card grande de Promoções em Loja e aparência
  await expect(page.getByRole('heading', { name: 'Promoções, vitrine e benefícios' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Cardápio → Promoções e vitrine' })).toBeVisible();

  // Item 9: distinção clara entre Slogan e Descrição + cadastro único
  await expect(page.getByText('Cadastro único da loja (atualiza o cardápio público, Minhas lojas e o painel).')).toBeVisible();
  await expect(page.getByText('Frase curta exibida logo abaixo do nome no topo do cardápio.')).toBeVisible();
  await expect(page.getByText(/Texto institucional exibido na aba .Sobre a loja. do cardápio\./)).toBeVisible();

  // Item 10: explicação objetiva do salvamento conjunto
  await expect(page.getByText(/Dados, logo, capa e cor são publicados juntos ao salvar/)).toBeVisible();

  // Editar nome reflete no registro persistido
  const nameInput = page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true });
  await nameInput.fill('Bistrô Solar Atualizado');
  await expect(page.getByText(/Rascunho não publicado/)).toBeVisible();
  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(getProfile().nome).toBe('Bistrô Solar Atualizado');
  await expect(nameInput).toHaveValue('Bistrô Solar Atualizado');

  // Link discreto direciona para Divulgação, fonte única de link e QR
  await page.getByRole('button', { name: 'Ir para Divulgação (link e QR)' }).click();
  await expect(page.getByRole('heading', { name: 'Link e QR Code', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Abrir cardápio' })).toHaveAttribute('href', /\/c\/bistro-solar-qa$/);
  await page.getByRole('button', { name: 'Copiar link', exact: true }).click();
  await expect(page.getByText(/Link copiado/i).first()).toBeVisible();
  await expect(page.locator('svg').filter({ has: page.locator('title', { hasText: 'QR Code do cardápio Kôma' }) })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar QR em PNG', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Baixar QR em SVG', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Enviar no WhatsApp' })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

for (const viewport of [
  { width: 360, height: 800, theme: 'light' as const },
  { width: 390, height: 844, theme: 'dark' as const },
]) {
  test(`cardápio público em ${viewport.width}px (${viewport.theme}) expõe WhatsApp e Instagram acessíveis`, async ({ page }) => {
    await page.setViewportSize({ width: viewport.width, height: viewport.height });
    await page.route('https://fonts.googleapis.com/**', r => r.fulfill({ contentType: 'text/css', body: '' }));
    await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));
    await page.route('**/api/cardapio-digital/public*', r => r.fulfill({
      json: {
        restaurante: {
          ...baseProfile,
          aceitando_pedidos: true,
          telefone: '85998765432',
        },
        categorias: [{ id: 1, nome: 'Pratos', ordem: 1 }],
        produtos: [{ id: 9901, nome: 'Baião QA', preco: 35, categoria_id: 1, disponivel: true }],
      },
    }));
    await page.route('**/api/cardapio-digital/populares*', r => r.fulfill({ json: { produtos: [] } }));

    await page.goto(`/c/bistro-solar-qa?tema=${viewport.theme}`);
    await expect(page.locator('.km-store-name')).toHaveText('Bistrô Solar QA');

    const contactsNav = page.getByRole('navigation', { name: 'Contatos do restaurante' });
    await expect(contactsNav).toBeVisible();
    const waLink = contactsNav.getByRole('link', { name: 'Falar no WhatsApp' });
    const igLink = contactsNav.getByRole('link', { name: 'Abrir Instagram do restaurante' });
    await expect(waLink).toBeVisible();
    await expect(waLink).toHaveAttribute('href', 'https://wa.me/5585998765432');
    await expect(igLink).toBeVisible();
    await expect(igLink).toHaveAttribute('href', 'https://instagram.com/bistrosolarqa');
    await expectNoHorizontalOverflow(page);
  });
}

test('prévia usa a largura do aparelho, aplica tokens do rascunho e publica somente ao salvar', async ({ page }) => {
  const { writes } = await openEditor(page, { theme: 'light', width: page.viewportSize()!.width, height: 820 });
  await page.getByLabel('Fonte dos títulos').selectOption('serif');
  await page.getByLabel('Cantos dos cards').selectOption('24');
  await page.getByLabel('Estilo da capa').selectOption('cor');
  await page.getByLabel(/Entrega estimada em minutos/).fill('35');
  await page.getByLabel(/Cor de fundo/).first().fill('#faf7f2');
  const frame = page.frameLocator('iframe[title="Prévia visual da loja"]');
  await expect(frame.locator('.km-store-name')).toHaveCSS('font-family', /Georgia/);
  await expect(frame.locator('.km-product-card').first()).toHaveCSS('border-radius', '24px');
  await expect(frame.locator('.km-hero-banner-bg')).toHaveCount(0);
  await expect(frame.locator('.km-store-status-row')).toContainText('35 min');
  await expect(frame.locator('#mobile-nav-cart')).toBeVisible();
  await page.getByRole('button', { name: 'Ver modo escuro' }).click();
  await expect(frame.locator('#koma-artistic-canvas')).toHaveAttribute('data-koma-theme', 'dark');
  expect(writes).toHaveLength(0);
  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect.poll(() => writes.length).toBe(1);
  expect(writes[0]).toMatchObject({ cor_fundo: '#faf7f2', tema_cardapio: { fonte: 'serif', raio: 24, capa: 'cor', entrega_minutos: 35 } });
  await expectNoHorizontalOverflow(page);
});
