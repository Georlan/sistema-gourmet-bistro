import { test, expect } from '@playwright/test';
import { LEGAL_PROVIDER_NAME } from '../src/legal/legalContent';

test('Central pública mantém 3.8 e não oferece a candidata', async ({ page }) => {
  await page.goto('/legal/termos');
  const main = page.getByRole('main');
  await expect(main.getByText('3.8', { exact: true })).toBeVisible();
  await expect(main).toContainText(LEGAL_PROVIDER_NAME);
  await expect(main).not.toContainText('3.9.0-rc');
  await page.goto('/legal/3.9');
  await expect(page.getByRole('heading', { name: /documento não encontrado/i })).toBeVisible();
});
