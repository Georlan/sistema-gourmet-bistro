import { expect, test } from '@playwright/test';

import { openOperationalScenario } from './fixtures/operational';

test('checkout da mesa exige itens e método explícitos', async ({ page }) => {
  const state = await openOperationalScenario(page, {
    subtab: 'mesas',
    canonicalIdentity: true,
    statuses: ['entregue', 'entregue'],
  });

  const card = page.locator('article[data-table-status="occupied"]');
  await expect(card).toBeVisible();
  await card.getByRole('button', { name: /^Ver comanda/ }).click();

  const details = page.getByRole('dialog', { name: 'Mesa 07', exact: true });
  await details.getByRole('button', { name: 'Receber', exact: true }).click();
  await expect(details).toBeHidden();
  await expect(page.getByRole('heading', { name: 'Pagamento', exact: true })).toBeVisible();

  const pix = page.getByRole('button', { name: 'Pix', exact: true });
  const dinheiro = page.getByRole('button', { name: 'Dinheiro', exact: true });
  await expect(pix).toHaveAttribute('aria-pressed', 'false');
  await expect(dinheiro).toHaveAttribute('aria-pressed', 'false');
  await expect(page.getByText(/Pagando \d+ item\(ns\)/)).toHaveCount(0);

  // O saldo vem preenchido para reduzir digitação, mas continua editável e
  // não implica seleção de itens nem método financeiro.
  const valueInput = page.getByRole('textbox', { name: /valor/i });
  await expect(valueInput).toHaveValue('160,00');

  // Botão principal é explícito e não ambíguo: informa a ação e o valor
  const submitButton = page.locator('button[type="submit"]');
  await expect(submitButton).toHaveText(/Receber saldo total · R\$\s*160,00/);

  // Tentativa de submissão sem selecionar forma de pagamento bloqueia
  await submitButton.click();
  await expect(page.getByText('Escolha a forma de pagamento antes de receber.', { exact: true })).toBeVisible();
  expect(state.actions.filter((action) => /pagar/.test(action.path))).toEqual([]);

  // Selecionar forma de pagamento limpa o erro imediatamente
  await pix.click();
  await expect(pix).toHaveAttribute('aria-pressed', 'true');
  await expect(page.getByText('Escolha a forma de pagamento antes de receber.', { exact: true })).toHaveCount(0);

  // Alterar valor para parcial atualiza rótulo do botão de forma coerente
  await valueInput.fill('50,00');
  await expect(submitButton).toHaveText(/Receber parcial · R\$\s*50,00/);

  // Restaurar saldo total
  await page.getByRole('button', { name: 'Usar saldo total', exact: true }).click();
  await expect(valueInput).toHaveValue('160,00');
  await expect(submitButton).toHaveText(/Receber saldo total · R\$\s*160,00/);

  // Dinheiro acima do saldo representa quitação com troco, não recebimento parcial.
  await dinheiro.click();
  await valueInput.fill('200,00');
  await valueInput.evaluate(element => element.blur());
  await expect(page.getByText('Troco devido:', { exact: true })).toBeVisible();
  await expect(submitButton).toHaveText(/Receber saldo total · R\$\s*160,00/);
  expect(state.actions.filter((action) => /pagar/.test(action.path))).toEqual([]);
  await page.getByRole('button', { name: 'Usar saldo total', exact: true }).click();

  // Selecionar item pronto atualiza valor e botão principal
  const itemRow = page.locator('text=Prato da segunda rodada').first();
  await itemRow.click();
  await expect(valueInput).toHaveValue('48,00');
  await expect(submitButton).toHaveText(/Receber itens selecionados · R\$\s*48,00/);

  // Desselecionar/Limpar seleção retorna ao saldo total
  await page.getByRole('button', { name: 'Limpar', exact: true }).click();
  await expect(valueInput).toHaveValue('160,00');
  await expect(submitButton).toHaveText(/Receber saldo total · R\$\s*160,00/);

  // Nenhuma baixa foi efetivada
  expect(state.actions.filter((action) => /pagar/.test(action.path))).toEqual([]);
});

test('mesa em preparo abre pagamento com saldo integral e método explícito', async ({page}) => {
  const state = await openOperationalScenario(page, { subtab:'pedidos', statuses:['preparando','preparando'] });
  await page.getByRole('button',{name:'Receber mesa',exact:true}).first().click();
  await expect(page.getByRole('heading',{name:'Pagamento',exact:true})).toBeVisible();
  await expect(page.getByRole('textbox',{name:/valor/i})).toHaveValue('160,00');
  await expect(page.getByRole('button',{name:'Dinheiro',exact:true})).toHaveAttribute('aria-pressed','false');
  expect(state.actions.filter(action=>/pagar|pronto/.test(action.path))).toHaveLength(0);
});

for (const scenario of [
  { label: 'Pix registrado', secondCheck: false, expectedPix: true },
  { label: 'formas diferentes', secondCheck: true, expectedPix: false },
]) {
  test(`saldo da mesa abre com indicação coerente: ${scenario.label}`, async ({ page }) => {
    const state = await openOperationalScenario(page, {
      subtab: 'mesas', statuses: ['entregue', 'entregue'],
      paymentMethod: 'pix', secondCheck: scenario.secondCheck, secondCheckPaymentMethod: 'dinheiro',
    });
    await page.locator('article[data-table-status="occupied"]').getByRole('button', { name: /^Ver comanda/ }).click();
    await page.getByRole('dialog', { name: 'Mesa 07', exact: true }).getByRole('button', { name: 'Receber', exact: true }).click();
    await expect(page.getByRole('heading', { name: 'Pagamento', exact: true })).toBeVisible();
    const pix = page.getByRole('button', { name: 'Pix', exact: true });
    const cash = page.getByRole('button', { name: 'Dinheiro', exact: true });
    await expect(pix).toHaveAttribute('aria-pressed', String(scenario.expectedPix));
    await expect(cash).toHaveAttribute('aria-pressed', 'false');
    await expect(page.getByRole('textbox', { name: /valor/i })).toHaveValue(scenario.secondCheck ? '172,00' : '160,00');
    await cash.click();
    await expect(pix).toHaveAttribute('aria-pressed', 'false');
    await expect(cash).toHaveAttribute('aria-pressed', 'true');
    expect(state.actions.filter(action => /pagar/.test(action.path))).toEqual([]);
  });
}


test('recebimento da mesa contém o foco e permite voltar com Escape', async ({ page }) => {
  const state = await openOperationalScenario(page, { subtab: 'pedidos', statuses: ['preparando'] });
  const opener = page.getByRole('button', { name: 'Receber mesa', exact: true });
  await opener.click();

  const dialog = page.getByRole('dialog', { name: 'Receber pagamento' });
  const close = dialog.getByRole('button', { name: /Fechar/ });
  const submit = dialog.getByRole('button', { name: /Receber saldo total/ });
  await expect(dialog).toBeFocused();
  const closeBounds = await close.boundingBox();
  expect(closeBounds?.width).toBeGreaterThanOrEqual(44);
  expect(closeBounds?.height).toBeGreaterThanOrEqual(44);
  const palette = await dialog.evaluate((element) => {
    const cashier = document.querySelector('.cashier-shell')!;
    return [element, cashier].map(node => getComputedStyle(node).getPropertyValue('--koma-surface-dialog'));
  });
  expect(palette[0]).toBe(palette[1]);
  await page.keyboard.press('Shift+Tab');
  await expect(submit).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toBeHidden();
  await expect(opener).toBeFocused();
  expect(state.actions.filter(action => /pagar/.test(action.path))).toHaveLength(0);
});
