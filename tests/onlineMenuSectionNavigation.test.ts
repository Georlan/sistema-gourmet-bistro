import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import { getCashierNavigationItem, getCashierNavigationTarget } from '../src/components/caixa/navigation/cashierNavigation';
import { resolveOnlineChannelPaymentSummary } from '../src/components/caixa/settings/ChannelPaymentMethodsPanel';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

test('Cardápio online espelha as 5 funções canônicas na navegação responsiva e preserva rotas de compatibilidade', () => {
  const online = getCashierNavigationItem('cardapio_digital');
  assert.deepEqual(
    online?.children?.filter((child) => !child.navigationHidden).map((child) => child.label),
    ['Loja e aparência', 'Horários e pedidos', 'Entrega', 'Recebimento', 'Divulgação', 'Divulgação e pixels', 'Agendamento'],
  );
  const recebimentoChild = online?.children?.find((child) => child.id === 'online_pagamentos');
  assert.ok(recebimentoChild?.searchAliases?.includes('pagamentos'));
  assert.ok(recebimentoChild?.searchAliases?.includes('formas de pagamento'));
  assert.ok(recebimentoChild?.searchAliases?.includes('recebimento'));
  assert.deepEqual(
    online?.children?.filter((child) => child.navigationHidden).map((child) => child.id),
    ['online_marca'],
  );
  assert.deepEqual(getCashierNavigationTarget('online_perfil'), { tab: 'cardapio_digital', subTab: 'cardapio_perfil' });
  assert.deepEqual(getCashierNavigationTarget('online_marca'), { tab: 'cardapio_digital', subTab: 'cardapio_marca' });
  assert.deepEqual(getCashierNavigationTarget('online_bloqueios'), { tab: 'clientes', subTab: 'bloqueios' });
  assert.deepEqual(getCashierNavigationTarget('clientes_bloqueios'), { tab: 'clientes', subTab: 'bloqueios' });
  assert.deepEqual(getCashierNavigationTarget('online_entrega'), { tab: 'cardapio_digital', subTab: 'cardapio_entrega' });
  assert.deepEqual(getCashierNavigationTarget('online_pagamentos'), { tab: 'cardapio_digital', subTab: 'cardapio_pagamentos' });
  assert.deepEqual(getCashierNavigationTarget('online_divulgacao'), { tab: 'cardapio_digital', subTab: 'cardapio_qr_links' });

  const onlineMenu = source('../src/components/caixa/online-menu/CashierOnlineMenu.tsx');
  assert.doesNotMatch(onlineMenu, /CompactOnlineMenuNavigation|detailsByWorkspace|workspaceBySection/);

  const caixa = source('../src/components/CaixaPanel.tsx');
  assert.match(caixa, /<CashierSubNavigation/);
  assert.match(caixa, /activeTab === 'cardapio_digital'/);
  assert.doesNotMatch(caixa, /cashier-subnav__mobile-select/);
  assert.doesNotMatch(caixa, /activeTab === 'cardapio_digital' && 'hidden'/);
});

test('Configurações também espelha filhos verticais na subnavegação horizontal', () => {
  const caixa = source('../src/components/CaixaPanel.tsx');
  assert.match(caixa, /<CashierSubNavigation/);
});

test('CashierOnlineMenu routes channel concerns to their canonical owners', () => {
  const onlineMenu = source('../src/components/caixa/online-menu/CashierOnlineMenu.tsx');
  assert.match(onlineMenu, /OnlineMenuOrdersSettings/);
  assert.match(onlineMenu, /OnlineMenuDeliverySettings/);
  assert.match(onlineMenu, /OnlineMenuPaymentSettings/);
  assert.match(onlineMenu, /OnlineMenuQrLinks/);
  assert.match(onlineMenu, /cardapio_perfil/);
  assert.match(onlineMenu, /cardapio_pedidos/);
  assert.match(onlineMenu, /cardapio_marca/);
  assert.match(onlineMenu, /cardapio_entrega/);
  assert.match(onlineMenu, /cardapio_pagamentos/);
  assert.match(onlineMenu, /cardapio_qr_links/);
  assert.match(onlineMenu, /setActiveTab\('impressao_salao'\)/);
  assert.match(onlineMenu, /setActiveSubTab\('integracoes'\)/);
});

test('Cardápio online prefere o domínio público canônico do tenant', () => {
  const onlineMenu = source('../src/components/caixa/online-menu/CashierOnlineMenu.tsx');
  assert.match(onlineMenu, /resolveKomaHost\(\)/);
  assert.match(onlineMenu, /resolvedHost\.kind === 'tenant'/);
  assert.match(onlineMenu, /getTenantPublicMenuUrl\(resolvedHost\.tenantSlug\)/);

  const hostDomain = source('../src/domain/komaHost.ts');
  assert.match(hostDomain, /return `https:\/\/\$\{clean\}\.komafood\.com\.br\/`/);
});

test('Links do cardápio não geram IDs nem reutilizam slug de outro restaurante', () => {
  const menu = source('../src/components/caixa/online-menu/CashierOnlineMenu.tsx');
  const catalog = source('../src/components/caixa/catalog/CashierCatalog.tsx');
  const hook = source('../src/components/caixa/online-menu/usePublicMenuSlug.ts');

  assert.doesNotMatch(menu, /\/cardapio\?restaurante_id=/);
  assert.doesNotMatch(catalog, /\/cardapio\?restaurante_id=/);
  assert.match(menu, /\/c\/\$\{encodeURIComponent\(configuredSlug\)\}/);
  assert.match(catalog, /usePublicMenuSlug\(/);
  assert.match(catalog, /\/c\/\$\{encodeURIComponent\(configuredSlug\)\}/);
  assert.match(hook, /menuIdentity\.restaurantId === restaurantId/);
});

test('Cardápio online mantém apenas fluxos canônicos sem atalhos paralelos de cupom ou fidelidade', () => {
  const onlineMenu = source('../src/components/caixa/online-menu/CashierOnlineMenu.tsx');
  assert.doesNotMatch(onlineMenu, /id="online-menu-growth-shortcuts"/);
  assert.doesNotMatch(onlineMenu, /id="online-menu-open-coupons"/);
  assert.doesNotMatch(onlineMenu, /id="online-menu-open-loyalty"/);
  assert.doesNotMatch(onlineMenu, /openCustomerTool/);
  assert.doesNotMatch(onlineMenu, /fetch\([^\n]*(?:cupons|fidelidade)/i);
});

test('Pedidos online keeps hours as restaurant setup and does not own payment or delivery configuration', () => {
  const orders = source('../src/components/caixa/online-menu/OnlineMenuOrdersSettings.tsx');
  assert.match(orders, /status_override/);
  assert.match(orders, /horarios_funcionamento/);
  assert.match(orders, /ONBOARDING_SETUP_MODE_KEY/);
  assert.match(orders, /Horários do cardápio online/);
  assert.doesNotMatch(orders, /O cardápio fica disponível para consulta e aceita pedidos quando o caixa está aberto e sincronizado/);
  assert.doesNotMatch(orders, /formas_pagamento_aceitas/);
  assert.doesNotMatch(orders, /tabela_taxas_bairros/);
  assert.doesNotMatch(orders, /\/caixa\/configuracoes/);
});

test('Entrega e retirada persists through ConfiguracaoRestaurante without summary repetition', () => {
  const delivery = source('../src/components/caixa/online-menu/OnlineMenuDeliverySettings.tsx');
  assert.match(delivery, /\/caixa\/configuracoes/);
  assert.match(delivery, /Taxas de Entrega por Bairro/);
  assert.match(delivery, /Delivery ativo/);
  assert.doesNotMatch(delivery, /Defina taxa padrão, bairros atendidos/);
  assert.match(delivery, /delivery_ativo/);
  assert.match(delivery, /pedido_minimo/);
  assert.match(delivery, /pedido_minimo_retirada/);
  assert.match(delivery, /frete_gratis_valor/);
  assert.match(delivery, /tabela_taxas_bairros/);
  assert.match(delivery, /Pedido mínimo para entrega \(R\$\)/);
  assert.match(delivery, /Pedido mínimo para retirada/);
  assert.match(delivery, /Frete grátis a partir de \(R\$\)/);
  assert.doesNotMatch(delivery, /Resumo das regras de entrega/);
  assert.doesNotMatch(delivery, /currencyFormatter\.format\(fixedFeeAmount\)/);
  assert.doesNotMatch(delivery, /\/api\/cardapio-digital\/config/);
  assert.equal((delivery.match(/Frete grátis a partir de \(R\$\)/g) || []).length, 1);
});

test('Recebimento edits channel methods as single source of truth while technical provider management stays in Sistema', () => {
  const payments = source('../src/components/caixa/online-menu/OnlineMenuPaymentSettings.tsx');
  const channelPanel = source('../src/components/caixa/settings/ChannelPaymentMethodsPanel.tsx');
  const cashierSettings = source('../src/components/caixa/settings/CashierSettings.tsx');
  assert.match(payments, /formas_pagamento_aceitas/);
  assert.match(payments, /pagamento_online_ativo/);
  assert.match(payments, /onManageIntegrations/);
  assert.match(payments, /InPersonPaymentChannelSection/);
  assert.doesNotMatch(payments, /Defina as formas de pagamento aceitas por canal/);
  assert.doesNotMatch(payments, /Ver cardápio/);
  assert.doesNotMatch(payments, /MercadoPagoConnectionCard/);
  assert.match(channelPanel, /Balcão e mesa/);
  assert.match(channelPanel, /Cardápio online/);
  assert.match(channelPanel, /Gerenciar em Recebimento/);
  assert.doesNotMatch(channelPanel, /<input\s+type="checkbox"/);
  assert.match(cashierSettings, /ChannelPaymentMethodsSummary/);
  assert.match(cashierSettings, /setActiveSubTab\('cardapio_pagamentos'\)/);
});

test('ChannelPaymentMethodsSummary matches getCheckoutPaymentMethods when Pix is configured without online provider', () => {
  assert.deepEqual(
    resolveOnlineChannelPaymentSummary(['Pix'], false),
    { activeCheckoutMethods: [], pixPendingProvider: true },
  );
  assert.deepEqual(
    resolveOnlineChannelPaymentSummary(['Pix', 'Dinheiro'], false),
    { activeCheckoutMethods: ['dinheiro'], pixPendingProvider: true },
  );
  assert.deepEqual(
    resolveOnlineChannelPaymentSummary(['Pix', 'Dinheiro'], true),
    { activeCheckoutMethods: ['pix', 'dinheiro'], pixPendingProvider: false },
  );
});

test('QR & links derives one public URL and renders QR locally', () => {
  const qr = source('../src/components/caixa/online-menu/OnlineMenuQrLinks.tsx');
  assert.match(qr, /new URL\(publicMenuUrl, window\.location\.origin\)/);
  assert.match(qr, /QRCodeSVG/);
  assert.match(qr, /navigator\.clipboard\.writeText/);
  assert.match(qr, /navigator\.share/);
  assert.match(qr, /download = 'koma-cardapio-qr\.svg'/);
  assert.doesNotMatch(qr, /Endereço oficial único para mesa, balcão/);
  assert.doesNotMatch(qr, /quickchart|qrserver|googleapis|fetch\(/i);
});

test('CardapioDigitalSettingsPanel remains caller-controlled for profile and brand', () => {
  const panel = source('../src/components/cardapio/CardapioDigitalSettingsPanel.tsx');
  assert.match(panel, /activeSection/);
  assert.match(panel, /onSectionChange/);
  assert.match(panel, /onOpenSharing/);
  assert.doesNotMatch(panel, /Loja e aparência/);
  assert.match(panel, /1\. Dados da loja/);
  assert.match(panel, /online-menu-brand-section/);
  assert.doesNotMatch(panel, /QRCodeSVG|Abrir cardápio publicado|qrDialog/);
  assert.match(panel, /Ir para Divulgação \(link e QR\)/);
  assert.match(panel, /Frase curta exibida logo abaixo do nome no topo do cardápio\./);
  assert.match(panel, /Texto institucional exibido na aba/);
  assert.match(panel, /Dados, logo, capa e cor são publicados juntos ao salvar\./);
  assert.doesNotMatch(panel, /useState<SettingsTab>\('perfil'\)/);
  assert.doesNotMatch(panel, /bg-\[#090a0f\]|text-white|bg-white|backdrop-blur/);
});

test('CashierOnlineMenu keeps Promoções outside store form and routes sharing to Divulgação', () => {
  const onlineMenu = source('../src/components/caixa/online-menu/CashierOnlineMenu.tsx');
  assert.doesNotMatch(onlineMenu, /online-menu-promotions-shortcut-title|Promoções, vitrine e benefícios/);
  assert.doesNotMatch(onlineMenu, /Configurar cupons|Configurar fidelidade/);
  assert.match(onlineMenu, /onOpenSharing=\{\(\) => setActiveSubTab\('cardapio_qr_links'\)\}/);
  assert.match(onlineMenu, /Cardápio → Promoções e vitrine/);
});

test('CardapioProdutosTab and CashierCatalog adhere to KÔMA semantic tokens without hardcoded slate/white/blur', () => {
  const produtosTab = source('../src/components/cardapio/CardapioProdutosTab.tsx');
  assert.doesNotMatch(produtosTab, /\bbg-white\b|\bbg-slate-|\btext-slate-|\bborder-slate-|dark:bg-\[#|backdrop-blur/);

  const catalog = source('../src/components/caixa/catalog/CashierCatalog.tsx');
  assert.doesNotMatch(catalog, /backdrop-blur/);
});
