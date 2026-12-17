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

test('implantação usa o slug salvo no link, na abertura e no QR de divulgação', async ({ page }) => {
  await setup(page, 'dark');
  await page.route('**/api/cardapio-digital/config?restaurante_id=*', route => route.fulfill({
    json: { ...profile, slug: 'quentinha-caseira' },
  }));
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
  await page.route('**/api/cardapio-digital/config?restaurante_id=*', route => route.fulfill({ json: profile }));
  await page.reload();
  await expect(page.locator('.cashier-topbar')).toBeVisible();
  await navigate(page, 'Cardápio online');
  await navigateHorizontal(page, 'Divulgação');
  await expect(page.locator('code')).toHaveCount(0);
  await expect(page.getByText(/Não foi possível resolver a URL pública deste restaurante/)).toBeVisible();
  expect(svgBefore).toBeTruthy();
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
