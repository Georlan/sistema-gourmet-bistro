import { expect, type Page } from '@playwright/test';

export const catalogMenuTrigger = (page: Page) =>
  page.getByRole('button', { name: /^Cardápio em edição:/ });

export const catalogMenuOptions = (page: Page) =>
  page.getByRole('group', { name: 'Cardápio em edição' });

export async function openCatalogMenuPicker(page: Page) {
  const trigger = catalogMenuTrigger(page);
  if (await trigger.getAttribute('aria-expanded') !== 'true') await trigger.click();
  return catalogMenuOptions(page);
}

export async function selectCatalogMenu(page: Page, option: RegExp) {
  const menus = await openCatalogMenuPicker(page);
  await menus.getByRole('button', { name: option }).click();
  await expect(menus).toBeHidden();
}
