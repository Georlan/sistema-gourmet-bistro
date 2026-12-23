import { expect, test, type Locator, type Page, type TestInfo } from '@playwright/test';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { publicMenuPayload } from './fixtures/menu-parity';

async function openMenu(page: Page, theme: 'dark' | 'light' = 'dark') {
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('http://127.0.0.1:8000/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith('/public') ? publicMenuPayload
      : path.endsWith('/populares') ? { produtos: [{ produto_id: '201', escolhas: 12 }] } : {} });
  });
  await page.goto('/cardapio?restaurante_id=2&vitrine=artistic-total');
  await expect(page.locator('#btn-hero-fast-add-201')).toBeVisible();
  if (theme === 'light') {
    await page.getByRole('button', { name: 'Mudar para modo claro' }).click();
  }
  await expect(page.locator('#koma-artistic-canvas')).toHaveAttribute('data-koma-theme', theme);
  // A cor de ação vem da paleta da loja. Valide a legibilidade real em ambos os temas.
  await expect.poll(() => contrast(page.locator('#btn-hero-fast-add-201'))).toBeGreaterThanOrEqual(4.5);
}

async function capture(page: Page, info: TestInfo, name: string) {
  if (!process.env.KOMA_VISUAL_CAPTURE_DIR) return;
  const dir = process.env.KOMA_VISUAL_CAPTURE_DIR;
  await mkdir(dir, { recursive: true });
  await page.screenshot({ path: join(dir, `${info.project.name}-${name}.png`) });
}

async function contrast(button: Locator) {
  return button.evaluate(element => {
    const style = getComputedStyle(element);
    const luminance = (color: string) => {
      const values = color.match(/[\d.]+/g)!.slice(0, 3).map(Number).map(value => {
        const channel = value / 255;
        return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
      });
      return values[0] * 0.2126 + values[1] * 0.7152 + values[2] * 0.0722;
    };
    const backgrounds = style.backgroundImage.match(/rgb\([^)]+\)/g) || [style.backgroundColor];
    const foreground = luminance(style.color);
    return Math.min(...backgrounds.map(color => {
      const background = luminance(color);
      return (Math.max(foreground, background) + 0.05) / (Math.min(foreground, background) + 0.05);
    }));
  });
}

for (const theme of ['dark', 'light'] as const) {
  test(`ações de compra mantêm contraste AA em ${theme}, inclusive hover e modal`, async ({ page }, info) => {
    await openMenu(page, theme);
    await capture(page, info, `${theme}-home`);
    const hero = page.locator('#btn-hero-fast-add-201');
    const homeContrast = await contrast(hero);
    const dockContrast = await contrast(page.locator('#mobile-nav-cart'));
    await hero.hover();
    await page.waitForTimeout(250); // Wait for the existing color transition to finish.
    const hoverContrast = await contrast(hero);
    await page.locator('#product-card-101').getByRole('button', { name: /ver detalhes/ }).click();
    await capture(page, info, `${theme}-modal`);
    const modalAction = page.locator('#btn-add-to-cart-action');
    const modalContrast = await contrast(modalAction);
    await modalAction.hover();
    await page.waitForTimeout(250);
    const modalHoverContrast = await contrast(modalAction);
    for (const [name, ratio] of Object.entries({ homeContrast, dockContrast, hoverContrast, modalContrast, modalHoverContrast })) {
      expect(ratio, `${theme}: ${name}`).toBeGreaterThanOrEqual(4.5);
    }
  });
}

test('Sacola mantém o contraste no primeiro quadro do tema claro', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openMenu(page);
  const colorPair = await page.locator('#koma-artistic-canvas').evaluate(async canvas => {
    const bag = canvas.querySelector('#mobile-nav-cart')!;
    const toggle = canvas.querySelector<HTMLButtonElement>('button[aria-label="Mudar para modo claro"]')!;
    return new Promise<{ text: string; background: string }>(resolve => {
      const observer = new MutationObserver(() => {
        if (canvas.getAttribute('data-koma-theme') !== 'light') return;
        observer.disconnect();
        const style = getComputedStyle(bag);
        resolve({ text: style.color, background: style.backgroundColor });
      });
      observer.observe(canvas, { attributes: true, attributeFilter: ['data-koma-theme'] });
      void getComputedStyle(bag).color;
      toggle.click();
    });
  });
  const settled = await page.locator('#mobile-nav-cart').evaluate(async bag => {
    await Promise.all(bag.getAnimations().map(animation => animation.finished));
    const style = getComputedStyle(bag);
    return { text: style.color, background: style.backgroundColor };
  });
  expect(colorPair).toEqual(settled);
  expect(await contrast(page.locator('#mobile-nav-cart'))).toBeGreaterThanOrEqual(4.5);
});

test('Escape no campo de busca devolve o foco e Enter reabre com o mesmo resultado', async ({ page }) => {
  await openMenu(page);
  const trigger = page.getByRole('button', { name: 'Buscar no cardápio', exact: true });
  const dialog = page.getByRole('dialog', { name: 'Buscar no cardápio' });
  const input = dialog.getByRole('textbox');
  const result = dialog.getByRole('heading', { name: 'Pizza Margherita Especial' });

  await trigger.click();
  await expect(input).toBeFocused();
  await page.keyboard.type('Pizza');
  await expect(dialog.getByText('1 item encontrado')).toBeVisible();
  await expect(result).toBeVisible();

  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.getByRole('searchbox', { name: 'Campo de busca de produtos' })).toHaveValue('Pizza');

  await page.keyboard.press('Enter');
  await expect(input).toBeFocused();
  await expect(input).toHaveValue('Pizza');
  await expect(dialog.getByText('1 item encontrado')).toBeVisible();
  await expect(result).toBeVisible();
});

for (const dismissal of ['Escape após Tab', 'Voltar ao cardápio'] as const) {
  test(`busca devolve foco ao acionador com ${dismissal} e conserva a consulta`, async ({ page }) => {
    await openMenu(page);
    const trigger = page.getByRole('button', { name: 'Buscar no cardápio', exact: true });
    const dialog = page.getByRole('dialog', { name: 'Buscar no cardápio' });
    const input = dialog.getByRole('textbox');

    await trigger.press('Enter');
    await expect(input).toBeFocused();
    await page.keyboard.type('Pizza');
    await expect(dialog.getByRole('heading', { name: 'Pizza Margherita Especial' })).toBeVisible();

    if (dismissal === 'Escape após Tab') {
      await page.keyboard.press('Tab');
      await expect(dialog.getByRole('button', { name: 'Limpar busca' })).toBeFocused();
      await page.keyboard.press('Escape');
    } else {
      await page.keyboard.press('Shift+Tab');
      await expect(dialog.getByRole('button', { name: 'Voltar ao cardápio' })).toBeFocused();
      await page.keyboard.press('Enter');
    }

    await expect(dialog).toHaveCount(0);
    await expect(trigger).toBeFocused();
    await page.keyboard.press('Enter');
    await expect(input).toBeFocused();
    await expect(input).toHaveValue('Pizza');
    await expect(dialog.getByRole('heading', { name: 'Pizza Margherita Especial' })).toBeVisible();
  });
}

test('selecionar um resultado entrega o foco aos detalhes, não ao acionador da busca', async ({ page }) => {
  await openMenu(page);
  const trigger = page.getByRole('button', { name: 'Buscar no cardápio', exact: true });
  const search = page.getByRole('dialog', { name: 'Buscar no cardápio' });

  await trigger.press('Enter');
  await expect(search.getByRole('textbox')).toBeFocused();
  await page.keyboard.type('Pizza');
  await page.keyboard.press('Tab');
  await expect(search.getByRole('button', { name: 'Limpar busca' })).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(search.getByRole('button', { name: /Pizza Margherita Especial.*ver detalhes/ })).toBeFocused();
  await page.keyboard.press('Enter');

  await expect(search).toHaveCount(0);
  await expect(page.getByRole('dialog', { name: 'Pizza Margherita Especial' })
    .getByRole('button', { name: 'Fechar detalhes do produto' })).toBeFocused();
  await expect(trigger).not.toBeFocused();
});

for (const theme of ['dark', 'light'] as const) test(`modal contém foco visível em ${theme}; Escape devolve ao acionador`, async ({ page }) => {
  await openMenu(page, theme);
  const trigger = page.locator('#product-card-101').getByRole('button', { name: /ver detalhes/ });
  await trigger.focus();
  await trigger.press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Pizza Margherita Especial' });
  await expect(page.locator('#btn-close-modal')).toBeFocused();
  await expect(page.locator('#btn-close-modal')).toHaveCSS('outline-style', 'solid');
  await expect(page.locator('#btn-close-modal')).toHaveCSS('outline-width', '3px');
  await expect(page.locator('#root')).toHaveJSProperty('inert', true);
  // A selection/re-render must keep focus where the customer is working.
  const option = dialog.getByRole('checkbox', { name: 'Selecionar Catupiry' });
  await option.focus();
  await page.keyboard.press('Space');
  await expect(option).toBeChecked();
  await expect(option).toBeFocused();
  await trigger.evaluate(node => (node as HTMLElement).focus());
  expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  const first = dialog.getByRole('button', { name: 'Compartilhar produto' });
  const last = dialog.locator('#btn-add-to-cart-action');
  await last.focus();
  await page.keyboard.press('Tab');
  await expect(first).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(last).toBeFocused();
  for (let index = 0; index < 16; index++) {
    await page.keyboard.press('Tab');
    expect(await dialog.evaluate(node => node.contains(document.activeElement))).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();
  await expect(page.locator('#root')).toHaveJSProperty('inert', false);
  await expect(page.locator('#qty-101')).toHaveCount(0);
});

test('seletor de categorias contém o foco, devolve ao acionador e preserva a seleção', async ({ page }) => {
  await openMenu(page);
  const trigger = page.getByRole('button', { name: 'Ver todas as categorias' });
  const dialog = page.getByRole('dialog', { name: 'Selecionar categoria' });
  const close = dialog.getByRole('button', { name: 'Fechar categorias' });
  const drinks = dialog.getByRole('button', { name: /Bebidas/ });

  await trigger.press('Enter');
  await expect(close).toBeFocused();
  await expect(close).toHaveCSS('outline-style', 'solid');
  await expect(page.locator('#root')).toHaveJSProperty('inert', true);
  await page.keyboard.press('Shift+Tab');
  await expect(drinks).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(close).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.press('Enter');
  await page.keyboard.press('Shift+Tab');
  await page.keyboard.press('Enter');
  await expect(dialog).toHaveCount(0);
  await expect(page.getByRole('navigation', { name: 'Categorias do cardápio' })
    .getByRole('button', { name: 'Bebidas' })).toHaveAttribute('aria-current', 'true');
});

test('fechar e Voltar restauram o fundo; reabrir e editar na sacola preservam foco e montagem', async ({ page }) => {
  await openMenu(page);
  const trigger = page.locator('#product-card-101').getByRole('button', { name: /ver detalhes/ });
  await trigger.click();
  await page.locator('#btn-close-modal').click();
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await expect(page.locator('#btn-close-modal')).toBeFocused();
  await page.goBack();
  await expect(page.locator('#product-details-modal')).toHaveCount(0);
  await expect(page.locator('#root')).toHaveJSProperty('inert', false);
  await expect(trigger).toBeFocused();
  await trigger.press('Enter');
  await page.getByRole('checkbox', { name: 'Selecionar Catupiry' }).check();
  await page.locator('#btn-add-to-cart-action').click();
  if (!await page.locator('#cart-drawer-container').isVisible()) await page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible').first().click();
  const edit = page.getByRole('button', { name: 'Editar montagem de Pizza Margherita Especial', exact: true });
  await edit.click();
  await expect(page.getByRole('checkbox', { name: 'Selecionar Catupiry' })).toBeChecked();
  await expect(page.locator('#btn-close-modal')).toBeFocused();
  await page.keyboard.press('Escape');
  await expect(page.locator('#cart-drawer-container')).toBeVisible();
  await expect(edit).toBeFocused();
});


test('ação do destaque focada não fica sob navegação fixa no celular', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 720 });
  await page.routeWebSocket('**/ws/**', () => {});
  await page.route('http://127.0.0.1:8000/**', route => {
    const path = new URL(route.request().url()).pathname;
    return route.fulfill({ json: path.endsWith('/public') ? publicMenuPayload
      : path.endsWith('/populares') ? { produtos: [] } : {} });
  });
  await page.goto('/cardapio?restaurante_id=2&vitrine=artistic-total');
  const action = page.locator('[id^="btn-hero-fast-add-"]');
  await expect(action).toBeVisible();
  await action.focus();
  await expect(action).toBeFocused();
  expect(await action.evaluate(element => {
    const rect = element.getBoundingClientRect();
    const target = document.elementFromPoint(rect.x + rect.width / 2, rect.y + rect.height / 2);
    return target === element || (target !== null && element.contains(target));
  })).toBe(true);
});

test('Escape na sacola vazia devolve o foco ao acionador e preserva Tab e Enter', async ({ page }) => {
  await openMenu(page);
  const trigger = page.locator('#mobile-nav-cart:visible, #btn-cart-header:visible');
  const cart = page.getByRole('dialog', { name: 'Sua sacola' });
  const title = cart.getByRole('heading', { name: 'Sua sacola', exact: true });

  await trigger.click();
  await expect(title).toBeFocused();
  await expect(cart.getByText('Sua sacola está vazia')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(cart).toBeHidden();
  await expect(trigger).toBeFocused();

  await page.keyboard.press('Tab');
  await expect(page.getByRole('button', { name: 'Minha conta', exact: true })).toBeFocused();
  await page.keyboard.press('Shift+Tab');
  await expect(trigger).toBeFocused();
  await page.keyboard.press('Enter');
  await expect(title).toBeFocused();
  await expect(cart.getByText('Sua sacola está vazia')).toBeVisible();
});
