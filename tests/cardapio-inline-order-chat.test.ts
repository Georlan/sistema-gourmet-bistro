import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');
const drawer = source('../src/cardapio/components/CardapioOrdersDrawer.tsx');
const panel = source('../src/cardapio/components/CardapioOrderChatPanel.tsx');
const v2 = source('../src/cardapio/v2/MenuV2Experience.tsx');
const dock = source('../src/cardapio/v2/MenuBottomDock.tsx');
const svgAssets = source('../src/cardapio/v2/MenuSvgAssets.tsx');
const customIcons = source('../src/cardapio/components/KomaPublicIcons.tsx');
const chatPolish = source('../src/cardapio/cardapioChatPolish.css');
const viewportSpec = source('../e2e/cardapio-chat-viewports.spec.ts');
const legacyTracking = source('../src/cardapio/OrderTrackingPage.tsx');
const emergencyControl = source('../src/components/caixa/online-menu/OnlineOrderEmergencyControl.tsx');

test('chat do pedido permanece dentro do cardapio em vez de navegar para outra pagina', () => {
  assert.match(drawer, /openChat\(order\.id\)/);
  assert.match(drawer, /setChatOrderId\(orderId\)/);
  assert.match(drawer, /<CardapioOrderChatPanel/);
  assert.doesNotMatch(drawer, /href=\{order\.tracking_url \|\| `\/acompanhar\//);
});

test('painel lateral oferece timeline, historico e envio de mensagem', () => {
  assert.match(panel, /api\/cardapio\/pedidos\/acompanhar/);
  assert.match(panel, /new EventSource/);
  assert.match(panel, /\/messages/);
  assert.match(panel, /Conversa com o restaurante/);
  assert.match(panel, /orderProgress\(state\)/);
});

test('fallback do chat nao gera polling com a aba oculta e reconcilia ao voltar', () => {
  assert.match(panel, /const fallbackTick = \(\) => \{/);
  assert.match(panel, /document\.visibilityState === "visible"\) void refresh\(\)/);
  assert.match(panel, /window\.setInterval\(fallbackTick, 15000\)/);
  assert.match(panel, /document\.addEventListener\("visibilitychange", handleFallbackVisibility\)/);
  assert.match(panel, /fallbackInterval !== null[\s\S]*void refresh\(\)/);
  assert.match(panel, /document\.removeEventListener\("visibilitychange", handleFallbackVisibility\)/);
});

test('navegacao publica deixa o retorno ao pedido e chat explicito', () => {
  assert.match(v2, /aria-label="Ver pedidos"/);
  assert.match(v2, /onOrdersClick/);
  assert.match(dock, /id: "orders", label: "Pedidos"/);
});

test('navegacao publica usa a familia de icones autorais do KOMA sem trocar a semantica da sacola', () => {
  assert.match(v2, /MenuSearchGlyph/);
  assert.match(v2, /MenuBagGlyph/);
  assert.match(v2, /MenuCategoriesGlyph/);
  assert.match(dock, /MenuHomeGlyph/);
  assert.match(dock, /MenuOrdersGlyph/);
  assert.match(dock, /MenuBagGlyph/);
  assert.match(dock, /MenuAccountGlyph/);
  assert.doesNotMatch(v2, /\b(?:MessageCircle|Search|ShoppingBag)\b[\s\S]*from "lucide-react"/);
  assert.match(svgAssets, /stroke="currentColor"/);
  assert.match(customIcons, /stroke="currentColor"/);
  assert.match(customIcons, /var\(--color-brand-primary\)/);
});

test('painel e drawer compartilham a linguagem KOMA e preservam mobile sem overflow', () => {
  assert.match(panel, /KomaOrderChatIcon/);
  assert.doesNotMatch(panel, /\bMessageCircle\b[\s\S]*from "lucide-react"/);
  assert.match(panel, /cardapioChatPolish\.css/);
  assert.match(chatPolish, /#floating-order-chat-trigger/);
  assert.match(chatPolish, /max-width:\s*min\(22rem,\s*calc\(100vw - 2rem\)\)/);
  assert.match(chatPolish, /@media \(max-width: 480px\)/);
  assert.match(chatPolish, /#orders-drawer-panel[\s\S]*width:\s*100vw/);
  assert.match(chatPolish, /prefers-reduced-motion/);
});

test('regressao de viewport cobre desktop e celulares estreitos sem rede real', () => {
  assert.match(viewportSpec, /desktop.*1280.*800/s);
  assert.match(viewportSpec, /mobile-390.*390.*844/s);
  assert.match(viewportSpec, /mobile-320.*320.*720/s);
  assert.match(viewportSpec, /expectInsideViewport/);
  assert.match(viewportSpec, /scrollWidth - document\.documentElement\.clientWidth/);
  assert.match(viewportSpec, /page\.route\(`\$\{API_ORIGIN\}\/\*\*`/);
  assert.match(viewportSpec, /sessionStorage\.setItem\('koma_active_orders'/);
});

test('link legado de acompanhamento restaura o pedido e volta ao cardapio', () => {
  assert.match(legacyTracking, /saveStoredOrder\(/);
  assert.match(legacyTracking, /window\.location\.replace\(/);
  assert.match(
    legacyTracking,
    /\/cardapio\?restaurante_id=\$\{encodeURIComponent\(String\(restauranteId\)\)\}/,
  );
  assert.match(legacyTracking, /#koma-order=\$\{encodeURIComponent\(pedidoId\)\}/);
  assert.match(legacyTracking, /aria-busy="true"/);
  assert.doesNotMatch(legacyTracking, /LINHA DO TEMPO AO VIVO/);
});

test('modal deixa explicito que somente o cardapio online sera pausado', () => {
  const ordersSettings = readFileSync(
    'src/components/caixa/online-menu/OnlineMenuOrdersSettings.tsx',
    'utf8',
  );
  assert.match(ordersSettings, /createPortal\(/);
  assert.match(ordersSettings, /document\.body/);
  assert.match(ordersSettings, /z-\[9999\]/);
  assert.match(ordersSettings, /Pausar cardápio online/);
  assert.match(ordersSettings, /Pedidos recebidos e conversas continuam ativos/);
  assert.match(ordersSettings, /Só novas compras no cardápio ficam suspensas/);
  assert.doesNotMatch(emergencyControl, /createPortal\(/);
});
