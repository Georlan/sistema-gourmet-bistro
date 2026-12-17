import { expect, test, type Page } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

const menus = [
  { id: 'manha', nome: 'Manhã', identificador: 'manha', ordem_exibicao: 1 },
  { id: 'almoco', nome: 'Meio-Dia', identificador: 'almoco', ordem_exibicao: 2 },
  { id: 'noite', nome: 'Noite', identificador: 'noite', ordem_exibicao: 3 },
];
const products = menus.map((menu, i) => ({
  id: `prato-${i + 1}`, nome: ['Cuscuz', 'Prato Feito', 'Caldo de galinha'][i], preco: 12 + i,
  categoria_id: 'cat-pratos', cardapio_id: menu.id, ativo: true,
}));

async function arrange(page: Page, theme: string, reject = false) {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript((chosenTheme) => {
    sessionStorage.setItem('koma_active_tab', 'cardapio');
    sessionStorage.setItem('koma_active_subtab', 'produtos');
    localStorage.setItem('koma_theme', chosenTheme);
  }, theme);

  let active = ['almoco'];
  const writes: string[][] = [];
  let singlePublications = 0;
  await page.route('**/produtos/catalogo', (route) => route.fulfill({
    json: {
      slug: 'bistro-qa',
      cardapio_ativo_id: active[0],
      cardapios_ativos_ids: active,
      cardapio_ativo_nome: menus.find((menu) => menu.id === active[0])?.nome,
      cardapios: menus,
      categorias: [{ id: 'cat-pratos', nome: 'Pratos', destino_impressao: 'COZINHA' }],
      produtos: products,
    },
  }));
  await page.route('**/produtos/menus/*/publicar', async (route) => {
    singlePublications++;
    await route.fulfill({ status: 400, json: { detail: 'Publicação unitária inesperada' } });
  });
  await page.route('**/produtos/menus/ativos', async (route) => {
    expect(route.request().method()).toBe('PUT');
    const payload = route.request().postDataJSON() as string[];
    writes.push(payload);
    if (reject) return route.fulfill({ status: 409, json: { detail: 'Mantenha produtos à venda. O cardápio atual não foi alterado.' } });
    active = payload;
    return route.fulfill({ json: { cardapios_ativos_ids: payload } });
  });
  await page.goto('/?view=caixa');
  await page.evaluate((chosenTheme) => document.documentElement.setAttribute('data-koma-theme', chosenTheme), theme);
  return { writes, single: () => singlePublications, remotePublish: (ids: string[]) => { active = ids; } };
}

for (const theme of ['dark', 'light']) {
  test(`seleciona cardápio para edição e publica múltiplos em uma única confirmação (${theme})`, async ({ page }, info) => {
    const { writes, single } = await arrange(page, theme);
    const picker = page.getByRole('group', { name: 'Cardápio em edição' });
    const productsList = page.getByRole('region', { name: 'Lista de produtos' });
    const evening = picker.getByRole('button', { name: /^Noite/ });
    const afternoon = picker.getByRole('button', { name: /^Meio-Dia/ });
    const morningButton = picker.getByRole('button', { name: /^Manhã/ });
    const manage = page.getByRole('button', { name: 'Gerenciar cardápio' });
    await expect(afternoon).toHaveAttribute('aria-pressed', 'true', { timeout: 15000 });
    await evening.click();
    await expect(evening).toHaveAttribute('aria-pressed', 'true');
    await expect(productsList.getByRole('heading', { name: 'Caldo de galinha' })).toBeVisible();
    const panel = page.getByRole('group', { name: 'Ações do cardápio' });
    const out = process.env.KOMA_PUBLISHED_SET_CAPTURE;
    if (out && process.env.KOMA_PUBLISHED_SET_BASELINE) {
      await manage.click();
      await expect(panel).toBeVisible();
      await panel.scrollIntoViewIfNeeded();
      await page.screenshot({ animations: 'disabled', path: `${out}/${info.project.name}-${theme}.png` });
      return;
    }
    await expect(panel).toBeHidden();
    expect(writes).toHaveLength(0);

    // Reativar o botão selecionado abre o gerenciamento sem tocar no catálogo ao vivo.
    await evening.click();
    const morning = panel.getByRole('checkbox', { name: /^Manhã/ });
    const lunch = panel.getByRole('checkbox', { name: /^Meio-Dia/ });
    const night = panel.getByRole('checkbox', { name: /^Noite/ });
    const apply = panel.getByRole('button', { name: 'Aplicar publicação' });
    await expect(lunch).toBeChecked();
    expect(writes).toHaveLength(0);
    await expect(apply).toBeDisabled();
    if (out) await page.screenshot({ animations: 'disabled', path: `${out}/${info.project.name}-${theme}.png` });
    await morning.check();
    await night.check();
    if (out) await page.screenshot({ animations: 'disabled', path: `${out}/${info.project.name}-${theme}-rascunho.png` });
    expect(writes).toHaveLength(0);
    await expect(evening).toHaveAccessibleName(/Não publicado/);
    await apply.click();
    await expect.poll(() => writes).toEqual([['almoco', 'manha', 'noite']]);
    await expect(panel).toBeHidden();
    await expect(evening).toBeFocused();
    await expect(evening).toHaveAccessibleName(/Publicado/);
    await expect(morningButton).toHaveAccessibleName(/Publicado/);
    await expect(afternoon).toHaveAccessibleName(/Publicado/);
    await expect(evening).toHaveAttribute('aria-pressed', 'true');

    // O mesmo gerenciamento desliga vários, sem segurar ou alternar o cardápio em edição.
    await manage.click();
    await morning.uncheck();
    await lunch.uncheck();
    await night.uncheck();
    await expect(apply).toBeDisabled();
    await expect(panel.getByText('Mantenha pelo menos um cardápio no ar.')).toBeVisible();
    expect(writes).toHaveLength(1);
    await night.check();
    await apply.click();
    await expect.poll(() => writes).toEqual([['almoco', 'manha', 'noite'], ['noite']]);
    await expect(lunch).toBeHidden();
    await expect(evening).toHaveAttribute('aria-pressed', 'true');
    await expect(afternoon).toHaveAccessibleName(/Não publicado/);
    expect(single()).toBe(0);
  });
}

test('descarta rascunho com Escape e mantém publicado se o servidor rejeitar', async ({ page }) => {
  const { writes, single } = await arrange(page, 'dark', true);
  const manage = page.getByRole('button', { name: 'Gerenciar cardápio' });
  const panel = page.getByRole('group', { name: 'Ações do cardápio' });
  const night = panel.getByRole('checkbox', { name: /^Noite/ });
  const apply = panel.getByRole('button', { name: 'Aplicar publicação' });
  await manage.press('Enter');
  await night.check();
  await page.keyboard.press('Escape');
  await expect(panel).toBeHidden();
  await expect(manage).toBeFocused();
  expect(writes).toHaveLength(0);
  await manage.press('Enter');
  await expect(night).not.toBeChecked();
  await night.check();
  await apply.click();
  await expect(panel.getByRole('alert')).toContainText('O cardápio atual não foi alterado.');
  await expect(night).toBeChecked();
  const picker = page.getByRole('group', { name: 'Cardápio em edição' });
  await expect(picker.getByRole('button', { name: /^Noite/ })).toHaveAccessibleName(/Não publicado/);
  await expect(picker.getByRole('button', { name: /^Meio-Dia/ })).toHaveAccessibleName(/Publicado/);
  expect(writes).toEqual([['almoco', 'noite']]);
  expect(single()).toBe(0);
});

test('não grava sobre a publicação de outra sessão já recebida pelo catálogo', async ({ page }) => {
  const { writes, remotePublish } = await arrange(page, 'dark');
  const manager = page.getByRole('button', { name: 'Gerenciar cardápio' });
  const panel = page.getByRole('group', { name: 'Ações do cardápio' });
  await manager.click();
  await panel.getByRole('checkbox', { name: /^Noite/ }).check();
  const apply = panel.getByRole('button', { name: 'Aplicar publicação' });
  await expect(apply).toBeEnabled();

  remotePublish(['manha']);
  await expect.poll(async () => {
    await page.evaluate(() => window.dispatchEvent(new Event('online')));
    return panel.getByRole('button', { name: 'Atualizar seleção' }).isVisible();
  }, { timeout: 8000, intervals: [200, 600, 1000] }).toBe(true);
  await expect(apply).toBeDisabled();
  expect(writes).toHaveLength(0);
  await panel.getByRole('button', { name: 'Atualizar seleção' }).click();
  await expect(panel.getByRole('checkbox', { name: /^Manhã.*Principal/ })).toBeChecked();
  await expect(panel.getByRole('checkbox', { name: /^Noite/ })).not.toBeChecked();
  await expect(apply).toBeDisabled();
});
