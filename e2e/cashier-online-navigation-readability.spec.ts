import { expect, test } from '@playwright/test';
import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

for (const theme of ['light', 'dark'] as const) {
  test(`Cardápio online: título e abas têm rótulos completos em ${theme}`, async ({ page }) => {
    await page.route('https://fonts.googleapis.com/**', route => route.fulfill({ contentType: 'text/css', body: '' }));
    await mockCashierBackend(page);
    await seedCashierSession(page);
    await page.addInitScript(theme => {
      localStorage.setItem('@koma:theme', theme);
      sessionStorage.setItem('koma_active_tab', 'cardapio_digital');
      sessionStorage.setItem('koma_active_subtab', 'cardapio_perfil');
    }, theme);
    await page.goto('/?view=caixa');
    const heading = page.getByRole('heading', { name: 'Cardápio online', exact: true });
    await expect(heading).toBeVisible();
    const nav = page.getByRole('navigation', { name: 'Telas desta área' });
    for (const size of ['padrao', 'gigante']) {
      await page.evaluate(size => {
        localStorage.setItem('koma_font_size', size);
        window.dispatchEvent(new Event('koma_font_size_changed'));
      }, size);
      await expect.poll(() => heading.evaluate(el => ({
        textFits: el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1,
        pageFits: document.documentElement.scrollWidth <= innerWidth + 1,
      })), size).toEqual({ textFits: true, pageFits: true });
      for (const label of ['Loja e aparência', 'Entrega']) {
        const tab = nav.getByRole('button', { name: label, exact: true });
        await tab.focus();
        await expect(tab).toBeFocused();
        await expect.poll(() => tab.evaluate(el => {
          const clip = el.parentElement!.getBoundingClientRect();
          const box = el.getBoundingClientRect();
          return el.scrollWidth <= el.clientWidth + 1 && box.left >= clip.left - 1 && box.right <= clip.right + 1;
        }), `${label} (${size})`).toBe(true);
        await tab.press('Enter');
        await expect(tab).toHaveAttribute('aria-current', 'page');
      }
    }
    const tools = page.getByRole('button', { name: /^Ferramentas do cabeçalho/ });
    const themeControl = page.locator('#btn-caixa-theme');
    if ((page.viewportSize()?.width ?? 0) < 768) {
      await expect(themeControl).toBeHidden();
      await tools.press('Enter');
      await expect(tools).toHaveAttribute('aria-expanded', 'true');
      await expect(themeControl).toBeVisible();
      await expect(page.getByRole('button', { name: /^Abrir conversas dos pedidos/ })).toBeVisible();
      await themeControl.press('Escape');
      await expect(tools).toBeFocused();
      await expect(themeControl).toBeHidden();
    } else {
      await expect(tools).toBeHidden();
      await expect(themeControl).toBeVisible();
    }
    await page.screenshot({ path: test.info().outputPath(`online-${theme}.png`) });
  });
}
