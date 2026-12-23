import { expect, Page, test } from '@playwright/test';

const API_ORIGIN = 'http://127.0.0.1:8000';

const publicMenuPayload = {
  restaurante: {
    id: 2,
    nome: 'Pizzeria Bella Italia',
    slug: 'bella-italia',
    logo_url: '',
    banner_url: '',
    subtitulo: 'Pizza artesanal no forno a lenha',
    sobre_nos: 'Pizzas artesanais preparadas na hora.',
    endereco: 'Av. Principal, 100 - Centro',
    google_maps_url: '',
    status_override: 'Forçado Aberto',
    aceitando_pedidos: true,
    delivery_ativo: true,
    pagamento_online_ativo: false,
    formas_pagamento_aceitas: ['Dinheiro', 'Cartão de crédito'],
  },
  categorias: [
    { id: 10, nome: 'Destaques' },
    { id: 20, nome: 'Bebidas' },
  ],
  produtos: [
    {
      id: 101,
      nome: 'Pizza Margherita Especial',
      descricao: 'Molho San Marzano, muçarela de búfala fresca e manjericão.',
      preco: 48,
      imagem_url: '',
      imagens_galeria: [],
      categoria_id: 10,
      grupos_modificadores: [
        {
          id: 'borda',
          nome: 'Borda',
          min_selecoes: 1,
          max_selecoes: 1,
          tipo: 'obrigatorio',
          opcoes: [
            {
              id: 'borda-catupiry',
              nome: 'Catupiry',
              preco_adicional: 5,
              ativo: true,
            },
          ],
        },
      ],
    },
    {
      id: 201,
      nome: 'Vinho Tinto Sangiovese (Taça)',
      descricao: 'Taça de vinho tinto seco da Toscana.',
      preco: 24,
      imagem_url: '',
      imagens_galeria: [],
      categoria_id: 20,
      grupos_modificadores: [],
    },
  ],
};

async function mockCardapio(page: Page) {
  await page.route(`${API_ORIGIN}/**`, async (route) => {
    const request = route.request();
    const { pathname } = new URL(request.url());

    if (pathname === '/api/cardapio-digital/public') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify(publicMenuPayload),
      });
      return;
    }

    if (pathname === '/api/cardapio-digital/populares') {
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          produtos: [{ produto_id: '101', escolhas: 7 }],
        }),
      });
      return;
    }

    await route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({}),
    });
  });
}

async function modalSnapshot(page: Page, expectedProduct: string) {
  const modal = page.locator('#product-details-modal');
  await expect(modal).toBeVisible();
  await expect(page.locator('#modal-product-name')).toHaveText(expectedProduct);
  return (await modal.innerText()).replace(/\s+/g, ' ').trim();
}

async function closeProductModal(page: Page) {
  await page.getByRole('button', { name: 'Fechar detalhes do produto' }).click();
  await expect(page.locator('#product-details-modal')).toHaveCount(0);
}

test('Mais escolhidos e Destaques abrem exatamente o mesmo modal canônico do card tradicional', async ({ page }) => {
  await mockCardapio(page);
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');

  const traditionalCard = page.locator('#product-card-101');
  const traditionalTrigger = traditionalCard.getByRole('button', {
    name: /Pizza Margherita Especial.*ver detalhes/,
  });

  await traditionalTrigger.click();
  const traditionalSnapshot = await modalSnapshot(page, 'Pizza Margherita Especial');
  await expect(page.locator('#product-details-modal')).toContainText('Borda');
  await expect(page.locator('#product-details-modal')).toContainText('Catupiry');
  await expect(page.locator('#product-details-modal')).toContainText(/R\$\s*5,00/);
  await closeProductModal(page);

  const popular = page.locator('#popular-products-home');
  await expect(popular).toBeVisible();
  await popular.getByRole('listitem', { name: 'Abrir Pizza Margherita Especial' }).click();
  const popularSnapshot = await modalSnapshot(page, 'Pizza Margherita Especial');
  expect(popularSnapshot).toBe(traditionalSnapshot);
  await closeProductModal(page);

  const hero = page.locator('#koma-art-hero-showcase');
  await expect(hero).toBeVisible();
  await hero.getByRole('button', { name: 'Ver Pizza Margherita Especial' }).click();
  const highlightSnapshot = await modalSnapshot(page, 'Pizza Margherita Especial');
  expect(highlightSnapshot).toBe(traditionalSnapshot);
});

test('Complete seu pedido abre o mesmo modal canônico do produto recomendado', async ({ page }) => {
  await mockCardapio(page);
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');

  const traditionalCard = page.locator('#product-card-201');
  await traditionalCard.getByRole('button', {
    name: /Vinho Tinto Sangiovese \(Taça\).*ver detalhes/,
  }).click();
  const traditionalSnapshot = await modalSnapshot(page, 'Vinho Tinto Sangiovese (Taça)');
  await closeProductModal(page);

  await page.locator('#product-card-201 button.km-product-card__hitbox').click();
  const catalogSnapshot = await modalSnapshot(page, 'Vinho Tinto Sangiovese (Taça)');
  expect(catalogSnapshot).toBe(traditionalSnapshot);
});

for (const mode of ['tipos', 'porcoes'] as const) {
test(`marmita grande respeita contagem por ${mode} e limita a duas escolhas`, async ({ page }) => {
  await mockCardapio(page);
  await page.route('**/api/cardapio-digital/public?**', route => route.fulfill({ json: {
    ...publicMenuPayload,
    produtos: [{ ...publicMenuPayload.produtos[0], nome: 'Marmita grande', grupos_modificadores: [{
      id: 'proteins', nome: 'Proteínas', min_selecoes: 2, max_selecoes: 2, tipo: 'obrigatorio', modo_selecao: mode,
      opcoes: ['Frango', 'Carne', 'Peixe'].map((nome, index) => ({ id: `protein-${index}`, nome, ativo: true, preco_adicional: 0 })),
    }] }],
  } }));
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');
  await page.locator('#product-card-101').getByRole('button', { name: /Marmita grande.*ver detalhes/ }).click();
  const modal = page.locator('#product-details-modal');
  await modal.getByRole(mode === 'tipos' ? 'checkbox' : 'button', { name: mode === 'tipos' ? 'Selecionar Frango' : 'Adicionar uma unidade de Frango', exact: true }).click();
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(modal.getByText('Confira as escolhas em Proteínas (falta 1) antes de adicionar.', { exact: true })).toBeVisible();
  if (mode === 'tipos') await expect(modal.getByRole('checkbox', { name: 'Selecionar Frango', exact: true })).toBeChecked();
  await modal.getByRole(mode === 'tipos' ? 'checkbox' : 'button', { name: mode === 'tipos' ? 'Selecionar Carne' : 'Adicionar uma unidade de Frango', exact: true }).click();
  await expect(modal.getByRole(mode === 'tipos' ? 'checkbox' : 'button', { name: mode === 'tipos' ? 'Selecionar Peixe' : 'Adicionar uma unidade de Peixe', exact: true })).toBeDisabled();
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(modal).toHaveCount(0);
});

}


test('editar montagem preserva quantidade e contato; cancelar não altera a sacola', async ({ page }) => {
  await mockCardapio(page);
  await page.route('**/api/cardapio-digital/public?**', route => route.fulfill({ json: {
    ...publicMenuPayload,
    produtos: [{ ...publicMenuPayload.produtos[0], nome: 'Quentinha G', marmitaria: true,
      grupos_modificadores: [{ id: 'proteins', nome: 'Proteínas', min_selecoes: 0, max_selecoes: 2,
        modo_selecao: 'porcoes', tipo: 'opcional', opcoes: [
          { id: 'chicken', nome: 'Frango', ativo: true, preco_adicional: 0 },
          { id: 'egg', nome: 'Ovo', ativo: true, preco_adicional: 2 },
        ] }],
    }],
  } }));
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');
  await page.locator('#product-card-101').getByRole('button', { name: /ver detalhes/ }).click();
  const modal = page.locator('#product-details-modal');
  await modal.getByRole('button', { name: 'Adicionar uma unidade de Frango', exact: true }).click();
  await modal.locator('#btn-qty-plus').click();
  await modal.locator('#btn-qty-plus').click();
  await expect(modal.locator('#btn-add-to-cart-action')).toHaveAccessibleName(/Adicionar 3 × Quentinha G/);
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(modal).toHaveCount(0);
  if (!await page.locator('#cart-drawer-container').isVisible()) await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  const cart = page.locator('#cart-drawer-container');
  await cart.getByRole('button', { name: 'Contato', exact: true }).click();
  await cart.locator('#input-guest-name').fill('Cliente local');
  await cart.getByRole('button', { name: 'Itens', exact: true }).click();
  await cart.getByRole('button', { name: 'Editar montagem de Quentinha G', exact: true }).click();
  await expect(modal.locator('#btn-add-to-cart-action')).toHaveAccessibleName(/Salvar 3 × Quentinha G/);
  await modal.getByRole('button', { name: 'Adicionar uma unidade de Ovo', exact: true }).click();
  await modal.getByRole('button', { name: 'Fechar detalhes do produto' }).click();
  await expect(cart.locator('#cart-items')).not.toContainText('Ovo');
  await expect(cart.locator('#input-guest-name')).toHaveValue('Cliente local');
  await cart.getByRole('button', { name: 'Editar montagem de Quentinha G', exact: true }).click();
  await modal.getByRole('button', { name: 'Adicionar uma unidade de Ovo', exact: true }).click();
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(cart.locator('#cart-items')).toContainText('3× Quentinha G');
  await expect(cart.locator('#cart-items')).toContainText('PROTEÍNAS: Frango, Ovo');
  await expect(cart.locator('#cart-items')).toContainText(/R\$\s*150,00/);
  await expect(cart.locator('#input-guest-name')).toHaveValue('Cliente local');
  await expect(cart.locator('[id^="cart-item-"]')).toHaveCount(1);
  await cart.locator('#btn-confirm-order').click();
  await cart.locator('#input-guest-phone').fill('85999999999');
  await expect(cart.locator('#cart-identification-content')).toBeVisible();
  await cart.locator('#btn-confirm-order').click();
  await expect(cart.locator('#cart-receive-methods-content')).toBeVisible();
  await expect(cart.locator('#cart-items-content')).toBeHidden();
  await cart.getByRole('button', { name: /Retirada/ }).click();
  await cart.locator('#btn-confirm-order').click();
  await expect(cart.locator('#cart-payment-methods-content')).toBeVisible();
  await cart.getByRole('button', { name: 'Dinheiro', exact: true }).click();
  await cart.getByRole('button', { name: 'Itens', exact: true }).click();
  await expect(cart.locator('#input-guest-name')).toHaveValue('Cliente local');
  await cart.locator('#cart-items').evaluate(element => element.scrollIntoView({ block: 'start', behavior: 'instant' }));
});

test('montar outra diferente começa em uma unidade e mantém a montagem original', async ({ page }) => {
  await mockCardapio(page);
  await page.route('**/api/cardapio-digital/public?**', route => route.fulfill({ json: {
    ...publicMenuPayload,
    produtos: [{ ...publicMenuPayload.produtos[0], nome: 'Quentinha P', marmitaria: true,
      grupos_modificadores: [{ id: 'proteins', nome: 'Proteínas', min_selecoes: 1, max_selecoes: 1,
        modo_selecao: 'tipos', tipo: 'obrigatorio', opcoes: [
          { id: 'chicken', nome: 'Frango', ativo: true, preco_adicional: 0 },
          { id: 'beef', nome: 'Carne', ativo: true, preco_adicional: 0 },
        ] }],
    }],
  } }));
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');
  await page.locator('#product-card-101').getByRole('button', { name: /ver detalhes/ }).click();
  const modal = page.locator('#product-details-modal');
  await modal.getByRole('checkbox', { name: 'Selecionar Frango', exact: true }).check();
  await modal.locator('#btn-qty-plus').click();
  await modal.locator('#btn-add-to-cart-action').click();
  if (!await page.locator('#cart-drawer-container').isVisible()) await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  const cart = page.locator('#cart-drawer-container');
  await cart.getByRole('button', { name: 'Itens', exact: true }).click();
  await cart.getByRole('button', { name: 'Montar outra diferente de Quentinha P', exact: true }).click();
  await expect(modal.locator('#btn-add-to-cart-action')).toHaveAccessibleName(/Adicionar 1 × Quentinha P/);
  await expect(modal.getByRole('checkbox', { name: 'Selecionar Frango', exact: true })).not.toBeChecked();
  await modal.getByRole('checkbox', { name: 'Selecionar Carne', exact: true }).check();
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(cart.locator('[id^="cart-item-"]')).toHaveCount(2);
  await expect(cart.locator('#cart-items')).toContainText('2× Quentinha P');
  await expect(cart.locator('#cart-items')).toContainText('1× Quentinha P');
  await expect(cart.locator('#cart-items')).toContainText('PROTEÍNAS: Frango');
  await expect(cart.locator('#cart-items')).toContainText('PROTEÍNAS: Carne');
});


test('Destaques prioriza ranking real sem reconsultar ao navegar nas categorias', async ({ page }) => {
  await mockCardapio(page);
  let rankingRequests = 0;
  await page.route(`${API_ORIGIN}/api/cardapio-digital/populares?**`, async route => {
    rankingRequests += 1;
    await route.fulfill({ json: { produtos: [
      { produto_id: '201', escolhas: 12 },
      { produto_id: '101', escolhas: 7 },
      { produto_id: 'produto-removido', escolhas: 3 },
    ] } });
  });
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');
  const popular = page.locator('#popular-products-home');
  await expect(popular.getByRole('listitem')).toHaveCount(2);
  await expect(popular.getByRole('listitem').first()).toHaveAttribute('aria-label', 'Abrir Vinho Tinto Sangiovese (Taça)');
  await expect(page.locator('#brand-banner-hero')).toHaveCount(0);
  expect(await popular.evaluate(el => el.getBoundingClientRect().top < document.querySelector('#catalog-feed')!.getBoundingClientRect().top)).toBe(true);
  const initialRankingRequests = rankingRequests;
  const navigation = page.getByRole('navigation', { name: 'Categorias do cardápio' });
  await expect(navigation.getByRole('button').first()).toHaveText('Início');
  await navigation.getByRole('button', { name: 'Bebidas', exact: true }).click();
  await navigation.getByRole('button', { name: 'Início', exact: true }).click();
  await expect(navigation.getByRole('button', { name: 'Início', exact: true })).toHaveAttribute('aria-current', 'true');
  expect(rankingRequests).toBe(initialRankingRequests);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
});


test('quentinha em celular mantém modal e rodapé no viewport e aceita toques rápidos', async ({ page }, testInfo) => {
  test.skip(!testInfo.project.name.startsWith('mobile'), 'Validação da geometria mobile');

  await mockCardapio(page);
  await page.route('**/api/cardapio-digital/public?**', route => route.fulfill({ json: {
    ...publicMenuPayload,
    produtos: [{
      ...publicMenuPayload.produtos[0],
      nome: 'Quentinha G',
      preco: 14,
      marmitaria: true,
      grupos_modificadores: [
        {
          id: 'proteins', nome: 'Proteínas', min_selecoes: 2, max_selecoes: 2,
          tipo: 'obrigatorio', modo_selecao: 'porcoes',
          opcoes: ['Filé de frango acebolado', 'Carne', 'Ovo', 'Porco'].map((nome, i) => ({
            id: 'protein-' + i, nome, ativo: true, preco_adicional: 0,
          })),
        },
        {
          id: 'garnishes', nome: 'Guarnições', min_selecoes: 4, max_selecoes: 4,
          tipo: 'obrigatorio', modo_selecao: 'porcoes',
          opcoes: ['Arroz', 'Feijão', 'Macarrão', 'Farofa'].map((nome, i) => ({
            id: 'garnish-' + i, nome, ativo: true, preco_adicional: 0,
          })),
        },
      ],
    }],
  } }));

  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');
  await page.locator('#product-card-101').getByRole('button', { name: /Quentinha G.*ver detalhes/ }).click();
  const modal = page.locator('#product-details-modal');
  const dialog = modal.getByRole('dialog', { name: 'Quentinha G' });
  const footer = modal.getByTestId('product-modal-footer');
  await expect(dialog).toBeVisible();
  await expect(footer.getByRole('button', { name: /Adicionar 1 × Quentinha G/ })).toBeVisible();
  // A geometria final só é aferida após a animação de entrada terminar.
  await dialog.evaluate(async (element) => {
    await Promise.all(element.getAnimations().map(animation => animation.finished.catch(() => undefined)));
  });

  const geometry = await modal.evaluate((overlay) => {
    const dialog = overlay.querySelector('[role="dialog"]')!;
    const dialogRect = dialog.getBoundingClientRect();
    const footerRect = overlay.querySelector('[data-testid="product-modal-footer"]')!.getBoundingClientRect();
    const contentRect = overlay.querySelector('[data-testid="product-modal-scroll"]')!.getBoundingClientRect();
    const bottomPoint = document.elementFromPoint(window.innerWidth / 2, window.innerHeight - 2);
    return {
      mountedOnBody: overlay.parentElement === document.body,
      // O último pixel útil precisa continuar dentro do modal e não revelar o cardápio.
      bottomCovered: bottomPoint === dialog || dialog.contains(bottomPoint),
      top: dialogRect.top, bottom: dialogRect.bottom, footerBottom: footerRect.bottom,
      contentHeight: contentRect.height, viewportHeight: window.innerHeight,
      viewportWidth: window.innerWidth, dialogRight: dialogRect.right,
    };
  });
  expect(geometry.mountedOnBody).toBe(true);
  expect(geometry.bottomCovered).toBe(true);
  expect(geometry.top).toBeGreaterThanOrEqual(-1);
  expect(geometry.bottom).toBeGreaterThanOrEqual(geometry.viewportHeight - 2);
  expect(geometry.bottom).toBeLessThanOrEqual(geometry.viewportHeight + 2);
  expect(geometry.footerBottom).toBeGreaterThanOrEqual(geometry.viewportHeight - 2);
  expect(geometry.footerBottom).toBeLessThanOrEqual(geometry.viewportHeight + 2);
  expect(geometry.contentHeight).toBeGreaterThan(100);
  expect(geometry.dialogRight).toBeLessThanOrEqual(geometry.viewportWidth + 2);

  const plus = modal.getByRole('button', { name: 'Adicionar uma unidade de Filé de frango acebolado' });
  // Os dois cliques ocorrem antes de um render: a atualização deve ser funcional.
  await plus.evaluate((button) => {
    (button as HTMLButtonElement).click();
    (button as HTMLButtonElement).click();
  });
  await expect(modal.getByLabel('2 unidade(s) de Filé de frango acebolado')).toBeVisible();
  await expect(plus).toBeDisabled();

  await modal.getByRole('button', { name: 'Adicionar uma unidade de Arroz' }).click();
  await modal.getByRole('button', { name: 'Adicionar uma unidade de Arroz' }).click();
  await modal.getByRole('button', { name: 'Adicionar uma unidade de Feijão' }).click();
  await modal.getByRole('button', { name: 'Adicionar uma unidade de Feijão' }).click();
  await expect(footer.getByRole('button', { name: /Adicionar 1 × Quentinha G/ })).toBeVisible();
  await footer.locator('#btn-add-to-cart-action').click();
  await expect(modal).toHaveCount(0);
});


test('Voltar do Android fecha modal de produto e sacola sem sair do cardápio', async ({ page }) => {
  await mockCardapio(page);
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');
  const menuUrl = page.url();

  await page.locator('#product-card-101').getByRole('button', { name: /ver detalhes/ }).click();
  const modal = page.locator('#product-details-modal');
  await expect(modal).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(history.state?.__komaPublicMenuOverlay))).toBe(true);

  await page.goBack();
  await expect(modal).toHaveCount(0);
  expect(page.url()).toBe(menuUrl);
  await expect(page.locator('#catalog-feed')).toBeVisible();

  await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  const cart = page.locator('#cart-drawer-container');
  await expect(cart).toBeVisible();
  await expect.poll(() => page.evaluate(() => Boolean(history.state?.__komaPublicMenuOverlay))).toBe(true);

  await page.goBack();
  await expect(cart).not.toBeVisible();
  expect(page.url()).toBe(menuUrl);

  // O fechamento pelo X também deve consumir a entrada artificial.
  await page.locator('#product-card-101').getByRole('button', { name: /ver detalhes/ }).click();
  await modal.getByRole('button', { name: 'Fechar detalhes do produto' }).click();
  await expect(modal).toHaveCount(0);
  await expect.poll(() => page.evaluate(() => !history.state?.__komaPublicMenuOverlay)).toBe(true);
});

test('Voltar da edição da quentinha preserva a sacola e depois fecha a sacola', async ({ page }) => {
  await mockCardapio(page);
  await page.route('**/api/cardapio-digital/public?**', route => route.fulfill({ json: {
    ...publicMenuPayload,
    produtos: [{ ...publicMenuPayload.produtos[0], nome: 'Quentinha G', marmitaria: true,
      grupos_modificadores: [{
        id: 'proteins', nome: 'Proteínas', min_selecoes: 0, max_selecoes: 2,
        modo_selecao: 'porcoes', tipo: 'opcional',
        opcoes: [{ id: 'chicken', nome: 'Frango', ativo: true, preco_adicional: 0 }],
      }],
    }],
  } }));
  await page.goto('/cardapio?restaurante_id=2&vitrine=editorial');
  const menuUrl = page.url();
  const modal = page.locator('#product-details-modal');
  await page.locator('#product-card-101').getByRole('button', { name: /ver detalhes/ }).click();
  await modal.locator('#btn-add-to-cart-action').click();
  await expect(modal).toHaveCount(0);

  const cart = page.locator('#cart-drawer-container');
  if (!await cart.isVisible()) await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  await expect(cart).toBeVisible();
  await cart.getByRole('button', { name: 'Editar montagem de Quentinha G', exact: true }).click();
  await expect(modal).toBeVisible();

  await page.goBack();
  await expect(modal).toHaveCount(0);
  await expect(cart).toBeVisible();
  await expect(cart.locator('#cart-items')).toContainText('Quentinha G');
  expect(page.url()).toBe(menuUrl);

  await page.goBack();
  await expect(cart).not.toBeVisible();
  expect(page.url()).toBe(menuUrl);
});
