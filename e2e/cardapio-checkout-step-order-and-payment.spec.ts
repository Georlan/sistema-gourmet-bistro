import { expect, Page, test } from '@playwright/test';

const API_ORIGIN = 'http://127.0.0.1:8000';

interface SyntheticMenuOptions {
  restaurantId?: number;
  restaurantName?: string;
  paymentMethods?: string[];
  onlinePaymentEnabled?: boolean;
  pixDirect?: boolean;
  deliveryFee?: number;
  theme?: 'light' | 'dark';
}

function makeSyntheticMenu(options: SyntheticMenuOptions = {}) {
  const restaurantId = options.restaurantId ?? 901;
  return {
    restaurante: {
      id: restaurantId,
      nome: options.restaurantName ?? 'Bistrô QA Checkout',
      slug: `bistro-qa-${restaurantId}`,
      logo_url: '',
      banner_url: '',
      subtitulo: 'Cozinha artesanal',
      sobre_nos: 'Loja sintética para validação de checkout.',
      endereco: 'Rua Sintética, 100 - Centro',
      google_maps_url: '',
      status_override: 'Forçado Aberto',
      aceitando_pedidos: true,
      delivery_ativo: true,
      retirada_ativa: true,
      consumo_local_ativo: true,
      pagamento_online_ativo: options.onlinePaymentEnabled ?? true,
      pix_proprio: options.pixDirect ?? true,
      formas_pagamento_aceitas: options.paymentMethods ?? ['Dinheiro', 'Pix', 'Cartão de crédito', 'Cartão de débito'],
      cor_primaria: '#05c49d',
      cor_fundo: options.theme === 'light' ? '#ffffff' : '#090a0f',
      taxa_entrega_padrao: options.deliveryFee ?? 6,
      pedido_minimo: 10,
    },
    categorias: [{ id: 10, nome: 'Burgers' }],
    produtos: [
      {
        id: 9101,
        nome: 'Smash Duplo QA',
        descricao: 'Blend 160g, cheddar e molho da casa.',
        preco: 32,
        imagem_url: '',
        imagens_galeria: [],
        categoria_id: 10,
        grupos_modificadores: [],
      },
    ],
  };
}

async function setupMenuMocks(
  page: Page,
  getMenu: (restaurantId: number) => ReturnType<typeof makeSyntheticMenu>,
) {
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route(`${API_ORIGIN}/**`, async (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/api/cardapio-digital/public') {
      const rid = Number(url.searchParams.get('restaurante_id') || 901);
      await route.fulfill({ status: 200, json: getMenu(rid) });
      return;
    }
    if (url.pathname === '/api/cardapio-digital/populares') {
      await route.fulfill({ status: 200, json: { produtos: [] } });
      return;
    }
    if (url.pathname === '/api/restaurant-features/public/scheduled-orders') {
      await route.fulfill({ status: 200, json: { enabled: false } });
      return;
    }
    if (url.pathname === '/cardapio/clientes/reconhecer') {
      await route.fulfill({ status: 200, json: { encontrado: false } });
      return;
    }
    await route.fulfill({ status: 200, json: {} });
  });
}

async function addItemAndOpenCart(page: Page, restaurantId = 901, theme: 'light' | 'dark' = 'light') {
  await page.goto(`/cardapio?restaurante_id=${restaurantId}&vitrine=artistic-total&tema=${theme}`);
  await page.locator('#btn-fast-add-9101').click();
  const cart = page.locator('#cart-drawer-container');
  if (!(await cart.isVisible())) {
    await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  }
  await expect(cart).toBeVisible();
  return cart;
}

test.describe('Checkout do cardápio público — ordem de etapas e seleção explícita de pagamento', () => {
  test('abertura com cliente identificado destaca apenas o passo atual, sem check antecipado e sem dinheiro pré-selecionado', async ({ page }) => {
    await page.addInitScript(() => {
      sessionStorage.setItem('koma_customer_session:901', JSON.stringify({
        token: 'synthetic-qa-token',
        profile: {
          id: 'cust-qa-901',
          name: 'Cliente Identificado QA',
          phone: '85999998888',
          email: 'cliente.qa@exemplo.com',
          address: '',
          points: 0,
          cashback: 0,
          phoneVerified: true,
        },
      }));
    });

    await setupMenuMocks(page, () => makeSyntheticMenu({
      paymentMethods: ['Dinheiro', 'Pix', 'Cartão de crédito', 'Cartão de débito'],
      theme: 'light',
    }));

    const cart = await addItemAndOpenCart(page, 901, 'light');
    const stepItems = cart.locator('button[data-step-id="items"]');
    const stepDelivery = cart.locator('button[data-step-id="delivery"]');
    const stepPayment = cart.locator('button[data-step-id="payment"]');
    const stepContact = cart.locator('button[data-step-id="contact"]');

    // Passo 1 destacado; futuros neutros sem check nem alerta antecipado
    await expect(stepItems).toHaveAttribute('aria-current', 'step');
    await expect(stepItems).toHaveAttribute('data-step-state', 'current');
    await expect(stepDelivery).toHaveAttribute('data-step-state', 'upcoming');
    await expect(stepPayment).toHaveAttribute('data-step-state', 'upcoming');
    await expect(stepContact).toHaveAttribute('data-step-state', 'upcoming');
    await expect(cart.locator('button[data-step-state="done"]')).toHaveCount(0);
    await expect(cart.locator('button[data-step-state="pending"]')).toHaveCount(0);

    // Avançar para Receber
    const advance = cart.locator('#btn-confirm-order');
    await expect(advance).toContainText('Continuar para contato');
    await advance.click();
    await expect(stepContact).toHaveAttribute('data-step-state', 'current');
    await expect(cart.locator('#cart-identification-content')).toContainText('Cliente Identificado QA');
    await expect(cart.locator('#cart-identification-content')).toContainText('(85) 99999-8888');
    await expect(advance).toContainText('Continuar para receber');
    await advance.click();
    await expect(stepItems).toHaveAttribute('data-step-state', 'done');
    await expect(stepDelivery).toHaveAttribute('data-step-state', 'current');
    await expect(stepPayment).toHaveAttribute('data-step-state', 'upcoming');
    await expect(stepContact).toHaveAttribute('data-step-state', 'done');

    // Escolher Retirada e avançar para Pagamento
    await cart.getByRole('button', { name: /Retirada/i }).first().click();
    await expect(advance).toContainText('Continuar para pagamento');
    await advance.click();

    // Pagamento abre SEM nada escolhido (mesmo com Dinheiro como primeira opção!)
    await expect(stepPayment).toHaveAttribute('data-step-state', 'current');
    await expect(stepContact).toHaveAttribute('data-step-state', 'done');
    await expect(cart.locator('#payment-option-dinheiro')).toHaveAttribute('aria-pressed', 'false');
    await expect(cart.locator('#payment-option-pix')).toHaveAttribute('aria-pressed', 'false');
    await expect(cart.getByText('Precisa de troco?')).toHaveCount(0);

    // Tentar avançar sem escolher pagamento foca a primeira opção e mostra mensagem clara
    await advance.click();
    await expect(cart.locator('#cart-checkout-error')).toContainText('Escolha uma forma de pagamento');
    await expect(cart.locator('#payment-option-dinheiro')).toBeFocused();

    await cart.locator('#payment-option-pix').click();
    await expect(cart.locator('#payment-option-pix')).toHaveAttribute('aria-pressed', 'true');

    await expect(advance).toContainText('Revisar pedido');

    await advance.click();
    await expect(page.locator('#checkout-card')).toBeVisible();
    await expect(page.locator('#checkout-card')).toContainText('Pix');
  });

  test('método único não pré-seleciona e loja sem meios válidos informa motivo claro', async ({ page }) => {
    await setupMenuMocks(page, (rid) => {
      if (rid === 902) {
        return makeSyntheticMenu({
          restaurantId: 902,
          paymentMethods: [],
          theme: 'dark',
        });
      }
      return makeSyntheticMenu({
        restaurantId: 901,
        paymentMethods: ['Cartão de débito'],
        theme: 'dark',
      });
    });

    // 1. Método único: não pré-selecionado
    const cart = await addItemAndOpenCart(page, 901, 'dark');
    await cart.locator('#btn-confirm-order').click();
    await cart.locator('#input-guest-phone').fill('85999999999');
    await cart.locator('#input-guest-name').fill('Maria QA');
    await cart.locator('#btn-confirm-order').click();
    await cart.getByRole('button', { name: /Retirada/i }).first().click();
    await cart.locator('#btn-confirm-order').click();

    const debitBtn = cart.locator('#payment-option-cartao_debito');
    await expect(debitBtn).toBeVisible();
    await expect(debitBtn).toHaveAttribute('aria-pressed', 'false');

    await cart.locator('#btn-confirm-order').click();
    await expect(cart.locator('#cart-checkout-error')).toContainText('Escolha uma forma de pagamento');
    await expect(debitBtn).toBeFocused();

    await debitBtn.click();
    await expect(debitBtn).toHaveAttribute('aria-pressed', 'true');

    // 2. Nenhum método disponível: motivo visível e botão bloqueado
    const emptyPayCart = await addItemAndOpenCart(page, 902, 'dark');
    await emptyPayCart.locator('button[data-step-id="payment"]').click();
    await expect(emptyPayCart.locator('#cart-payment-methods-content')).toContainText('ainda não disponibilizou formas de pagamento');
    await expect(emptyPayCart.locator('#btn-confirm-order')).toBeDisabled();
    await expect(emptyPayCart.locator('#btn-confirm-order')).toContainText('Pagamento indisponível');
  });

  test('troco em dinheiro, troca de modalidade preservando dados válidos, voltar/avançar e navegação por teclado', async ({ page }) => {
    await setupMenuMocks(page, () => makeSyntheticMenu({
      paymentMethods: ['Dinheiro', 'Pix', 'Cartão de crédito'],
      deliveryFee: 6,
      theme: 'light',
    }));

    const cart = await addItemAndOpenCart(page, 901, 'light');
    const advance = cart.locator('#btn-confirm-order');

    // Contato antes do endereço
    await cart.locator('[data-step-id=payment]').click();
    await expect(cart.locator('#cart-identification-content')).toBeVisible();
    // Tentar avançar sem contato foca o primeiro campo faltante (#input-guest-phone)
    await advance.click();
    await expect(cart.locator('#input-guest-phone')).toBeFocused();
    await cart.locator('#input-guest-phone').fill('85988887777');
    await advance.click();
    await expect(cart.locator('#input-guest-name')).toBeFocused();
    await cart.locator('#input-guest-name').fill('Maria QA');
    await advance.click();
    // Tentar avançar sem endereço leva o foco ao primeiro campo faltante (#delivery-address-logradouro)
    await advance.click();
    await expect(cart.locator('#delivery-address-logradouro')).toBeFocused();
    await cart.locator('#delivery-address-logradouro').fill('Av. das Flores');
    await cart.locator('#delivery-address-numero').fill('250');
    await cart.locator('#delivery-address-bairro').fill('Centro');

    // 2 -> 3 (Pagamento: escolher Dinheiro + Troco)
    await advance.click();
    await expect(cart.locator('#payment-option-dinheiro')).toHaveAttribute('aria-pressed', 'false');
    // Seleção via teclado (Tab/Focus + Enter)
    await cart.locator('#payment-option-dinheiro').focus();
    await page.keyboard.press('Enter');
    await expect(cart.locator('#payment-option-dinheiro')).toHaveAttribute('aria-pressed', 'true');

    await cart.getByRole('button', { name: 'Sim', exact: true }).click();
    // Troco insuficiente (< R$ 38,00) foca #payment-change-for
    await cart.locator('#payment-change-for').fill('20');
    await advance.click();
    await expect(cart.locator('#payment-change-for')).toBeFocused();
    await expect(cart.locator('#cart-checkout-error')).toContainText('troco');

    // Troco válido (R$ 50,00 -> troco R$ 12,00)
    await cart.locator('#payment-change-for').fill('50');
    await expect(cart.locator('#cart-payment-methods-content')).toContainText('R$ 12,00');

    // Contato

    // Voltar para Receber e trocar Entrega -> Retirada (taxa zera, mas endereço, pagamento, troco e contato válidos são preservados!)
    await cart.locator('button[data-step-id="delivery"]').click();
    await expect(cart.locator('#delivery-address-logradouro')).toHaveValue('Av. das Flores');
    await expect(cart).toContainText('R$ 38,00');

    await cart.getByRole('button', { name: /Retirada/i }).first().click();
    await expect(cart).toContainText('R$ 32,00');

    // Avançar de volta: pagamento explícito (Dinheiro + R$ 50) e contato (Maria QA) continuam preservados
    await advance.click();
    await expect(cart.locator('#payment-option-dinheiro')).toHaveAttribute('aria-pressed', 'true');
    await expect(cart.locator('#payment-change-for')).toHaveValue('50');
    await expect(cart.locator('#cart-payment-methods-content')).toContainText('R$ 18,00');

    await expect(cart.locator('#input-guest-name')).toHaveValue('Maria QA');
    await expect(cart.locator('#input-guest-phone')).toHaveValue('(85) 98888-7777');

    // Revisar pedido final
    await advance.click();
    const checkout = page.locator('#checkout-card');
    await expect(checkout).toBeVisible();
    await expect(checkout).toContainText('Dinheiro');
    await expect(checkout).toContainText('Troco para R$ 50,00');
  });

  test('quando método escolhido fica indisponível após atualização da loja, limpa seleção e explica motivo', async ({ page }) => {
    let onlinePaymentEnabled = true;
    await setupMenuMocks(page, () => makeSyntheticMenu({
      paymentMethods: ['Pix', 'Dinheiro'],
      onlinePaymentEnabled,
      theme: 'light',
    }));

    const cart = await addItemAndOpenCart(page, 901, 'light');
    await cart.locator('#btn-confirm-order').click();
    await cart.locator('#input-guest-phone').fill('85999999999');
    await cart.locator('#input-guest-name').fill('Maria QA');
    await cart.locator('#btn-confirm-order').click();
    await cart.getByRole('button', { name: /Retirada/i }).first().click();
    await cart.locator('#btn-confirm-order').click();

    await cart.locator('#payment-option-pix').click();
    await expect(cart.locator('#payment-option-pix')).toHaveAttribute('aria-pressed', 'true');

    // Simular atualização do cardápio com Pix desativado (revalidação em background ao retomar aba)
    onlinePaymentEnabled = false;
    await page.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
      window.dispatchEvent(new Event('focus'));
    });

    // Se a loja recarregar ou ao abrir novamente, nunca troca silenciosamente para Dinheiro
    await page.reload();
    await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
    await expect(cart).toBeVisible();
    await cart.locator('button[data-step-id="payment"]').click();
    await expect(cart.locator('#payment-option-pix')).toHaveCount(0);
    await expect(cart.locator('#payment-option-dinheiro')).toHaveAttribute('aria-pressed', 'false');
  });
});

for (const theme of ['dark', 'light'] as const) {
  test(`visitante em ${theme} recupera o endereço parcial e altera contato e pagamento pela revisão`, async ({ page }) => {
    await setupMenuMocks(page, () => makeSyntheticMenu({ pixDirect: false, theme }));
    let lookups = 0;
    await page.route('**/cardapio/clientes/reconhecer', route => {
      lookups++;
      return route.fulfill({ json: { found: true } });
    });
    const cart = await addItemAndOpenCart(page, 901, theme);
    const advance = cart.locator('#btn-confirm-order');
    await cart.locator('[data-step-id=payment]').click();
    await expect(cart.locator('#cart-identification-content')).toBeVisible();
    await cart.locator('#input-guest-name').fill('Clarice QA');
    await cart.locator('#input-guest-phone').fill('85999999999');
    await advance.click();
    await cart.locator('#delivery-address-logradouro').fill('Rua Sintética');
    await page.reload();
    await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
    await cart.locator('[data-step-id=delivery]').click();
    await expect(cart.locator('#delivery-address-logradouro')).toHaveValue('Rua Sintética');
    await cart.locator('#delivery-address-numero').fill('12');
    await cart.locator('#delivery-address-bairro').fill('Centro');
    await advance.click();
    await cart.locator('#payment-option-pix').click();
    await cart.locator('#input-customer-email').fill('a@b.c');
    await advance.click();
    await expect(cart.locator('#input-customer-email')).toBeFocused();
    await cart.locator('#input-customer-email').fill('teste@example.com');
    await advance.click();
    const review = page.locator('#checkout-card');
    await expect(review).toContainText('Clarice QA');
    await review.getByRole('button', { name: 'Alterar contato' }).click();
    await cart.locator('#input-guest-name').fill('Ana QA');
    await cart.locator('[data-step-id=payment]').click();
    await expect(cart.locator('#payment-option-pix')).toHaveAttribute('aria-pressed', 'true');
    await advance.click();
    await review.getByRole('button', { name: 'Alterar pagamento' }).click();
    await cart.locator('#payment-option-dinheiro').click();
    await expect(cart.locator('#input-customer-email')).toHaveCount(0);
    await advance.click();
    await expect(review).toContainText('Ana QA');
    await expect(review).toContainText('Rua Sintética');
    await expect(review).toContainText('Dinheiro');
    expect(lookups).toBe(0);
    expect(await review.evaluate(el => el.scrollWidth - el.clientWidth)).toBeLessThanOrEqual(1);
  });
}

test('reconhecimento tardio preserva o nome informado e o ponto de retirada', async ({ page }) => {
  await setupMenuMocks(page, () => makeSyntheticMenu());
  await page.route(API_ORIGIN + '/cardapio/clientes/reconhecer', r => r.fulfill({ json: { found: true } }));
  const cart = await addItemAndOpenCart(page);
  const advance = cart.locator('#btn-confirm-order');
  await advance.click();
  await cart.locator('#input-guest-name').fill('Ana QA');
  await cart.locator('#input-guest-phone').fill('85988887777');
  await advance.click();
  await cart.getByRole('button', { name: /Retirada/i }).first().click();
  await expect(cart.getByText('Rua Sintética, 100 - Centro')).toBeVisible();
  await expect(cart.getByText(/Reconhecemos seu celular/)).toHaveCount(0);
  await expect(cart.locator('#input-guest-name')).toHaveValue('Ana QA');
  await advance.click();
  await cart.locator('#payment-option-pix').click();
  await expect(cart.getByText(/app do banco/)).toBeVisible();
  await advance.click();
  await expect(page.locator('#checkout-card')).toContainText('Ana QA');
  await expect(page.locator('#checkout-card')).toContainText('Rua Sintética');
});

test('a consulta atrasada do CEP respeita os campos editados durante a busca', async ({ page }) => {
  await setupMenuMocks(page, () => makeSyntheticMenu());
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  await page.route('https://viacep.com.br/**', async route => {
    await pending;
    await route.fulfill({ json: { cep: '60000-000', logradouro: 'Rua sugerida', bairro: 'Bairro sugerido', localidade: 'Fortaleza', uf: 'CE' } });
  });
  const cart = await addItemAndOpenCart(page);
  await cart.locator('#btn-confirm-order').click();
  await cart.locator('#input-guest-name').fill('Ana QA');
  await cart.locator('#input-guest-phone').fill('85988887777');
  await cart.locator('#btn-confirm-order').click();
  const request = page.waitForRequest('https://viacep.com.br/**');
  await cart.locator('#delivery-address-toggle-cep').click();
  await cart.locator('#delivery-address-cep').fill('60000000');
  await request;
  await cart.locator('#delivery-address-logradouro').fill('Rua da Feira');
  await cart.locator('#delivery-address-numero').fill('20');
  await cart.locator('#delivery-address-bairro').fill('Centro');
  release();
  await expect(cart.getByText(/Mantivemos os dados digitados/)).toBeVisible();
  await expect(cart.locator('#delivery-address-logradouro')).toHaveValue('Rua da Feira');
  await expect(cart.locator('#delivery-address-numero')).toHaveValue('20');
  await expect(cart.locator('#delivery-address-bairro')).toHaveValue('Centro');
});

test('sacola mantém o total recolhido e exclui o próprio item da recomendação manual', async ({ page }) => {
  await setupMenuMocks(page, () => {
    const menu = makeSyntheticMenu();
    Object.assign(menu.restaurante, { recomendacoes_sacola_ids: ['9101', '9102'] });
    menu.produtos.push({ ...menu.produtos[0], id: 9102, nome: 'Batatas' });
    return menu;
  });
  const cart = await addItemAndOpenCart(page);
  await expect(cart.locator('summary')).toContainText('32,00');
  await expect(cart).toContainText('A calcular');
  await cart.locator('summary').click();
  await expect(cart.locator('summary')).toContainText('32,00');
  await expect(cart.getByText('Batatas', { exact: true })).toBeVisible();
  await expect(cart.getByText('Smash Duplo QA', { exact: true })).toHaveCount(0);
  await cart.getByRole('button', { name: /Remover Smash Duplo QA/i }).click();
  await expect(page.locator('#cart-remove-undo-toast')).toBeVisible();
  await page.locator('#btn-undo-remove-item').click();
  await expect(cart.locator('[id^="cart-item-"]')).toHaveCount(1);
});
