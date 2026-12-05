import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const source = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8');

const activation = source('../src/components/CaixaAtivarPage.tsx');
const onboarding = source('../src/components/onboarding/FirstAccessOnboarding.tsx');
const main = source('../src/main.tsx');
const unifiedEntry = source('../src/components/auth/UnifiedOperationalEntry.tsx');
const navigation = source('../src/components/caixa/navigation/useCashierNavigation.ts');
const onlineMenu = source('../src/components/caixa/online-menu/CashierOnlineMenu.tsx');
const routeComposition = source('../backend/app/routes/__init__.py');
const desktopSidebar = source('../src/components/caixa/navigation/CashierDesktopSidebar.tsx');
const mobileSidebar = source('../src/components/caixa/navigation/CashierMobileSidebar.tsx');
const onboardingShortcut = source('../src/components/caixa/navigation/CashierOnboardingShortcut.tsx');
const sidebarSearch = source('../src/components/caixa/navigation/CashierSidebarSearch.tsx');
const cashierSettings = source('../src/components/caixa/settings/CashierSettings.tsx');
const integrationsSettings = source('../src/components/caixa/settings/CashierIntegrationsSettings.tsx');
const releaseModal = source('../src/super-admin/SuperAdminReleaseModal.tsx');

test('invited administrators enter the cashier immediately after saving their credentials', () => {
  assert.match(activation, /saveOperatorSession\(accessToken, sessionUser\)/);
  assert.match(activation, /window\.location\.replace\(userRole === 'garcom' \? '\/\?view=garcom' : '\/\?view=caixa'\)/);
});

test('configured restaurants prioritize function search and can resume setup from settings', () => {
  assert.match(activation, /getOperatorSession\('caixa'\)/);
  assert.match(activation, /resumeRequested/);
  assert.match(activation, /Voltar para a implantação inicial/);
  assert.match(onboardingShortcut, /\/ativar\?resume=1/);
  assert.match(onboardingShortcut, /removeItem\(ONBOARDING_SETUP_MODE_KEY\)/);
  assert.match(desktopSidebar, /<CashierSidebarSearch/);
  assert.match(mobileSidebar, /<CashierSidebarSearch/);
  assert.match(sidebarSearch, /Buscar tela ou função\.\.\./);
  assert.match(sidebarSearch, /handleSidebarNavigation/);
  assert.match(cashierSettings, /activeSubTab === 'implantacao'/);
  assert.match(cashierSettings, /Implantação inicial/);
  assert.match(cashierSettings, /\/ativar\?resume=1/);
  assert.match(cashierSettings, /removeItem\(ONBOARDING_SETUP_MODE_KEY\)/);
});

test('required onboarding persists and waits for explicit KÔMA release', () => {
  assert.match(onboarding, /Complete os quatro itens essenciais/);
  assert.match(onboarding, /configurationComplete/);
  assert.match(onboarding, /Sua parte está concluída/);
  assert.match(onboarding, /Aguardando KÔMA/);
  assert.match(onboarding, /status será atualizado automaticamente/);
  assert.match(onboarding, /setInterval/);
  assert.doesNotMatch(onboarding, /\/api\/onboarding\/start-trial/);
  assert.match(onboarding, /sessionStorage\.setItem\(ONBOARDING_SETUP_MODE_KEY, '1'\)/);
  assert.match(onboarding, /sessionStorage\.removeItem\(ONBOARDING_SETUP_MODE_KEY\)/);
});

test('setup mode exposes practical configuration without exposing normal operation', () => {
  assert.match(navigation, /isCashierSetupTargetAllowed/);
  assert.match(navigation, /Esta área será liberada depois da implantação inicial/);
  assert.doesNotMatch(navigation, /SETUP_DIRECT_TABS/);
  assert.match(desktopSidebar, /getCashierSetupSidebarGroupsForPlan/);
  assert.match(desktopSidebar, /Configure o que o restaurante precisa para o primeiro turno/);
  assert.match(desktopSidebar, /<CashierOnboardingShortcut/);
  assert.match(mobileSidebar, /getCashierSetupSidebarGroupsForPlan/);
  assert.match(mobileSidebar, /Configure o essencial para o primeiro turno/);
  assert.match(mobileSidebar, /<CashierOnboardingShortcut mobile/);
  assert.match(onboardingShortcut, /Abrir configuração fiscal/);
  assert.match(onboardingShortcut, /setItem\('koma_active_tab', 'impressao_salao'\)/);
  assert.match(onboardingShortcut, /setItem\('koma_active_subtab', 'fiscal'\)/);
  assert.match(onboardingShortcut, /window\.location\.href = '\/\?view=caixa'/);
  assert.match(integrationsSettings, /CashierFiscalSettings/);
  assert.match(integrationsSettings, /section === 'fiscal'/);
});

test('initial setup reuses cashier screens and sends provider setup to KÔMA Pagamentos', () => {
  assert.match(onboarding, /subTab: 'cardapio_perfil'/);
  assert.match(onboarding, /subTab: 'cardapio_pedidos'/);
  assert.match(onboarding, /openCashierAt\('impressao_salao', 'integracoes', true\)/);
  assert.match(onlineMenu, /cardapio_perfil: 'perfil'/);
  assert.match(onlineMenu, /cardapio_pedidos: 'pedidos'/);
  assert.match(onlineMenu, /cardapio_pagamentos: 'pagamentos'/);
  assert.match(onlineMenu, /setActiveTab\('impressao_salao'\)/);
  assert.match(onlineMenu, /setActiveSubTab\('integracoes'\)/);
});

test('both cashier entries mount the operational app independently of readiness', () => {
  assert.match(main, /<App initialPortal="caixa"/);
  assert.match(unifiedEntry, /<OperationalAppBridge key={activePortal} portal={activePortal}/);
  for (const entry of [main, unifiedEntry]) {
    assert.doesNotMatch(entry, /FirstAccessOnboarding|OnboardingOperationalBoundary|onboarding\/status/);
  }
});

test('resume route fails safely when the browser no longer has an admin session', () => {
  assert.match(activation, /Entre novamente para continuar/);
  assert.match(activation, /A implantação inicial continua salva/);
  assert.match(activation, /window\.location\.href = '\/\?view=caixa'/);
});

test('onboarding status request cannot trap first access in infinite loading', () => {
  assert.match(onboarding, /const ONBOARDING_LOAD_TIMEOUT_MS = 10_000/);
  assert.match(onboarding, /const controller = new AbortController\(\)/);
  assert.match(onboarding, /setTimeout\(\(\) => controller\.abort\(\), ONBOARDING_LOAD_TIMEOUT_MS\)/);
  assert.match(onboarding, /signal: controller\.signal/);
  assert.match(onboarding, /A implantação demorou para responder/);
  assert.match(onboarding, /clearTimeout\(timeoutId\)/);
});

test('first access confirms the tenant operation profile without mutating catalog automatically', () => {
  assert.match(onboarding, /Confirme o tipo de operação/);
  assert.match(onboarding, /Tipo atual:/);
  assert.match(onboarding, /produtos, preços e complementos são preservados/);
  assert.match(onboarding, /\/api\/onboarding\/operation-profile/);
  assert.match(onboarding, /Pizzaria/);
  assert.match(onboarding, /Marmitaria \/ Quentinhas/);
  assert.match(onboarding, /Perfil do restaurante/);
  assert.match(onboarding, /operation_profile: operationProfile/);
});

test('dine-in setup can bootstrap standard tables without destructive synchronization', () => {
  assert.match(onboarding, /Configure o salão/);
  assert.match(onboarding, /\/api\/onboarding\/tables\/bootstrap/);
  assert.match(onboarding, /Quantidade de mesas/);
  assert.match(onboarding, /Lugares por mesa/);
  assert.match(onboarding, /Mesa 1, Mesa 2 e assim por diante/);
  assert.match(onboarding, /nenhuma mesa é apagada por este atalho/);
  assert.match(onboarding, /openCashierAt\('impressao_salao', 'mesas', true\)/);
  assert.match(onboarding, /snapshot\.operations\.orderTypes\.includes\('consumo_local'\)/);
});

test('Super Admin release cockpit can perform the same audited salon bootstrap', () => {
  assert.match(releaseModal, /Atalho de implantação do salão/);
  assert.match(releaseModal, /\/tables\/bootstrap/);
  assert.match(releaseModal, /Motivo da alteração/);
  assert.match(releaseModal, /CRIAR \/ COMPLETAR MESAS/);
  assert.match(releaseModal, /Mesas cadastradas:/);
  assert.match(releaseModal, /Tipo de operação:/);
});

test('onboarding offers practical first-turn setup shortcuts based on context', () => {
  assert.match(onboarding, /Preparar a operação/);
  assert.match(onboarding, /Deixe o primeiro turno pronto/);
  assert.match(onboarding, /Equipe e acessos/);
  assert.match(onboarding, /App do Garçom/);
  assert.match(onboarding, /Taxa de serviço/);
  assert.match(onboarding, /Formas de pagamento/);
  assert.match(onboarding, /Configurar entrega/);
  assert.match(onboarding, /Configurar impressão/);
  assert.match(onboarding, /Fiscal e integrações/);
  assert.match(onboarding, /dineInEnabled/);
  assert.match(onboarding, /deliveryEnabled/);
  assert.match(onboarding, /subscriptionHasFeature\(planId, 'printing'\)/);
  assert.match(onboarding, /openCashierAt\(action\.tab, action\.subTab, true\)/);
});

test('onboarding uses canonical server progress, canonical modes and optional KÔMA Pagamentos', () => {
  assert.match(onboarding, /\/api\/onboarding\/status/);
  for (const label of [
    'Complete os dados do restaurante',
    'Defina os horários de funcionamento',
    'Publique o primeiro produto',
    'Pode configurar depois',
    'Validação antes do primeiro turno',
  ]) {
    assert.match(onboarding, new RegExp(label));
  }
  assert.match(onboarding, /daysRemaining/);
  assert.match(onboarding, /Salvar modalidades/);
  assert.match(onboarding, /Modalidades salvas/);
  assert.match(onboarding, /order_types/);
  assert.match(onboarding, /Nenhum provedor conectado/);
  assert.match(onboarding, /conecte Mercado Pago ou PagBank/);
  assert.doesNotMatch(onboarding, /chave Pix própria/);
  assert.match(onboarding, /Novos pedidos online dependem do caixa aberto/);
  assert.match(onboarding, /assinatura KÔMA é cobrada separadamente/);
  assert.match(onboarding, /pedido de teste continua disponível como validação opcional/);
});

test('onboarding route is composed once into the existing root router', () => {
  assert.match(routeComposition, /from \.onboarding import router as _onboarding_router/);
  assert.match(routeComposition, /_root_router\.router\.include_router\(_onboarding_router\)/);
});


test('progressive onboarding answers the 3 core questions and allows safe cart simulation in preparation mode', () => {
  const cardapioPage = source('../src/cardapio/CardapioPage.tsx');
  assert.match(onboarding, /Já consigo entrar e configurar\?/);
  assert.match(onboarding, /Já posso iniciar legitimamente meus sete dias\?/);
  assert.match(onboarding, /O que posso completar mais tarde\?/);
  assert.match(onboarding, /provisionalPreparation/);
  assert.match(cardapioPage, /availabilitySource === "provisional_preparation"/);
  assert.match(cardapioPage, /cartAssemblyEnabled = orderingEnabled \|\| isPreparationSimulation/);
});
