import { expect, Page, test } from '@playwright/test';

import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const profile = {
  id: 2,
  nome: 'Restaurante E2E',
  subtitulo: 'Cardápio enxuto e direto',
  sobre_nos: 'Restaurante usado na homologação responsiva.',
  endereco: 'Rua Central, 100 - Centro',
  google_maps_url: 'https://maps.google.com/?q=restaurante-e2e',
  status_override: 'Forçado Aberto',
  logo_url: '',
  banner_url: '',
  socials: { whatsapp: '85999999999', instagram: '@restaurantee2e' },
  horarios_funcionamento: [{ days: 'Segunda a Sexta', hours: '11:00 - 23:00' }],
  formas_pagamento_aceitas: ['Pix', 'Dinheiro'],
  pedido_minimo: 20,
  frete_gratis_valor: 80,
  tipo_taxa_entrega: 'fixa',
  taxa_entrega_fixa: 6,
  tabela_taxas_bairros: [],
  delivery_ativo: true,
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

async function setup(page: Page, theme: 'dark' | 'light') {
  await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript((nextTheme) => {
    localStorage.setItem('@koma:theme', nextTheme);
  }, theme);
  await page.routeWebSocket(/\/ws\//, socket => socket.onMessage(() => {}));

  await page.route('**/api/cardapio-digital/config', async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: profile });
      return;
    }
    const payload = route.request().postDataJSON() || {};
    await route.fulfill({ json: { ...profile, ...payload } });
  });
  await page.route('**/api/restaurant-features/scheduled-orders', async route => {
    if (route.request().method() === 'GET') {
      await route.fulfill({ json: { enabled: false } });
      return;
    }
    const payload = route.request().postDataJSON() || {};
    await route.fulfill({ json: { enabled: Boolean(payload.enabled) } });
  });
  await page.route('**/caixa/configuracoes/delivery-suggestion', route => route.fulfill({
    json: {
      taxa_minima: 5,
      valor_por_km: 1,
      source: 'default',
      sample_size: 0,
      message: 'Sugestão inicial enquanto ainda não há entregas concluídas suficientes.',
    },
  }));
  await page.route('**/api/online-orders/blocks', route => route.fulfill({ json: [] }));
}

async function navigate(page: Page, label: string) {
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (!await sidebar.isVisible()) {
    await page.getByRole('button', { name: 'Abrir menu principal' }).click();
    await expect(page.locator('.cashier-sidebar:visible')).toBeVisible();
  }
  await page.locator('.cashier-sidebar:visible')
    .getByRole('button', { name: new RegExp(`^${label}(?: \\d+)?$`) })
    .first()
    .click();
  await expect(page.locator('#mobile-caixa-sidebar')).not.toBeVisible();
}

async function navigateHorizontal(page: Page, label: string) {
  const subnav = page.locator('.cashier-subnav');
  await expect(subnav).toBeVisible();
  const tab = subnav.getByRole('button', { name: label, exact: true });
  await tab.click();
  await expect(tab).toHaveClass(/is-active/);
  await expect(page.locator('#mobile-caixa-sidebar')).not.toBeVisible();
}

async function openOnlineMenu(page: Page, theme: 'dark' | 'light') {
  await setup(page, theme);
  await page.goto('/?view=caixa');
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await navigate(page, 'Cardápio online');
  await expect(page.locator('.cashier-topbar h2')).toHaveText(/^Cardápio online$/i);
}

for (const activation of ['clique', 'Enter', 'Space'] as const) {
  test(`atalho Abrir Promoções e vitrine transfere o foco por ${activation}`, async ({ page }) => {
    await setup(page, activation === 'clique' ? 'light' : 'dark');
    await page.goto('/?view=caixa');
    await expect(page.locator('.cashier-topbar')).toBeVisible();
    await navigate(page, 'Cardápio online');
    const shortcut = page.getByRole('button', { name: 'Abrir Promoções e vitrine' });
    if (activation === 'clique') await shortcut.click();
    else await shortcut.press(activation);

    const heading = page.getByRole('heading', { name: 'Promoções e vitrine', level: 1 });
    await expect(heading).toBeFocused();
    await expect(heading).toHaveAttribute('tabindex', '-1');
    const newOffer = page.getByRole('button', { name: 'Nova oferta', exact: true });
    await expect(newOffer).toBeVisible();
    await expectNoHorizontalOverflow(page);
    await page.keyboard.press('Tab');
    await expect(newOffer).toBeFocused();
    await page.keyboard.press('Shift+Tab');
    await expect(heading).not.toBeFocused();

    await navigateHorizontal(page, 'Produtos');
    const tab = page.locator('.cashier-subnav').getByRole('button', { name: 'Promoções e vitrine' });
    await tab.press('Enter');
    await expect(heading).toBeAttached();
    await expect(tab).toBeFocused();
  });
}

const mobileViewports = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 412, height: 915 },
] as const;

for (const theme of ['dark', 'light'] as const) {
  for (const viewport of mobileViewports) {
    test(`cardápio online mantém hierarquia enxuta em ${viewport.width}x${viewport.height} no tema ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openOnlineMenu(page, theme);

      const subnav = page.locator('.cashier-subnav');
      await expect(subnav).toBeVisible();
      await expect(subnav.locator('.cashier-subnav__button')).toHaveCount(5);
      await expect(subnav.getByRole('button', { name: 'Loja e aparência', exact: true })).toHaveClass(/is-active/);
      await expect(page.getByRole('heading', { name: 'Loja e aparência', exact: true })).toBeVisible();
      await expect(page.getByText('Informações principais', { exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Marca e aparência', exact: true })).toBeVisible();
      const additional = page.locator('details').filter({ hasText: 'Informações adicionais' });
      await expect(additional).toBeVisible();
      await expect(additional).not.toHaveAttribute('open', '');
      await expectNoHorizontalOverflow(page);

      await navigateHorizontal(page, 'Horários e pedidos');
      await expect(page.getByRole('heading', { name: 'Pedidos online', exact: true })).toBeVisible();
      await expect(page.getByText('Horário do estabelecimento', { exact: true })).toBeVisible();
      const blocksDetails = page.locator('details').filter({ hasText: 'Bloqueios de clientes' });
      await expect(blocksDetails).toBeVisible();
      await blocksDetails.locator('summary').click();
      await expect(page.getByRole('heading', { name: 'Clientes bloqueados', exact: true })).toBeVisible();
      await expect(page.getByText('Histórico de bloqueios', { exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await navigateHorizontal(page, 'Entrega');
      await expect(page.getByRole('heading', { name: 'Entrega e taxas', exact: true })).toBeVisible();
      await expect(page.getByRole('heading', { name: 'Taxas de Entrega por Bairro', exact: true })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Adicionar bairro', exact: true })).toBeVisible();
      await expect(page.getByLabel('Valor por km da entrega')).toHaveCount(0);
      await expectNoHorizontalOverflow(page);

      await navigateHorizontal(page, 'Pagamentos');
      await expect(page.getByRole('heading', { name: 'Pagamentos', exact: true })).toBeVisible();
      await expect(page.getByText('Formas aceitas', { exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page);

      await navigateHorizontal(page, 'Divulgação');
      await expect(page.getByRole('heading', { name: 'Link e QR Code', exact: true })).toBeVisible();
      await expectNoHorizontalOverflow(page);

      const stickySaveBars = page.locator('[class*="sticky"]').filter({ hasText: /Salvar e publicar|Tudo salvo/i });
      await expect(stickySaveBars).toHaveCount(0);
      await expect(page.getByText('Tudo salvo', { exact: true })).toHaveCount(0);
    });
  }
}

test('cardápio online mantém abas verticais e horizontais no notebook', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await setup(page, 'dark');
  await page.goto('/?view=caixa');

  const sidebar = page.locator('.cashier-sidebar:visible');
  await expect(sidebar).toBeVisible();
  await sidebar.getByRole('button', { name: 'Cardápio online', exact: true }).click();
  await expect(page.locator('.cashier-topbar h2')).toHaveText(/^Cardápio online$/i);

  const subnav = page.locator('.cashier-subnav');
  await expect(subnav).toBeVisible();

  for (const label of ['Loja e aparência', 'Horários e pedidos', 'Entrega', 'Pagamentos', 'Divulgação']) {
    await expect(sidebar.getByRole('button', { name: label, exact: true })).toBeVisible();
    await expect(subnav.getByRole('button', { name: label, exact: true })).toBeVisible();
  }

  await navigateHorizontal(page, 'Entrega');
  await expect(page.getByRole('heading', { name: 'Entrega e taxas', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
});

test('implantação usa o slug salvo no link, na abertura e no QR de divulgação', async ({ page }, testInfo) => {
  await setup(page, 'dark');
  // Authenticated consumers share one cache key with or without the tenant query parameter.
  let publicSlug: string | undefined = 'quentinha-caseira';
  let releaseConfig = () => {};
  const waitForConfig = new Promise<void>(resolve => { releaseConfig = resolve; });
  await page.route(/\/api\/cardapio-digital\/config(?:\?.*)?$/, async route => {
    if (publicSlug === undefined) await waitForConfig;
    await route.fulfill({ json: { ...profile, slug: publicSlug } });
  });
  await page.addInitScript(() => {
    const token = `e2e.${btoa(JSON.stringify({ restaurante_id: 2 }))}.signature`;
    sessionStorage.setItem('koma_caixa_token', token);
    sessionStorage.setItem('token', token);
  });
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await navigate(page, 'Cardápio online');
  await navigateHorizontal(page, 'Divulgação');
  await expect(page.locator('code')).toHaveText(/\/c\/quentinha-caseira$/);
  await expect(page.getByRole('link', { name: 'Abrir cardápio' })).toHaveAttribute('href', /\/c\/quentinha-caseira$/);
  const svgBefore = await page.locator('svg').filter({ has: page.locator('title', { hasText: 'QR Code do cardápio Kôma' }) }).innerHTML();
  await navigateHorizontal(page, 'Loja e aparência');
  publicSlug = undefined;
  await page.reload();
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await navigate(page, 'Cardápio online');
  await navigateHorizontal(page, 'Divulgação');
  try {
    await expect(page.getByText('Buscando o link do cardápio…', { exact: true })).toBeVisible();
    await expect(page.getByText('Sem link para compartilhar', { exact: true })).toHaveCount(0);
  } finally {
    releaseConfig();
  }
  await expect(page.locator('code')).toHaveCount(0);
  await expect(page.getByText('Sem link para compartilhar', { exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Abrir cardápio' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Baixar QR em PNG' })).toHaveCount(0);
  await navigateHorizontal(page, 'Loja e aparência');
  const unavailable = page.getByText('Link público indisponível', { exact: true });
  await expect(unavailable).toBeVisible();
  await expect(page.getByRole('link', { name: 'Ver como cliente' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Ver prévia', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);
  expect(await unavailable.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    return bounds.left >= 0 && bounds.right <= window.innerWidth && element.scrollWidth <= element.clientWidth;
  })).toBe(true);
  if (process.env.KOMA_APPEARANCE_EVIDENCE === 'true') {
    await page.screenshot({ path: testInfo.outputPath('loja-sem-link.png') });
  }
  expect(svgBefore).toBeTruthy();
});

test('Divulgação não fica presa esperando e recupera o link se a resposta atrasar', async ({ page }) => {
  await setup(page, 'light');
  await page.clock.install();
  await page.addInitScript(() => {
    const token = `e2e.${btoa(JSON.stringify({ restaurante_id: 99001 }))}.signature`;
    sessionStorage.setItem('koma_caixa_token', token);
    sessionStorage.setItem('token', token);
  });
  let releaseConfig = () => {};
  const waitForConfig = new Promise<void>(resolve => { releaseConfig = resolve; });
  await page.route(/\/api\/cardapio-digital\/config(?:\?.*)?$/, async route => {
    await waitForConfig;
    await route.fulfill({ json: { ...profile, id: 99001, slug: 'restaurante-e2e' } });
  });
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await navigate(page, 'Cardápio online');
  await navigateHorizontal(page, 'Divulgação');
  try {
    await expect(page.getByText('Buscando o link do cardápio…', { exact: true })).toBeVisible();
    await page.clock.fastForward(12_100);
    await expect(page.getByRole('heading', { name: 'Sem link para compartilhar', exact: true })).toBeVisible();
    await expect(page.getByRole('link', { name: 'Abrir cardápio' })).toHaveCount(0);
  } finally {
    releaseConfig();
  }
  await expect(page.getByRole('link', { name: 'Abrir cardápio' })).toHaveAttribute('href', /\/c\/restaurante-e2e$/);
  await expect(page.getByRole('heading', { name: 'Sem link para compartilhar', exact: true })).toHaveCount(0);
});

test('setup salva identidade na API canônica e retorna apenas após sucesso', async ({ page }) => {
  await setup(page, 'dark');
  await page.route('**/api/onboarding/status', route => route.fulfill({ json: { steps: { profile: true }, onboarding: { releaseState: 'released' } } }));
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_onboarding_setup_mode', '1');
    sessionStorage.setItem('koma_active_tab', 'cardapio_digital');
    sessionStorage.setItem('koma_active_subtab', 'cardapio_perfil');
  });
  let saved: Record<string, unknown> | null = null;
  await page.route('**/api/cardapio-digital/config', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: profile });
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { ...profile, ...saved } });
  });
  await page.goto('/?view=caixa');
  await expect(page.getByRole('heading', { name: 'Dados do restaurante', exact: true })).toBeVisible();
  await page.getByLabel('Nome público do restaurante', { exact: true }).fill('Pizzaria teste');
  await page.getByRole('button', { name: 'Salvar e voltar para implantação' }).click();
  await expect(page).toHaveURL(/\/ativar\?resume=1/);
  expect(saved?.nome).toBe('Pizzaria teste');
});

test('setup mantém horários e erro de save na tela sem voltar nem descartar', async ({ page }) => {
  await setup(page, 'dark');
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_onboarding_setup_mode', '1');
    sessionStorage.setItem('koma_active_tab', 'cardapio_digital');
    sessionStorage.setItem('koma_active_subtab', 'cardapio_pedidos');
  });
  let saves = 0;
  await page.route('**/api/cardapio-digital/config', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: profile });
    saves++;
    return route.fulfill({ status: 500, json: { detail: 'Falha de teste ao salvar' } });
  });
  await page.goto('/?view=caixa');
  await expect(page.getByRole('heading', { name: 'Horários do restaurante' })).toBeVisible();
  await page.getByLabel('Horário', { exact: true }).fill('18:00 - 01:00');
  await page.getByRole('button', { name: 'Salvar e voltar para implantação' }).click();
  await expect(page.getByText('Falha de teste ao salvar')).toBeVisible();
  await expect(page.getByLabel('Horário', { exact: true })).toHaveValue('18:00 - 01:00');
  expect(saves).toBe(1);
  expect(page.url()).not.toContain('/ativar');
});

test('setup exige linhas completas e salva horários agrupados após meia-noite', async ({ page }) => {
  await setup(page, 'dark');
  await page.addInitScript(() => {
    sessionStorage.setItem('koma_onboarding_setup_mode', '1');
    sessionStorage.setItem('koma_active_tab', 'cardapio_digital');
    sessionStorage.setItem('koma_active_subtab', 'cardapio_pedidos');
  });
  let saved: Record<string, unknown> | null = null;
  await page.route('**/api/cardapio-digital/config', async route => {
    if (route.request().method() === 'GET') return route.fulfill({ json: { ...profile, horarios_funcionamento: [] } });
    saved = route.request().postDataJSON();
    return route.fulfill({ json: { ...profile, ...saved } });
  });
  await page.goto('/?view=caixa');
  await page.getByRole('button', { name: 'Adicionar horário' }).click();
  await page.getByRole('button', { name: 'Salvar e voltar para implantação' }).click();
  await expect(page.getByText('Preencha os dias e o horário de cada linha ou remova a linha incompleta.')).toBeVisible();
  expect(saved).toBeNull();
  await page.getByLabel('Dias', { exact: true }).fill('Terça a domingo');
  await page.getByLabel('Horário', { exact: true }).fill('18:00 - 01:00');
  await page.getByRole('button', { name: 'Salvar e voltar para implantação' }).click();
  await expect(page).toHaveURL(/\/ativar\?resume=1/);
  expect(saved?.horarios_funcionamento).toEqual([{ days: 'Terça a domingo', hours: '18:00 - 01:00' }]);
});

test('Estoque e Cardápio online retomam a última aba da sessão sem desviar atalhos', async ({ page }) => {
  await setup(page, 'light');
  await page.goto('/?view=caixa');
  const active = page.locator('.cashier-subnav [aria-current="page"]');
  await expect(active).toBeVisible({ timeout: 15000 });

  await navigate(page, 'Estoque & compras');
  await expect(active).toHaveText('Ingredientes');
  await navigateHorizontal(page, 'Inventário');
  await navigate(page, 'Cardápio online');
  await expect(active).toHaveText('Loja e aparência');
  await navigateHorizontal(page, 'Divulgação');

  await navigate(page, 'Estoque & compras');
  await expect(active).toHaveText('Inventário');
  await expect(page.getByRole('button', { name: 'Novo inventário' })).toBeVisible();
  await navigate(page, 'Cardápio online');
  await expect(active).toHaveText('Divulgação');
  await expect(page.getByRole('heading', { name: 'Link e QR Code' })).toBeVisible();

  for (const label of ['Fornecedores', 'Pagamentos']) {
    const sidebar = page.locator('.cashier-sidebar:visible');
    if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
    const search = sidebar.getByRole('combobox', { name: 'Pesquisar funções do KÔMA' });
    await search.fill(label);
    await search.press('Enter');
    await expect(active).toHaveText(label);
  }
  await navigate(page, 'Estoque & compras');
  await expect(active).toHaveText('Fornecedores');
  await navigate(page, 'Cardápio online');
  await expect(active).toHaveText('Pagamentos');
});

for (const { width, height, theme } of [
  { width: 390, height: 844, theme: 'light' },
  { width: 1366, height: 800, theme: 'dark' },
] as const) {
  test(`Loja e aparência: prévia, cor e publicação isolada em ${width}px`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await openOnlineMenu(page, theme);

    const configWrites: Record<string, unknown>[] = [];
    const assetWrites: string[] = [];
    await page.route('**/api/cardapio-digital/config', async route => {
      if (route.request().method() === 'PUT') configWrites.push(route.request().postDataJSON());
      await route.fulfill({ json: { ...profile, ...configWrites.at(-1) } });
    });
    await page.route('**/api/cardapio-digital/assets/**', async route => {
      assetWrites.push(route.request().method());
      await route.fulfill({ json: {} });
    });
    await expect(page.getByRole('group', { name: 'Famílias de cores' }).getByRole('button')).toHaveCount(9);
    await page.getByRole('button', { name: 'Azuis', exact: true }).click();
    const hex = page.getByRole('textbox', { name: /^Código HEX/ });
    await hex.fill('#zzz');
    await hex.press('Enter');
    await expect(hex).toHaveAttribute('aria-invalid', 'true');
    await hex.fill('#123');
    await hex.press('Enter');
    await expect(hex).toHaveValue('#112233');

    const previewButton = page.getByRole('button', { name: 'Ver prévia', exact: true });
    await previewButton.click();
    const dialog = page.getByRole('dialog', { name: 'Prévia do rascunho' });
    await expect(dialog.getByText(profile.nome, { exact: true })).toBeVisible();
    expect(await dialog.evaluate(element => element.matches(':modal'))).toBe(width < 768);
    const bounds = await dialog.boundingBox();
    expect(bounds?.width).toBe(width < 768 ? width : 340);
    expect(configWrites).toHaveLength(0);
    await page.keyboard.press('Escape');
    await expect(dialog).not.toBeVisible();
    await expect(previewButton).toBeFocused();
    await expectNoHorizontalOverflow(page);

    await page.getByRole('button', { name: /Salvar e publicar/ }).click();
    await expect.poll(() => configWrites.length).toBe(1);
    expect(configWrites[0].cor_primaria).toBe('#112233');
    expect(assetWrites).toEqual([]);
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`Loja e aparência distingue a cor escolhida da família aberta, em tema ${theme}`, async ({ page }, testInfo) => {
    await setup(page, theme);
    const banner = '/koma-appearance-e2e.svg';
    await page.route('**/koma-appearance-e2e.svg', route => route.fulfill({
      contentType: 'image/svg+xml',
      body: '<svg xmlns="http://www.w3.org/2000/svg" width="390" height="200"><path fill="#143e34" d="M0 0h390v200H0z"/><circle fill="#edb065" cx="195" cy="100" r="58"/></svg>',
    }));
    await page.route('**/api/cardapio-digital/config', route => route.fulfill({
      json: { ...profile, cor_primaria: '#123456', banner_url: banner },
    }));
    await page.goto('/?view=caixa');
    await expect(page.locator('.cashier-topbar')).toBeVisible();
    await navigate(page, 'Cardápio online');
    await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
    const current = page.getByLabel('Cor atual');
    await expect(current).toContainText('#123456');
    const families = page.getByRole('group', { name: 'Famílias de cores' });
    const blues = families.getByRole('button', { name: 'Azuis', exact: true });
    await blues.click();
    const color = page.getByRole('region', { name: 'Cor principal do cardápio' });
    if (process.env.KOMA_APPEARANCE_EVIDENCE === 'true') {
      await color.screenshot({ path: testInfo.outputPath('cor-antes-de-escolher.png') });
    }
    await expect(families.getByRole('button', { pressed: true })).toHaveCount(0);
    await expect(blues).toHaveAttribute('aria-expanded', 'true');
    expect(await blues.evaluate(element => {
      const style = getComputedStyle(element);
      return style.borderTopColor === style.color;
    })).toBe(true);
    await expect(page.getByText('Tons · Azuis', { exact: true })).toBeVisible();
    await expect(current).toContainText('#123456');
    await expect(page.getByRole('radio', { checked: true })).toHaveCount(0);
    await page.getByRole('radio', { name: /Azuis, tom 3/ }).focus();
    await page.keyboard.press('Space');
    await expect(page.getByRole('radio', { name: /Azuis, tom 3/, checked: true })).toBeAttached();
    await expect(current).toContainText('#2563eb');
    await expect(page.getByRole('textbox', { name: 'WhatsApp', exact: true })).toHaveAttribute('inputmode', 'tel');

    await page.getByRole('button', { name: 'Ver prévia', exact: true }).click();
    const dialog = page.getByRole('dialog', { name: 'Prévia do rascunho' });
    const cover = dialog.getByRole('img', { name: 'Capa do restaurante' });
    await cover.scrollIntoViewIfNeeded();
    await expect.poll(() => cover.evaluate(element => (element as HTMLImageElement).naturalWidth)).toBe(390);
    await expect(cover).toHaveCSS('object-fit', 'cover');
    expect(await cover.evaluate(element => element.clientWidth / element.clientHeight)).toBeCloseTo(390 / 132, 1);
    await expect(dialog.getByText('O recorte da capa varia conforme a tela.', { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
    if (process.env.KOMA_APPEARANCE_EVIDENCE === 'true') {
      await dialog.screenshot({ path: testInfo.outputPath('previa-da-capa.png') });
    }
  });
}

for (const theme of ['light', 'dark'] as const) {
  test(`Loja e aparência mantém nomes das cores visíveis e campos alinhados no tema ${theme}`, async ({ page }, testInfo) => {
    await openOnlineMenu(page, theme);
    const fields = ['Nome público do restaurante', 'Slogan / frase curta', 'WhatsApp', 'Endereço físico']
      .map(name => page.getByRole('textbox', { name, exact: true }));
    const identity = fields[0].locator('xpath=ancestor::section[1]');
    for (const field of fields) await expect(field).toBeVisible();
    // Measure all four during the same frame, not across the entrance animation.
    const [name, slogan, phone, address] = await identity.locator('input').evaluateAll(inputs =>
      inputs.map(input => {
        const { x, width } = input.getBoundingClientRect();
        return { x, width };
      }),
    );
    expect(name && slogan && phone && address).toBeTruthy();

    const families = page.getByRole('group', { name: 'Famílias de cores' });
    await expect(families.getByRole('button')).toHaveCount(9);
    const familyBounds = await families.boundingBox();
    if (testInfo.project.name === 'mobile-390') expect(familyBounds?.height).toBeLessThanOrEqual(160);
    if (process.env.KOMA_APPEARANCE_EVIDENCE === 'true') {
      await identity.screenshot({ path: testInfo.outputPath('campos-identidade.png'), animations: 'disabled' });
      await families.screenshot({ path: testInfo.outputPath('familias-fechadas.png') });
      await testInfo.attach('dimensões', {
        body: JSON.stringify({ phone, name, address, familyBounds }, null, 2),
        contentType: 'application/json',
      });
    }
    const labels = ['Verdes', 'Azuis', 'Roxos', 'Rosas', 'Vermelhos', 'Laranjas', 'Amarelos', 'Verdes azulados', 'Neutros'];
    for (const label of labels) {
      const button = families.getByRole('button', { name: label, exact: true });
      await expect(button.getByText(label, { exact: true })).toBeVisible();
      await expect(button).toHaveAttribute('aria-expanded', 'false');
      const bounds = await button.boundingBox();
      expect(bounds?.width).toBeGreaterThanOrEqual(44);
      expect(bounds?.height).toBeGreaterThanOrEqual(44);
    }
    for (const neighbor of [name, slogan, address]) {
      expect(Math.abs(phone.x - neighbor.x)).toBeLessThanOrEqual(1);
      expect(Math.abs(phone.width - neighbor.width)).toBeLessThanOrEqual(1);
    }
    const greens = families.getByRole('button', { name: 'Verdes', exact: true });
    const blues = families.getByRole('button', { name: 'Azuis', exact: true });
    await greens.focus();
    await page.keyboard.press('Tab');
    await expect(blues).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(blues).toHaveAttribute('aria-expanded', 'true');
    await expect(page.getByText('Tons · Azuis', { exact: true })).toBeVisible();
    await expectNoHorizontalOverflow(page);
  });
}

const draftPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAD0lEQVR4nGNg2DEFhCAUACIOBTF32VL+AAAAAElFTkSuQmCC', 'base64');

async function openDraftStore(page: Page, theme: 'dark' | 'light', primaryColor = '#00b894') {
  await setup(page, theme);
  let published = { ...profile, cor_primaria: primaryColor, logo_url: '/old-logo.svg', banner_url: '/old-banner.svg' };
  await page.route('**/*-logo.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#00b894"/></svg>' }));
  await page.route('**/*-banner.svg', route => route.fulfill({ contentType: 'image/svg+xml',
    body: '<svg xmlns="http://www.w3.org/2000/svg" width="320" height="120"><rect width="320" height="120" fill="#00b894"/></svg>' }));
  let immediateWrites = 0;
  await page.route('**/api/cardapio-digital/assets/*', route => { immediateWrites++; return route.fulfill({ status: 500 }); });
  await page.route('**/api/cardapio-digital/config', route => route.fulfill({ json: published }));
  await page.goto('/?view=caixa');
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await navigate(page, 'Cardápio online');
  return {
    read: () => published,
    save: (value: Partial<typeof published>) => { published = { ...published, ...value }; },
    immediateWrites: () => immediateWrites,
  };
}

async function selectBothDraftImages(page: Page) {
  const inputs = page.locator('.online-menu-editor input[type="file"]');
  await inputs.nth(0).setInputFiles({ name: 'logo.png', mimeType: 'image/png', buffer: draftPng });
  await expect(page.getByRole('button', { name: 'Remover logotipo' })).toBeEnabled();
  await inputs.nth(1).setInputFiles({ name: 'capa.png', mimeType: 'image/png', buffer: draftPng });
  await expect(page.getByRole('button', { name: 'Remover banner' })).toBeEnabled();
  await expect(page.getByRole('status').filter({ hasText: 'Imagem no rascunho' })).toHaveCount(2);
  for (const label of ['Logotipo do restaurante', 'Banner / capa']) {
    const image = page.getByRole('img', { name: label, exact: true });
    await expect(image).toHaveAttribute('src', /^blob:/);
    await expect.poll(() => image.evaluate(node => (node as HTMLImageElement).naturalWidth)).toBeGreaterThan(0);
  }
}

for (const theme of ['light', 'dark'] as const) {
  test(`Loja publica imagens e perfil juntos, preserva abandono e falha em ${theme}`, async ({ page }) => {
    const server = await openDraftStore(page, theme);
    const initial = { ...server.read() };
    let publications = 0;
    await page.route('**/api/cardapio-digital/publish', route => {
      publications++;
      const body = route.request().postDataBuffer()!.toString('latin1');
      expect(route.request().headers()['content-type']).toContain('multipart/form-data; boundary=');
      expect(body).toContain('name="logo"; filename=');
      expect(body).toContain('name="banner"; filename=');
      const config = JSON.parse(body.match(/name="config"\r\n\r\n([^\r]+)/)![1]);
      expect(config.original.nome).toBe(initial.nome);
      expect(config.original.logo_url).toBe(initial.logo_url);
      expect(config.nome).toBe('Loja em rascunho');
      if (publications === 1) return route.fulfill({ status: 502, json: { detail: 'Imagem indisponível. Tente novamente.' } });
      server.save({ nome: config.nome, logo_url: '/new-logo.svg', banner_url: '/new-banner.svg' });
      return route.fulfill({ json: server.read() });
    });
    const name = page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true });
    await name.fill('Rascunho abandonado');
    await selectBothDraftImages(page);
    expect(server.read()).toEqual(initial);
    expect(server.immediateWrites()).toBe(0);
    expect(publications).toBe(0);
    await page.reload();
    await expect(page.locator('.cashier-topbar')).toBeVisible();
    await navigate(page, 'Cardápio online');
    await expect(name).toHaveValue(initial.nome);
    expect(server.read()).toEqual(initial);
    await name.fill('Loja em rascunho');
    await selectBothDraftImages(page);
    const save = page.getByRole('button', { name: 'Salvar e publicar', exact: true });
    await save.click();
    await expect(page.getByRole('alert').filter({ hasText: 'Imagem indisponível. Tente novamente.' })).toBeVisible();
    await expect(name).toHaveValue('Loja em rascunho');
    expect(server.read()).toEqual(initial);
    await expect(page.getByRole('status').filter({ hasText: 'Imagem no rascunho' })).toHaveCount(2);
    await save.click();
    await expect(page.getByText('Cardápio atualizado e publicado.', { exact: true })).toBeVisible();
    expect(publications).toBe(2);
    expect(server.immediateWrites()).toBe(0);
    expect(server.read().logo_url).toBe('/new-logo.svg');
    expect(server.read().banner_url).toBe('/new-banner.svg');
    await expectNoHorizontalOverflow(page);
  });

  test(`Loja protege remoção e preserva edição concorrente em ${theme}`, async ({ page }) => {
    const server = await openDraftStore(page, theme);
    let writes = 0;
    await page.route('**/api/cardapio-digital/publish', route => {
      writes++;
      const body = route.request().postDataBuffer()!.toString('latin1');
      expect(body).toContain('name="remove_logo"');
      expect(body).not.toContain('name="banner"; filename=');
      server.save({ logo_url: '' });
      return route.fulfill({ json: server.read() });
    });
    const remove = page.getByRole('button', { name: 'Remover logotipo', exact: true });
    await remove.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Cancelar', exact: true }).click();
    await expect(remove).toBeFocused();
    expect(writes).toBe(0);
    expect(server.read().logo_url).toBe('/old-logo.svg');
    await remove.click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Remover do rascunho', exact: true }).click();
    await expect(remove).toHaveCount(0);
    expect(server.read().logo_url).toBe('/old-logo.svg');
    await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
    await expect(page.getByText('Cardápio atualizado e publicado.', { exact: true })).toBeVisible();
    expect(writes).toBe(1);
    expect(server.read().banner_url).toBe('/old-banner.svg');

    const name = page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true });
    await name.fill('Edição antiga local');
    server.save({ nome: 'Nome salvo no outro acesso' });
    await page.route('**/api/cardapio-digital/config', route => {
      if (route.request().method() === 'PUT') {
        expect(route.request().postDataJSON().original.nome).toBe(profile.nome);
        return route.fulfill({ status: 409, json: { detail: 'A loja mudou em outro acesso. Recarregue e confira as alterações antes de publicar.' } });
      }
      return route.fulfill({ json: server.read() });
    });
    await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'A loja mudou em outro acesso.' })).toBeVisible();
    await expect(name).toHaveValue('Edição antiga local');
    expect(server.read().nome).toBe('Nome salvo no outro acesso');
    await page.getByRole('button', { name: 'Descartar rascunho', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Descartar', exact: true }).click();
    await expect(name).toHaveValue('Nome salvo no outro acesso');
    expect(server.immediateWrites()).toBe(0);
    await expectNoHorizontalOverflow(page);
  });
}


for (const theme of ['light', 'dark'] as const) {
  test(`Loja reconcilia resposta perdida sem sobrescrever publicação em ${theme}`, async ({ page }) => {
    const server = await openDraftStore(page, theme);
    let attempts = 0;
    await page.route('**/api/cardapio-digital/config', route => {
      if (route.request().method() === 'PUT') {
        attempts++;
        if (attempts === 1) {
          server.save({ nome: route.request().postDataJSON().nome });
          return route.abort('failed');
        }
        return route.fulfill({ status: 409, json: { detail: 'A loja mudou em outro acesso. Recarregue e confira as alterações antes de publicar.' } });
      }
      return route.fulfill({ json: server.read() });
    });
    const name = page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true });
    await name.fill('Nome confirmado no servidor');
    const save = page.getByRole('button', { name: 'Salvar e publicar', exact: true });
    await save.click();
    await expect(page.getByRole('alert')).toBeVisible();
    expect(server.read().nome).toBe('Nome confirmado no servidor');
    await expect(name).toHaveValue('Nome confirmado no servidor');
    await save.click();
    await expect(page.getByRole('alert').filter({ hasText: 'A loja mudou em outro acesso.' })).toBeVisible();
    expect(attempts).toBe(2);
    await page.getByRole('button', { name: 'Descartar rascunho', exact: true }).click();
    await page.getByRole('alertdialog').getByRole('button', { name: 'Descartar', exact: true }).click();
    await expect(name).toHaveValue('Nome confirmado no servidor');
    await expect(save).toHaveCount(0);
    expect(server.immediateWrites()).toBe(0);
  });
}

test('Loja preserva a cor legada ao editar apenas o perfil', async ({ page }) => {
  const server = await openDraftStore(page, 'light', 'legacy-custom');
  await page.route('**/api/cardapio-digital/config', route => {
    if (route.request().method() === 'PUT') {
      const payload = route.request().postDataJSON();
      expect(payload).not.toHaveProperty('cor_primaria');
      expect(payload.original.cor_primaria).toBe('legacy-custom');
      server.save({ nome: payload.nome });
    }
    return route.fulfill({ json: server.read() });
  });
  await page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true }).fill('Perfil revisto');
  await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
  await expect(page.getByText('Cardápio atualizado e publicado.', { exact: true })).toBeVisible();
  expect(server.read().cor_primaria).toBe('legacy-custom');
  expect(server.read().nome).toBe('Perfil revisto');
});

test('Loja mantém imagens legadas no rascunho e em duas edições consecutivas', async ({ page }) => {
  const server = await openDraftStore(page, 'light');
  const path = '2/logo/legacy-logo.svg';
  const published = () => ({ ...server.read(), logo_url: path });
  const mutationResponse = () => ({ ...server.read(), logo_url: null, cardapio_logo_path: path });
  let saves = 0;
  await page.route('**/api/cardapio-digital/config', route => {
    if (route.request().method() !== 'PUT') return route.fulfill({ json: published() });
    const body = route.request().postDataJSON();
    if (saves) expect(body.original.logo_url).toBe(path);
    expect(Object.keys(body).sort()).toEqual(['nome', 'original']);
    server.save({ nome: body.nome });
    saves++;
    return route.fulfill({ json: mutationResponse() });
  });
  const name = page.getByRole('textbox', { name: 'Nome público do restaurante', exact: true });
  const logo = page.getByRole('img', { name: 'Logotipo do restaurante', exact: true });
  for (const value of ['Primeira edição', 'Segunda edição']) {
    await name.fill(value);
    await page.getByRole('button', { name: 'Salvar e publicar', exact: true }).click();
    await expect(name).toHaveValue(value);
    await expect(logo).toHaveAttribute('src', path);
    await expect(page.getByRole('button', { name: 'Salvar e publicar', exact: true })).toHaveCount(0);
  }
  expect(saves).toBe(2);
  expect(server.immediateWrites()).toBe(0);
});
