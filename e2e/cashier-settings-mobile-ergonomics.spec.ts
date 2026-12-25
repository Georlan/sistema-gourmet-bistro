import { expect, Page, test } from '@playwright/test';

import { mockCashierBackend, seedCashierSession } from './fixtures/cashier';

type Rect = { left: number; right: number; top: number; bottom: number; width: number; height: number };

async function expectNoHorizontalOverflow(page: Page) {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    documentWidth: document.documentElement.scrollWidth,
    bodyWidth: document.body.scrollWidth,
  }));
  expect(dimensions.documentWidth).toBeLessThanOrEqual(dimensions.viewport + 1);
  expect(dimensions.bodyWidth).toBeLessThanOrEqual(dimensions.viewport + 1);
}

async function rect(page: Page, selector: string): Promise<Rect> {
  return page.locator(selector).evaluate((element) => {
    const box = element.getBoundingClientRect();
    return {
      left: box.left,
      right: box.right,
      top: box.top,
      bottom: box.bottom,
      width: box.width,
      height: box.height,
    };
  });
}

function intersects(a: Rect, b: Rect) {
  return a.left < b.right - 0.5 && a.right > b.left + 0.5 && a.top < b.bottom - 0.5 && a.bottom > b.top + 0.5;
}

async function openCashier(page: Page, theme: 'dark' | 'light') {
  await mockCashierBackend(page);
  await seedCashierSession(page);
  await page.addInitScript((nextTheme) => {
    localStorage.setItem('@koma:theme', nextTheme);
  }, theme);
  await page.goto('/?view=caixa');
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', theme);
  await expect(page.locator('.cashier-topbar')).toBeVisible();
}

async function navigate(page: Page, label: string) {
  const sidebar = page.locator('.cashier-sidebar:visible');
  if (!await sidebar.isVisible()) {
    await page.getByRole('button', { name: 'Abrir menu principal' }).click();
    await expect(page.locator('.cashier-sidebar:visible')).toBeVisible();
  }
  if(label === 'Conta & assinatura') {
    await sidebar.getByRole('button',{name:'Abrir conta e preferências',exact:true}).click();
    await page.getByRole('dialog',{name:'Conta e preferências'}).getByRole('button',{name:'Conta & assinatura',exact:true}).click();
    return;
  }
  if (label === 'Equipe') {
    await sidebar.getByRole('button',{name:'Configurações',exact:true}).click();
    await page.locator('.cashier-subnav').getByRole('button',{name:'Pessoas',exact:true}).click();
    return;
  }
  await page.locator('.cashier-sidebar:visible').getByRole('button', { name: new RegExp(`^${label}(?: \\d+)?$`) }).first().click();
  await expect(page.locator('#mobile-caixa-sidebar')).not.toBeVisible();
}

async function navigateHorizontal(page: Page, label: string) {
  const subnav = page.locator('.cashier-subnav');
  await expect(subnav).toBeVisible();
  const button = subnav.getByRole('button', { name: label, exact: true });
  await button.click();
  await expect(button).toHaveClass(/is-active/);
  await expect(page.locator('#mobile-caixa-sidebar')).not.toBeVisible();
}

const mobileViewports = [
  { width: 360, height: 800 },
  { width: 390, height: 844 },
  { width: 412, height: 915 },
] as const;

for (const theme of ['dark', 'light'] as const) {
  for (const viewport of mobileViewports) {
    test(`topbar mobile não colide em ${viewport.width}x${viewport.height} no tema ${theme}`, async ({ page }) => {
      await page.setViewportSize(viewport);
      await openCashier(page, theme);

      const menu = page.locator('#btn-mobile-caixa-sidebar-open');
      const chat = page.locator('#btn-caixa-conversas-drawer');
      const fullscreen = page.locator('#btn-modo-pdv-fullscreen');
      const title = page.locator('.cashier-topbar h2:not(dialog h2)');

      await expect(menu).toBeVisible();
      await expect(chat).toBeVisible();
      await expect(fullscreen).toBeVisible();
      await expect(title).toHaveText('Pedidos');

      const [menuBox, titleBox, chatBox, fullscreenBox] = await Promise.all([
        rect(page, '#btn-mobile-caixa-sidebar-open'),
        rect(page, '.cashier-topbar h2:not(dialog h2)'),
        rect(page, '#btn-caixa-conversas-drawer'),
        rect(page, '#btn-modo-pdv-fullscreen'),
      ]);

      for (const target of [menuBox, chatBox, fullscreenBox]) {
        expect(target.width).toBeGreaterThanOrEqual(44);
        expect(target.height).toBeGreaterThanOrEqual(44);
      }
      expect(titleBox.width).toBeGreaterThan(20);
      expect(intersects(menuBox, titleBox)).toBe(false);
      expect(intersects(titleBox, chatBox)).toBe(false);
      expect(intersects(chatBox, fullscreenBox)).toBe(false);

      const chatBadge = page.locator('#btn-caixa-conversas-drawer [role="status"]');
      if (await chatBadge.count() > 0) {
        await expect(chatBadge).toBeVisible();
        const badgeBox = await chatBadge.boundingBox();
        expect(badgeBox).not.toBeNull();
        if (badgeBox) {
          expect(badgeBox.x + badgeBox.width).toBeLessThanOrEqual(fullscreenBox.left);
        }
      }

      const salesTabs = ['Pedidos', 'Novo pedido', 'Salão', 'Cozinha', 'Entregas', 'Acerto', 'Histórico'];
      const subnav = page.locator('.cashier-subnav');
      const subnavButtons = subnav.locator('.cashier-subnav__button');
      await expect(subnavButtons).toHaveCount(salesTabs.length);
      for (const tab of salesTabs) {
        await expect(subnav.getByRole('button', { name: new RegExp(`^${tab}(?: \\d+)?$`) })).toHaveCount(1);
      }
      for (const button of await subnavButtons.all()) {
        const buttonBox = await button.boundingBox();
        expect(buttonBox?.height ?? 0).toBeGreaterThanOrEqual(44);
      }

      await expectNoHorizontalOverflow(page);
    });
  }
}

test('topbar acomoda títulos longos de outras áreas sem colisão nem overflow', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openCashier(page, 'light');

  const longTitleAreas = [
    { nav: 'Cardápio online', expectedHeading: /Cardápio online/i },
    { nav: 'Conta & assinatura', expectedHeading: /Conta & assinatura/i },
    { nav: 'Configurações', expectedHeading: /Configurações/i },
    { nav: 'Relatórios', expectedHeading: /Relatórios/i },
    { nav: 'Estoque & compras', expectedHeading: /Estoque/i },
    { nav: 'Relacionamento', expectedHeading: /Relacionamento/i },
    { nav: 'Equipe', expectedHeading: /Equipe/i },
  ];

  for (const area of longTitleAreas) {
    await navigate(page, area.nav);
    const title = page.locator('.cashier-topbar h2:not(dialog h2)');
    await expect(title).toBeVisible();
    await expect(title).toHaveText(area.expectedHeading);

    const tools = page.getByRole('button',{name:/Ferramentas do cabeçalho/});
    if (await tools.isVisible()) {
      const menuBox = await rect(page,'#btn-mobile-caixa-sidebar-open');
      const titleBox = await rect(page,'.cashier-topbar h2:not(dialog h2)');
      const toolBox = await tools.boundingBox();
      expect(intersects(menuBox,titleBox)).toBe(false);
      expect(titleBox.right).toBeLessThanOrEqual((toolBox?.x ?? 0)+.5);
      await tools.click();
      for(const selector of ['#btn-caixa-conversas-drawer','#btn-modo-pdv-fullscreen']) {
        await expect(page.locator(selector)).toBeVisible();
        const box=await rect(page,selector);expect(box.width).toBeGreaterThanOrEqual(44);expect(box.height).toBeGreaterThanOrEqual(44);
      }
      await page.keyboard.press('Escape');
      await expectNoHorizontalOverflow(page);
      continue;
    }
    const [menuBox, titleBox, chatBox, fullscreenBox] = await Promise.all([
      rect(page, '#btn-mobile-caixa-sidebar-open'),
      rect(page, '.cashier-topbar h2:not(dialog h2)'),
      rect(page, '#btn-caixa-conversas-drawer'),
      rect(page, '#btn-modo-pdv-fullscreen'),
    ]);

    expect(menuBox.width).toBeGreaterThanOrEqual(44);
    expect(menuBox.height).toBeGreaterThanOrEqual(44);
    expect(chatBox.width).toBeGreaterThanOrEqual(44);
    expect(chatBox.height).toBeGreaterThanOrEqual(44);
    expect(fullscreenBox.width).toBeGreaterThanOrEqual(44);
    expect(fullscreenBox.height).toBeGreaterThanOrEqual(44);

    expect(intersects(menuBox, titleBox)).toBe(false);
    expect(intersects(titleBox, chatBox)).toBe(false);
    expect(intersects(chatBox, fullscreenBox)).toBe(false);

    expect(menuBox.right).toBeLessThanOrEqual(titleBox.left + 0.5);
    expect(titleBox.right).toBeLessThanOrEqual(chatBox.left + 0.5);
    expect(chatBox.right).toBeLessThanOrEqual(fullscreenBox.left + 0.5);

    await expectNoHorizontalOverflow(page);
  }
});

test('interação real mobile: abre e fecha menu principal e conversas sem quebras', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openCashier(page, 'light');

  // 1. Abrir e fechar Menu Mobile
  const menuButton = page.locator('#btn-mobile-caixa-sidebar-open');
  await menuButton.click();
  const mobileSidebar = page.locator('#mobile-caixa-sidebar');
  await expect(mobileSidebar).toBeVisible();

  // Fecha menu
  const closeSidebarBtn = page.getByRole('button', { name: 'Fechar menu' });
  await closeSidebarBtn.click();
  await expect(mobileSidebar).not.toBeVisible();

  // 2. Abrir e fechar Gaveta de Conversas
  const chatButton = page.locator('#btn-caixa-conversas-drawer');
  await chatButton.click();
  const chatPanel = page.locator('#cashier-chat-panel');
  await expect(chatPanel).toBeVisible();

  // Fecha conversas
  const closeChatBtn = page.getByRole('button', { name: 'Fechar conversas' });
  await closeChatBtn.click();
  await expect(chatPanel).not.toBeVisible();

  // 3. Navegar nas subtabs de Vendas
  for (const label of ['Novo pedido', 'Salão', 'Cozinha', 'Entregas', 'Pedidos']) {
    const tabBtn = page.locator('.cashier-subnav__button', { hasText: label });
    await tabBtn.click();
    await expect(tabBtn).toHaveClass(/is-active/);
    await expectNoHorizontalOverflow(page);
  }
});

test('configurações usam somente a navegação canônica vertical + horizontal no mobile', async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 800 });
  await openCashier(page, 'light');
  await navigate(page, 'Configurações');

  const subnav = page.locator('.cashier-subnav');
  await expect(subnav).toBeVisible();
  await expect(subnav.locator('.cashier-subnav__button')).toHaveCount(12);
  await expect(subnav.getByRole('button', { name: 'Mesas', exact: true })).toHaveClass(/is-active/);
  await expect(page.locator('.cashier-settings-tab')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Configurações do Caixa' })).toHaveCount(0);
  await expect(page.getByText('Configuração das mesas')).toBeVisible();

  // No celular, o menu abre a área; a barra superior mantém os destinos internos.
  await navigate(page, 'Configurações');
  await navigateHorizontal(page, 'Mesas');
  await expect(page.getByText('Configuração das mesas')).toBeVisible();
  await expect(page.getByText('Mesas por situação', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Mesas prontas para receber', { exact: true })).toHaveCount(0);
  await expect(page.getByText('mesas cadastradas', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-operational-state]')).toHaveCount(0);
  const addTableBtn = page.getByRole('button', { name: /Adicionar mesa/i });
  await expect(addTableBtn).toBeVisible();
  const addTableBox = await addTableBtn.boundingBox();
  expect(addTableBox?.height ?? 0).toBeGreaterThanOrEqual(44);

  await addTableBtn.click();
  await expect(page.getByRole('heading', { name: 'Adicionar mesa' })).toBeVisible();
  await page.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByRole('heading', { name: 'Adicionar mesa' })).not.toBeVisible();

  // A partir daqui a troca acontece pela faixa horizontal sem reabrir o menu.
  await navigateHorizontal(page, 'Aparência');
  const darkThemeBtn = page.getByRole('button', { name: /Escuro/ });
  await darkThemeBtn.click();
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'dark');
  const lightThemeBtn = page.getByRole('button', { name: /Claro/ });
  await lightThemeBtn.click();
  await expect(page.locator('html')).toHaveAttribute('data-koma-theme', 'light');

  const bigFontBtn = page.getByRole('button', { name: /^A\+ Grande/ });
  await bigFontBtn.click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('koma_font_size'))).toBe('grande');
  await page.getByRole('button', { name: /^A Padrão/ }).click();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('koma_font_size'))).toBe('padrao');

  await navigateHorizontal(page, 'Impressão');
  await expect(page.getByRole('region', { name: 'Monitor de impressão', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await navigateHorizontal(page, 'Atendimento');
  await expect(page.getByRole('checkbox', { name: 'Cobrar taxa de serviço' })).toBeVisible();
  await page.locator('summary').filter({ hasText: 'App do Garçom — permissões' }).click();
  await expect(page.getByRole('heading', { name: 'Permissões da equipe', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await navigateHorizontal(page, 'Atendimento');
  await expect(page.getByText('Taxa de serviço', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await navigateHorizontal(page, 'Implantação inicial');
  await expect(page.getByRole('heading', { name: 'Implantação inicial', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reabrir implantação inicial', exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  await navigateHorizontal(page, 'Integrações');
  await expect(page.getByRole('heading', { name: 'Pagamentos online' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Mercado Pago' })).toBeVisible();
  await expect(page.getByText('Conectado', { exact: true })).toBeVisible();
  await expectNoHorizontalOverflow(page);

  const topbarStyles = await page.locator('.cashier-topbar').evaluate((element) => {
    const styles = getComputedStyle(element);
    const title = element.querySelector('h2');
    return {
      background: styles.backgroundColor,
      border: styles.borderBottomColor,
      titleColor: title ? getComputedStyle(title).color : '',
    };
  });
  expect(topbarStyles.background).not.toBe('rgba(0, 0, 0, 0)');
  expect(topbarStyles.titleColor).not.toBe(topbarStyles.background);
  expect(topbarStyles.border).not.toBe(topbarStyles.background);
});

test('configurações permitem acesso direto na faixa e expansão lateral no notebook', async ({ page }) => {
  await page.setViewportSize({ width: 1366, height: 800 });
  await openCashier(page, 'dark');

  const sidebar = page.locator('.cashier-sidebar:visible');
  await sidebar.getByRole('button', { name: 'Configurações', exact: true }).click();

  const subnav = page.locator('.cashier-subnav');
  const labels = ['Mesas', 'Atendimento', 'Impressão', 'Fiscal', 'Integrações', 'Aparência', 'Implantação inicial', 'Backup', 'Segurança'];

  for (const label of [...labels,'Pessoas','Funções e acessos','Entregadores']) {
    await expect(subnav.getByRole('button', { name: label, exact: true })).toBeAttached();
  }
  await expect(sidebar.getByRole('button',{name:'Abrir subabas de Configurações'})).toHaveCount(0);
  const group=sidebar.getByRole('group',{name:'Subabas de Configurações'});
  for (const label of [...labels,'Pessoas','Funções e acessos','Entregadores']) await expect(group.getByRole('button',{name:label,exact:true})).toBeAttached();

  await navigateHorizontal(page, 'Mesas');
  await expect(sidebar.getByRole('button', { name: 'Configurações', exact: true })).toHaveAttribute('aria-current','page');
  await expect(subnav.getByRole('button',{name:'Mesas',exact:true})).toHaveAttribute('aria-current','page');
  await expect(page.getByText('Configuração das mesas')).toBeVisible();
  await expect(page.getByText('Mesas por situação', { exact: true })).toHaveCount(0);
  await expect(page.getByText('Mesas prontas para receber', { exact: true })).toHaveCount(0);
  await expect(page.locator('[data-operational-state]')).toHaveCount(0);
  await expect(page.locator('.cashier-settings-tab')).toHaveCount(0);
  await expectNoHorizontalOverflow(page);
});

test('menu lateral marca somente a área atual ao trocar de Cardápio online para Caixa', async ({ page }) => {
  await openCashier(page, 'light');
  const sidebar = page.locator('.cashier-sidebar:visible');
  for (const [area, subTab] of [['Cardápio online', 'Loja e aparência'], ['Caixa', 'Turno atual']]) {
    await navigate(page, area);
    await expect(page.locator('.cashier-subnav [aria-current="page"]')).toHaveText(subTab);
    if (!await sidebar.isVisible()) await page.getByRole('button', { name: 'Abrir menu principal' }).click();
    await expect(sidebar.getByRole('button', { name: area, exact: true })).toHaveAttribute('aria-current', 'page');
    await expect(sidebar.locator('.cashier-nav-item[aria-current]')).toHaveCount(1);
    if((page.viewportSize()?.width ?? 0)>=1024) await expect(sidebar.locator('.cashier-nav-child[aria-current=page]')).toHaveText(subTab);
  }
});

for (const width of [320, 360, 390] as const) for (const size of ['padrao','grande','gigante'] as const) {
  test(`guias de vendas em ${width}px com texto ${size} mantêm conteúdo sem colisão e verde selecionado`, async ({ page }, info) => {
    test.skip(info.project.name !== 'mobile-390');
    await page.setViewportSize({width,height:844});
    await page.addInitScript(size => localStorage.setItem('koma_font_size',size), size);
    await openCashier(page,'dark');
    const nav = page.locator('.cashier-subnav');
    const active = nav.locator('.cashier-subnav__button.is-active');
    await expect(active).toHaveCSS('background-color','rgb(131, 227, 198)');
    expect(await active.evaluate(el=>getComputedStyle(el).boxShadow)).not.toBe('none');
    const geometry = await nav.locator('.cashier-subnav__button').evaluateAll(buttons => buttons.map(button => {
      const box=button.getBoundingClientRect();
      const bounds=Array.from(button.children).filter(child=>!(child as HTMLElement).classList.contains('cashier-marker')).map(child=>child.getBoundingClientRect());
      return {left:box.left,right:box.right, fits:bounds.every(child=>child.left>=box.left-1&&child.right<=box.right+1)};
    }));
    expect(geometry.every(item=>item.fits)).toBe(true);
    expect(geometry.every((item,index)=>index===0||item.left>=geometry[index-1].right-1)).toBe(true);
    const last=nav.getByRole('button',{name:'Histórico',exact:true});
    await last.focus();
    await expect(last).toBeInViewport({ratio:1});
    await expectNoHorizontalOverflow(page);
  });
}
