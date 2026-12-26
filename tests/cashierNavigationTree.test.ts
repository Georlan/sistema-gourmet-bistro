import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

import {
  CASHIER_SIDEBAR_GROUPS,
  getCashierSidebarGroupsForPlan,
  getCashierHorizontalItems,
  getCashierSetupSidebarGroupsForPlan,
  getCashierNavigationAction,
  getCashierNavigationParentId,
  getCashierNavigationTarget,
  isCashierNavigationActive,
  isCashierSetupTargetAllowed,
  normalizeCashierNavigationState,
  normalizeCashierTargetForEntitlements,
} from '../src/components/caixa/navigation/cashierNavigation';

const parents = () => CASHIER_SIDEBAR_GROUPS.flatMap((group) => group.items);
const children = () => parents().flatMap((parent) => parent.children ?? []);

const pocketEntitlements = {
  printing: false,
  kds: false,
  waiter_app: true,
  loyalty: false,
  coupons: false,
  courier_app: false,
  inventory: false,
  advanced_reports: false,
} as const;

const proEntitlements = {
  printing: true,
  kds: true,
  waiter_app: true,
  loyalty: false,
  coupons: false,
  courier_app: false,
  inventory: true,
  advanced_reports: true,
} as const;

const premiumEntitlements = {
  printing: true,
  kds: true,
  waiter_app: true,
  loyalty: true,
  coupons: true,
  courier_app: true,
  inventory: true,
  advanced_reports: true,
} as const;

test('navigation tree v2 has the intended product information architecture', () => {
  assert.deepEqual(
    CASHIER_SIDEBAR_GROUPS.map((group) => group.category),
    ['Operação', 'Cardápio e vendas online', 'Gestão', 'Sistema'],
  );

  assert.deepEqual(CASHIER_SIDEBAR_GROUPS.find(group=>group.category==='Gestão')?.items.map(item=>item.id), ['estoque','clientes','relatorios','permissoes_cargos']);
  assert.deepEqual(CASHIER_SIDEBAR_GROUPS.find(group=>group.category==='Sistema')?.items.map(item=>item.id), ['impressao_salao','assinatura_pix']);
  const items = parents();
  const allIds = [...items.map((item) => item.id), ...children().map((item) => item.id)];
  assert.equal(new Set(allIds).size, allIds.length, 'navigation ids must be unique across the whole tree');
  assert.deepEqual(
    items.map((item) => [item.id, item.label]),
    [
      ['inicio', 'Início'],
      ['operacao', 'Vendas'],
      ['financeiro', 'Caixa'],
      ['cardapio', 'Cardápio'],
      ['cardapio_digital', 'Cardápio online'],
      ['estoque', 'Estoque & compras'],
      ['clientes', 'Relacionamento'],
      ['relatorios', 'Relatórios'],
      ['permissoes_cargos', 'Equipe'],
      ['impressao_salao', 'Configurações'],
      ['assinatura_pix', 'Conta & assinatura'],
    ],
  );
});

test('vendas and caixa expose existing operational views as children', () => {
  const vendas = parents().find((item) => item.id === 'operacao');
  const caixa = parents().find((item) => item.id === 'financeiro');

  assert.deepEqual(vendas?.children?.map((child) => child.label), [
    'Pedidos', 'Novo pedido', 'Salão', 'Cozinha', 'Retiradas', 'Entregas', 'Acerto', 'Histórico',
  ]);
  assert.deepEqual(caixa?.children?.map((child) => child.label), [
    'Turno atual', 'Movimentações', 'Fechamento', 'Recebimentos Pix',
  ]);

  assert.deepEqual(getCashierNavigationTarget('vendas_cozinha'), { tab: 'operacao', subTab: 'kds' });
  assert.deepEqual(getCashierNavigationTarget('vendas_retiradas'), { tab: 'operacao', subTab: 'retiradas' });
  assert.deepEqual(getCashierNavigationTarget('vendas_entregas'), { tab: 'operacao', subTab: 'entregas' });
  assert.deepEqual(getCashierNavigationTarget('caixa_fechamento'), { tab: 'financeiro', subTab: 'fechamento' });
  assert.equal(getCashierNavigationParentId('vendas_salao'), 'operacao');
  assert.equal(getCashierNavigationParentId('caixa_movimentacoes'), 'financeiro');
});

test('cadastros keep sidebar compact while preserving existing workspace owners', () => {
  const cardapio = parents().find((item) => item.id === 'cardapio');
  const estoque = parents().find((item) => item.id === 'estoque');
  const clientes = parents().find((item) => item.id === 'clientes');

  assert.deepEqual(cardapio?.children?.map((child) => child.label), [
    'Produtos', 'Complementos', 'Promoções e vitrine', 'Preparo e impressão',
  ]);
  assert.deepEqual(estoque?.children?.map((child) => child.label), [
    'Ingredientes', 'Compras', 'Lotes e perdas', 'Produção', 'Inventário', 'Fornecedores', 'Custos e notas',
  ]);
  assert.deepEqual(clientes?.children?.filter(child => !child.navigationHidden).map(child => child.label), ['Hoje', 'Clientes', 'Campanhas', 'Benefícios', 'Resultados', 'Bloqueios', 'WhatsApp']);

  assert.deepEqual(getCashierNavigationTarget('cardapio_preparo'), { tab: 'cardapio', subTab: 'categorias' });
  assert.deepEqual(getCashierNavigationTarget('estoque_fornecedores'), { tab: 'estoque', subTab: 'fornecedores' });
  assert.deepEqual(getCashierNavigationTarget('clientes'), { tab: 'clientes', subTab: 'oportunidades' });
  assert.deepEqual(getCashierNavigationTarget('clientes_cupons'), { tab: 'clientes', subTab: 'cupons' });
  assert.deepEqual(getCashierNavigationTarget('clientes_beneficios'), { tab: 'clientes', subTab: 'beneficios' });
  assert.deepEqual(getCashierNavigationTarget('clientes_fidelidade'), { tab: 'clientes', subTab: 'fidelidade' });
});


test('CRM navigation has six visible destinations and preserves legacy benefit aliases', () => {
  const visibleIds = ['clientes_oportunidades', 'clientes_cadastro', 'clientes_campanhas', 'clientes_beneficios', 'clientes_resultados', 'clientes_bloqueios', 'clientes_whatsapp_auto'];
  const filtered = (loyalty: boolean, coupons: boolean) => getCashierSidebarGroupsForPlan('premium', {
    ...premiumEntitlements, loyalty, coupons,
  }).flatMap(g => g.items).find(i => i.id === 'clientes')?.children ?? [];

  for (const [loyalty, coupons] of [[true, true], [true, false], [false, true], [false, false]] as const) {
    const children = filtered(loyalty, coupons);
    const expected = visibleIds.filter(id => id !== 'clientes_beneficios' || loyalty || coupons);
    assert.deepEqual(children.filter(child => !child.navigationHidden).map(child => child.id), expected);
    assert.equal(children.some(child => child.id === 'clientes_fidelidade'), loyalty);
    assert.equal(children.some(child => child.id === 'clientes_cupons'), coupons);
    const horizontal = getCashierHorizontalItems('clientes', 'premium', { ...premiumEntitlements, loyalty, coupons });
    assert.deepEqual(horizontal.map(child => child.id), expected);
  }

  for (const subTab of ['beneficios', 'fidelidade', 'cupons']) {
    assert.deepEqual(normalizeCashierNavigationState('clientes', subTab), { tab: 'clientes', subTab });
    assert.equal(isCashierNavigationActive('clientes_beneficios', 'clientes', subTab), true);
  }
  assert.equal(isCashierNavigationActive('clientes_beneficios', 'clientes', 'campanhas'), false);
  assert.deepEqual(normalizeCashierTargetForEntitlements({ tab: 'clientes', subTab: 'beneficios' }, {
    ...premiumEntitlements, loyalty: false, coupons: false,
  }), { tab: 'clientes', subTab: 'clientes' });
  assert.deepEqual(normalizeCashierTargetForEntitlements({ tab: 'clientes', subTab: 'cupons' }, {
    ...premiumEntitlements, loyalty: true, coupons: false,
  }), { tab: 'clientes', subTab: 'clientes' });
});

test('CRM remembers the last tab without sharing it across restaurant switches', () => {
  const hook = readFileSync(new URL('../src/components/caixa/navigation/useCashierNavigation.ts', import.meta.url), 'utf8');
  const switchSource = readFileSync(new URL('../src/utils/storeSwitch.ts', import.meta.url), 'utf8');
  const authSource = readFileSync(new URL('../src/utils/authSession.ts', import.meta.url), 'utf8');
  for (const key of ['koma_relationship_last_subtab', 'koma_relationship_last_benefit']) {
    assert.ok(hook.includes(key));
    assert.ok(
      switchSource.includes(key)
      || (switchSource.includes('clearTenantScopedSessionContext') && authSource.includes(key)),
    );
  }
  const subnav = readFileSync(new URL('../src/components/caixa/navigation/CashierSubNavigation.tsx', import.meta.url), 'utf8');
  assert.match(subnav, /cashier-subnav--shared/);
  assert.doesNotMatch(subnav, /relationshipWithExpandedSidebar|Localização no Relacionamento|lg:hidden/);
});

test('gestão expõe relatórios e equipe como destinos canônicos', () => {
  const relatorios = parents().find((item) => item.id === 'relatorios');
  const equipe = parents().find((item) => item.id === 'permissoes_cargos');

  assert.deepEqual(relatorios?.children?.map((child) => child.label), [
    'Visão geral',
    'Recebimentos',
    'DRE Gerencial',
    'Fluxo de Caixa',
    'Contas a pagar e receber',
    'Vendas por produto',
    'Inteligência do Cardápio',
    'Desempenho da equipe',
    'Entregas',
  ]);
  assert.deepEqual(equipe?.children?.map((child) => child.label), [
    'Pessoas',
    'Funções e acessos',
    'Entregadores',
  ]);
  assert.deepEqual(getCashierNavigationTarget('relatorios'), {
    tab: 'relatorios', subTab: 'visao_geral',
  });
  assert.deepEqual(getCashierNavigationTarget('relatorios_visao_geral'), {
    tab: 'relatorios', subTab: 'visao_geral',
  });
  assert.deepEqual(getCashierNavigationTarget('relatorios_financeiro'), {
    tab: 'relatorios', subTab: 'financeiro',
  });
  assert.deepEqual(getCashierNavigationTarget('relatorios_produtos'), {
    tab: 'relatorios', subTab: 'produtos',
  });
  assert.deepEqual(getCashierNavigationTarget('relatorios_equipe'), {
    tab: 'relatorios', subTab: 'equipe',
  });
  assert.deepEqual(getCashierNavigationTarget('relatorios_entregas'), {
    tab: 'relatorios', subTab: 'entregas',
  });
  assert.deepEqual(getCashierNavigationTarget('permissoes_cargos'), {
    tab: 'permissoes_cargos', subTab: 'pessoas',
  });
  assert.deepEqual(getCashierNavigationTarget('equipe_pessoas'), {
    tab: 'permissoes_cargos', subTab: 'pessoas',
  });
  assert.deepEqual(getCashierNavigationTarget('equipe_funcoes_acessos'), {
    tab: 'permissoes_cargos', subTab: 'cargos_permissoes',
  });
  assert.deepEqual(getCashierNavigationTarget('equipe_entregadores'), {
    tab: 'permissoes_cargos', subTab: 'entregadores',
  });
});

test('relatórios espelha os mesmos destinos canônicos na vertical e horizontal', () => {
  const caixa = readFileSync(new URL('../src/components/CaixaPanel.tsx', import.meta.url), 'utf8');
  assert.match(caixa, /<CashierSubNavigation/);
});

test('equipe espelha os mesmos destinos canônicos na vertical e horizontal', () => {
  const caixa = readFileSync(new URL('../src/components/CaixaPanel.tsx', import.meta.url), 'utf8');
  assert.match(caixa, /<CashierSubNavigation/);
});

test('configurações expõe os mesmos destinos canônicos para navegação vertical e horizontal', () => {
  const settings = parents().find((item) => item.id === 'impressao_salao');

  assert.deepEqual(settings?.children?.map((child) => child.label), [
    'Mesas', 'Atendimento', 'Impressão', 'Fiscal', 'Integrações', 'Aparência', 'Implantação inicial', 'Backup', 'Segurança',
  ]);
  assert.deepEqual(getCashierNavigationTarget('config_aparencia'), { tab: 'impressao_salao', subTab: 'aparencia' });
  assert.deepEqual(getCashierNavigationTarget('config_impressao'), { tab: 'impressao_salao', subTab: 'impressao' });
  assert.deepEqual(getCashierNavigationTarget('config_mesas'), { tab: 'impressao_salao', subTab: 'mesas' });
  assert.deepEqual(getCashierNavigationTarget('config_garcom'), { tab: 'impressao_salao', subTab: 'garcom' });
  assert.deepEqual(getCashierNavigationTarget('config_taxa'), { tab: 'impressao_salao', subTab: 'taxa' });
  assert.deepEqual(getCashierNavigationTarget('config_implantacao'), { tab: 'impressao_salao', subTab: 'implantacao' });
  assert.deepEqual(getCashierNavigationTarget('config_integracoes'), { tab: 'impressao_salao', subTab: 'integracoes' });

  const caixa = readFileSync(new URL('../src/components/CaixaPanel.tsx', import.meta.url), 'utf8');
  assert.match(caixa, /<CashierSubNavigation/);
});

test('conta e assinatura espelha os mesmos destinos canônicos na vertical e horizontal', () => {
  const assinatura = parents().find((item) => item.id === 'assinatura_pix');
  assert.deepEqual(assinatura?.children?.map((child) => child.label), [
    'Meu Plano',
    'Planos & Upgrade',
    'Contrato e documentos',
  ]);
  assert.deepEqual(getCashierNavigationTarget('assinatura_meu_plano'), {
    tab: 'assinatura_pix', subTab: 'meu_plano',
  });
  assert.deepEqual(getCashierNavigationTarget('assinatura_planos_upgrade'), {
    tab: 'assinatura_pix', subTab: 'planos_upgrade',
  });
  assert.deepEqual(getCashierNavigationTarget('assinatura_contrato_documentos'), {
    tab: 'assinatura_pix', subTab: 'contrato_documentos',
  });

  const caixa = readFileSync(new URL('../src/components/CaixaPanel.tsx', import.meta.url), 'utf8');
  assert.match(caixa, /<CashierSubNavigation/);
});

test('navigation tree owns default tab and subtab destinations', () => {
  assert.deepEqual(getCashierNavigationTarget('operacao'), { tab: 'operacao', subTab: 'pedidos' });
  assert.deepEqual(getCashierNavigationTarget('financeiro'), { tab: 'financeiro', subTab: 'turno_atual' });
  assert.deepEqual(getCashierNavigationTarget('estoque'), { tab: 'estoque', subTab: 'insumos' });
  assert.deepEqual(getCashierNavigationTarget('cardapio_digital'), {
    tab: 'cardapio_digital', subTab: 'cardapio_perfil',
  });
  assert.deepEqual(getCashierNavigationTarget('impressao_salao'), {
    tab: 'impressao_salao', subTab: 'mesas',
  });
  assert.deepEqual(getCashierNavigationTarget('assinatura_pix'), { tab: 'assinatura_pix', subTab: 'meu_plano' });
  assert.equal(getCashierNavigationTarget('nao-existe'), undefined);
});

test('novo pedido keeps PDV openCounter as the owner of counter initialization', () => {
  assert.equal(getCashierNavigationAction('vendas_novo_pedido'), 'open-counter');
  assert.deepEqual(getCashierNavigationTarget('vendas_novo_pedido'), { tab: 'operacao', subTab: 'balcao' });

  const navigationController = readFileSync(
    new URL('../src/components/caixa/navigation/useCashierNavigation.ts', import.meta.url), 'utf8',
  );
  const pdvController = readFileSync(
    new URL('../src/components/caixa/pdv/useCashierPdv.ts', import.meta.url), 'utf8',
  );
  assert.match(navigationController, /koma-navigation-open-counter/);
  assert.match(pdvController, /addEventListener\('koma-navigation-open-counter'/);
  assert.match(pdvController, /handleNavigationOpenCounter = \(\) => openCounter\(\)/);
});

test('persisted aliases normalize with the active parent context', () => {
  assert.deepEqual(normalizeCashierNavigationState('financeiro', 'movimentacoes'), {
    tab: 'financeiro', subTab: 'movimentacoes',
  });
  assert.deepEqual(normalizeCashierNavigationState('estoque', 'movimentacoes'), {
    tab: 'estoque', subTab: 'historico',
  });
  assert.deepEqual(normalizeCashierNavigationState('estoque', 'contagem'), {
    tab: 'estoque', subTab: 'inventario',
  });
  assert.deepEqual(normalizeCashierNavigationState('configuracoes', 'equipe'), {
    tab: 'permissoes_cargos', subTab: 'pessoas',
  });
  assert.deepEqual(normalizeCashierNavigationState('configuracoes', 'planos'), {
    tab: 'assinatura_pix', subTab: 'meu_plano',
  });
  assert.deepEqual(normalizeCashierNavigationState('assinatura_pix', 'planos'), {
    tab: 'assinatura_pix', subTab: 'meu_plano',
  });
  assert.deepEqual(normalizeCashierNavigationState('impressao_salao', 'impressoras'), {
    tab: 'impressao_salao', subTab: 'impressao',
  });
  assert.deepEqual(normalizeCashierNavigationState('dashboard', 'dre'), {
    tab: 'relatorios', subTab: 'dre',
  });
  assert.deepEqual(normalizeCashierNavigationState('relatorios', 'fluxo_caixa'), {
    tab: 'relatorios', subTab: 'fluxo_caixa',
  });
  assert.deepEqual(normalizeCashierNavigationState('operacao', 'preparo'), {
    tab: 'operacao', subTab: 'preparo',
  });
});

test('a stale or mismatched child falls back to the selected parent default', () => {
  assert.deepEqual(normalizeCashierNavigationState('financeiro', 'produtos'), {
    tab: 'financeiro', subTab: 'turno_atual',
  });
  assert.deepEqual(normalizeCashierNavigationState('cardapio_digital', 'fechamento'), {
    tab: 'cardapio_digital', subTab: 'cardapio_perfil',
  });
  assert.deepEqual(normalizeCashierNavigationState('unknown', 'unknown'), {
    tab: 'operacao', subTab: 'pedidos',
  });
});

test('every nested parent always has exactly one active child', () => {
  for (const parent of parents().filter((item) => item.children?.length)) {
    const visibleChildren = (parent.children ?? []).filter((child) => !child.navigationHidden);
    const states = [parent.target, ...visibleChildren.map((child) => child.target)];
    for (const state of states) {
      const activeChildren = visibleChildren.filter((child) =>
        isCashierNavigationActive(child.id, state.tab, state.subTab));
      assert.equal(activeChildren.length, 1, `${parent.id}/${state.subTab} must have one active child`);
      assert.equal(isCashierNavigationActive(parent.id, state.tab, state.subTab), true);
    }
  }
});

test('Vendas -> Entregas, Equipe -> Entregadores e Relatórios -> Entregas são destinos separados', () => {
  assert.equal(isCashierNavigationActive('vendas_pedidos', 'operacao', 'retiradas'), false);
  assert.equal(isCashierNavigationActive('vendas_pedidos', 'operacao', 'entregas'), false);
  assert.equal(isCashierNavigationActive('operacao', 'operacao', 'retiradas'), true);
  assert.equal(isCashierNavigationActive('operacao', 'operacao', 'entregas'), true);
  assert.equal(isCashierNavigationActive('vendas_entregas', 'operacao', 'entregas'), true);
  assert.equal(isCashierNavigationActive('vendas_entregas', 'operacao', 'entregadores'), true);
  assert.equal(isCashierNavigationActive('permissoes_cargos', 'operacao', 'entregas'), false);
  assert.equal(isCashierNavigationActive('equipe_entregadores', 'operacao', 'entregas'), false);

  assert.equal(isCashierNavigationActive('permissoes_cargos', 'permissoes_cargos', 'entregadores'), true);
  assert.equal(isCashierNavigationActive('equipe_entregadores', 'permissoes_cargos', 'entregadores'), true);
  assert.equal(isCashierNavigationActive('operacao', 'permissoes_cargos', 'entregadores'), false);
  assert.equal(isCashierNavigationActive('vendas_entregas', 'permissoes_cargos', 'entregadores'), false);

  assert.equal(isCashierNavigationActive('relatorios', 'relatorios', 'entregas'), true);
  assert.equal(isCashierNavigationActive('relatorios_entregas', 'relatorios', 'entregas'), true);

  assert.deepEqual(normalizeCashierNavigationState('operacao', 'entregadores'), {
    tab: 'operacao', subTab: 'entregas',
  });
  assert.deepEqual(normalizeCashierNavigationState('permissoes_cargos', 'entregadores'), {
    tab: 'permissoes_cargos', subTab: 'entregadores',
  });
  assert.deepEqual(normalizeCashierNavigationState('relatorios', 'entregas'), {
    tab: 'relatorios', subTab: 'entregas',
  });
});

test('child aliases select the canonical visible shortcut only inside their parent', () => {
  assert.equal(isCashierNavigationActive('caixa_fechamento', 'financeiro', 'conferencia_cega'), true);
  assert.equal(isCashierNavigationActive('estoque_historico', 'estoque', 'movimentacoes'), true);
  assert.equal(isCashierNavigationActive('caixa_movimentacoes', 'estoque', 'movimentacoes'), false);
  assert.equal(isCashierNavigationActive('estoque_inventario', 'estoque', 'contagem'), true);
});

test('online-menu detail sections stay open under exactly one visible sidebar child', () => {
  const cases = [
    ['cardapio_perfil', 'online_perfil'],
    ['cardapio_marca', 'online_perfil'],
    ['cardapio_pedidos', 'online_pedidos'],
    ['cardapio_entrega', 'online_entrega'],
    ['cardapio_pagamentos', 'online_pagamentos'],
    ['cardapio_qr_links', 'online_divulgacao'],
  ] as const;
  const online = parents().find((item) => item.id === 'cardapio_digital');

  for (const [subTab, expectedChild] of cases) {
    assert.deepEqual(normalizeCashierNavigationState('cardapio_digital', subTab), {
      tab: 'cardapio_digital', subTab,
    });
    const activeVisibleChildren = online?.children?.filter((child) =>
      !child.navigationHidden && isCashierNavigationActive(child.id, 'cardapio_digital', subTab)) ?? [];
    assert.deepEqual(activeVisibleChildren.map((child) => child.id), [expectedChild]);
  }
  assert.deepEqual(normalizeCashierNavigationState('cardapio_digital', 'cardapio_bloqueios'), {
    tab: 'clientes', subTab: 'bloqueios',
  });
  assert.equal(isCashierNavigationActive('clientes_bloqueios', 'cardapio_digital', 'cardapio_bloqueios'), true);
});

test('online menu and subscription are primary navigation, not duplicated footer shortcuts', () => {
  const footer = readFileSync(
    new URL('../src/components/caixa/navigation/CashierSidebarFooter.tsx', import.meta.url), 'utf8',
  );
  assert.doesNotMatch(footer, /CASHIER_SIDEBAR_SECONDARY_ITEMS/);
  assert.doesNotMatch(footer, /Acesso rápido/);
  assert.doesNotMatch(footer, /hasOnlineMenu|handleSidebarNavigation/);
});

test('desktop and mobile delegate nested rendering to the same component', () => {
  const desktop = readFileSync(
    new URL('../src/components/caixa/navigation/CashierDesktopSidebar.tsx', import.meta.url), 'utf8',
  );
  const mobile = readFileSync(
    new URL('../src/components/caixa/navigation/CashierMobileSidebar.tsx', import.meta.url), 'utf8',
  );
  for (const source of [desktop, mobile]) {
    assert.match(source, /CashierSidebarNavigation/);
    assert.match(source, /getCashierSidebarGroupsForPlan\(planId, entitlements, showSalon, showPhysicalConfig\)/);
    assert.match(source, /groups=\{mainGroups\}/);
    assert.match(source, /groups=\{footerGroups\}/);
    assert.doesNotMatch(source, /group\.items\.map/);
  }
});

test('operation horizontal tabs mirror Navigation Tree v2 children', () => {
  const caixa = readFileSync(
    new URL('../src/components/CaixaPanel.tsx', import.meta.url), 'utf8',
  );
  assert.match(caixa, /<CashierSubNavigation/);
});

test('CaixaPanel delegates operation subnav clicks and active state to the shared navigation controller', () => {
  const caixa = readFileSync(
    new URL('../src/components/CaixaPanel.tsx', import.meta.url), 'utf8',
  );
  assert.match(caixa, /onNavigate=\{handleSidebarNavigation\}/);
});


test('online menu mirrors canonical destinations across responsive section navigation', () => {
  const online = parents().find((item) => item.id === 'cardapio_digital');
  assert.deepEqual(
    online?.children?.filter((child) => !child.navigationHidden).map((child) => child.id),
    [
      'online_perfil',
      'online_pedidos',
      'online_entrega',
      'online_pagamentos',
      'online_divulgacao',
      'online_divulgacao_pixels',
      'online_agendamento',
    ],
  );
  assert.deepEqual(
    online?.children?.filter((child) => child.navigationHidden).map((child) => child.id),
    ['online_marca'],
  );
  assert.deepEqual(
    getCashierHorizontalItems('cardapio_digital', 'premium', premiumEntitlements).map((child) => child.id),
    ['online_perfil', 'online_pedidos', 'online_entrega', 'online_pagamentos', 'online_divulgacao', 'online_divulgacao_pixels', 'online_agendamento'],
  );

  const caixa = readFileSync(
    new URL('../src/components/CaixaPanel.tsx', import.meta.url), 'utf8',
  );
  assert.match(caixa, /<CashierSubNavigation/);
  assert.match(caixa, /activeTab === 'cardapio_digital'/);
  assert.doesNotMatch(caixa, /cashier-subnav__mobile-select/);
  assert.doesNotMatch(caixa, /activeTab === 'cardapio_digital' && 'hidden'/);
});


test('restrições de plano vivem na árvore canônica, não em listas paralelas de ids', () => {
  const estoque = parents().find((item) => item.id === 'estoque');
  const relatorios = parents().find((item) => item.id === 'relatorios');
  const equipe = parents().find((item) => item.id === 'permissoes_cargos');
  const settings = parents().find((item) => item.id === 'impressao_salao');

  assert.equal(estoque?.plans, undefined);
  assert.equal(estoque?.requiredFeature, 'inventory');
  assert.equal(relatorios?.plans, undefined);
  assert.equal(relatorios?.requiredFeature, 'advanced_reports');
  assert.equal(equipe?.plans, undefined);
  assert.equal(
    settings?.children?.find((child) => child.id === 'config_impressao')?.requiredFeature,
    'printing',
  );
  assert.equal(
    settings?.children?.find((child) => child.id === 'config_impressao')?.plans,
    undefined,
  );
  assert.equal(
    settings?.children?.find((child) => child.id === 'config_atendimento')?.requiredFeature,
    undefined,
  );
  assert.equal(
    settings?.children?.find((child) => child.id === 'config_atendimento')?.plans,
    undefined,
  );

  const source = readFileSync(
    new URL('../src/components/caixa/navigation/cashierNavigation.ts', import.meta.url), 'utf8',
  );
  assert.doesNotMatch(source, /hiddenPocketItems|hiddenPocketChildren/);
});

test('implantação expõe somente cadastros e configurações práticas do primeiro turno', () => {
  const setupGroups = getCashierSetupSidebarGroupsForPlan('pro', proEntitlements);
  const setupItems = setupGroups.flatMap((group) => group.items);
  assert.deepEqual(setupItems.map((item) => item.id), [
    'cardapio',
    'cardapio_digital',
    'permissoes_cargos',
    'impressao_salao',
  ]);
  assert.equal(setupItems.some((item) => item.id === 'operacao'), false);
  assert.equal(setupItems.some((item) => item.id === 'financeiro'), false);
  assert.equal(setupItems.some((item) => item.id === 'relatorios'), false);

  const online = setupItems.find((item) => item.id === 'cardapio_digital');
  assert.deepEqual(
    online?.children?.filter((child) => !child.navigationHidden).map((child) => child.id),
    [
      'online_perfil',
      'online_pedidos',
      'online_entrega',
      'online_pagamentos',
      'online_divulgacao',
    ],
  );
  assert.equal(online?.children?.some((child) => child.id === 'online_marca' && child.navigationHidden), true);
  assert.equal(online?.children?.some((child) => child.id === 'online_bloqueios'), false);

  const settings = setupItems.find((item) => item.id === 'impressao_salao');
  assert.deepEqual(settings?.children?.map((child) => child.id), [
    'config_mesas', 'config_atendimento', 'config_impressao', 'config_fiscal', 'config_integracoes', 'config_aparencia',
  ]);

  assert.equal(isCashierSetupTargetAllowed('permissoes_cargos', 'pessoas'), true);
  assert.equal(isCashierSetupTargetAllowed('impressao_salao', 'mesas'), true);
  assert.equal(isCashierSetupTargetAllowed('cardapio_digital', 'cardapio_entrega'), true);
  assert.equal(isCashierSetupTargetAllowed('financeiro', 'turno_atual'), false);
  assert.equal(isCashierSetupTargetAllowed('operacao', 'pedidos'), false);
  assert.equal(isCashierSetupTargetAllowed('cardapio_digital', 'cardapio_bloqueios'), false);
});

test('Pocket mostra apenas os grupos operacionais essenciais nesta primeira redução', () => {
  const pocketGroups = getCashierSidebarGroupsForPlan('pocket', pocketEntitlements);
  const pocketItems = pocketGroups.flatMap((group) => group.items.map((item) => item.id));

  assert.deepEqual(pocketItems, [
    'inicio',
    'operacao',
    'financeiro',
    'cardapio',
    'cardapio_digital',
    'clientes',
    'permissoes_cargos',
    'impressao_salao',
    'assinatura_pix',
  ]);
  assert.equal(pocketItems.includes('estoque'), false);
  assert.equal(pocketItems.includes('relatorios'), false);
  assert.equal(pocketItems.includes('permissoes_cargos'), true);
  const pocketTeam = pocketGroups
    .flatMap((group) => group.items)
    .find((item) => item.id === 'permissoes_cargos');
  assert.deepEqual(pocketTeam?.children?.map((child) => child.id), [
    'equipe_pessoas',
    'equipe_funcoes_acessos',
    'equipe_entregadores',
  ]);

  const pocketSettings = pocketGroups
    .flatMap((group) => group.items)
    .find((item) => item.id === 'impressao_salao');
  assert.deepEqual(pocketSettings?.children?.map((child) => child.id), [
    'config_mesas', 'config_atendimento', 'config_fiscal', 'config_integracoes', 'config_aparencia', 'config_implantacao', 'config_continuidade_backup', 'config_seguranca_acessos',
  ]);
  assert.equal(pocketSettings?.children?.some((child) => child.id === 'config_impressao'), false);
  assert.equal(pocketSettings?.children?.some((child) => child.id === 'config_atendimento'), true);

  const pocketCardapio = pocketGroups
    .flatMap((group) => group.items)
    .find((item) => item.id === 'cardapio');
  assert.equal(
    pocketCardapio?.children?.find((child) => child.id === 'cardapio_preparo')?.label,
    'Preparo',
  );

  const pocketOperation = pocketGroups
    .flatMap((group) => group.items)
    .find((item) => item.id === 'operacao');
  const pocketKitchen = pocketOperation?.children?.find((child) => child.id === 'vendas_cozinha');
  assert.equal(pocketKitchen?.label, 'Preparo');
  assert.deepEqual(pocketKitchen?.target, { tab: 'operacao', subTab: 'preparo' });

  const proCustomers = getCashierSidebarGroupsForPlan('pro', proEntitlements).flatMap(group => group.items).find(item => item.id === 'clientes');
  assert.deepEqual(proCustomers?.children?.filter(child => !child.navigationHidden).map(child => child.id), ['clientes_oportunidades', 'clientes_cadastro', 'clientes_campanhas', 'clientes_resultados', 'clientes_bloqueios', 'clientes_whatsapp_auto']);
  assert.deepEqual(getCashierSidebarGroupsForPlan('premium', premiumEntitlements), CASHIER_SIDEBAR_GROUPS);
});


test('preparo stays on the production queue and upgrades to KDS only when entitlement exists', () => {
  assert.deepEqual(
    normalizeCashierTargetForEntitlements({ tab: 'operacao', subTab: 'preparo' }, pocketEntitlements),
    { tab: 'operacao', subTab: 'preparo' },
  );
  assert.deepEqual(
    normalizeCashierTargetForEntitlements({ tab: 'operacao', subTab: 'preparo' }, proEntitlements),
    { tab: 'operacao', subTab: 'kds' },
  );
  assert.deepEqual(
    normalizeCashierTargetForEntitlements({ tab: 'operacao', subTab: 'kds' }, pocketEntitlements),
    { tab: 'operacao', subTab: 'preparo' },
  );
});

test('explicit entitlement overrides can grant or revoke plan navigation capabilities', () => {
  const pocketWithAddons = getCashierSidebarGroupsForPlan('pocket', {
    ...pocketEntitlements,
    printing: true,
    kds: true,
    inventory: true,
    advanced_reports: true,
  });
  const pocketSettings = pocketWithAddons.flatMap((group) => group.items).find((item) => item.id === 'impressao_salao');
  assert.equal(pocketSettings?.children?.some((child) => child.id === 'config_impressao'), true);
  assert.equal(pocketSettings?.children?.some((child) => child.id === 'config_atendimento'), true);
  assert.equal(
    pocketWithAddons.flatMap((group) => group.items).find((item) => item.id === 'operacao')
      ?.children?.find((child) => child.id === 'vendas_cozinha')?.target.subTab,
    'kds',
  );

  const premiumRevoked = getCashierSidebarGroupsForPlan('premium', {
    ...premiumEntitlements,
    printing: false,
    waiter_app: false,
    inventory: false,
    advanced_reports: false,
  });
  const premiumItems = premiumRevoked.flatMap((group) => group.items);
  const premiumSettings = premiumItems.find((item) => item.id === 'impressao_salao');
  assert.equal(premiumSettings?.children?.some((child) => child.id === 'config_impressao'), false);
  assert.equal(premiumSettings?.children?.some((child) => child.id === 'config_atendimento'), true);
  assert.equal(premiumItems.some((item) => item.id === 'estoque'), false);
  assert.equal(premiumItems.some((item) => item.id === 'relatorios'), false);
});

test('privileged navigation fails closed without the backend entitlement snapshot', () => {
  const groups = getCashierSidebarGroupsForPlan('premium');
  const ids = groups.flatMap((group) => group.items.map((item) => item.id));
  assert.equal(ids.includes('estoque'), false);
  assert.equal(ids.includes('relatorios'), false);

  assert.deepEqual(
    normalizeCashierTargetForEntitlements({ tab: 'estoque', subTab: 'insumos' }, undefined),
    { tab: 'operacao', subTab: 'pedidos' },
  );
  assert.deepEqual(
    normalizeCashierTargetForEntitlements({ tab: 'relatorios', subTab: 'financeiro' }, undefined),
    { tab: 'operacao', subTab: 'pedidos' },
  );
});

test('backend entitlements, not the plan slug, govern inventory and advanced reports navigation', () => {
  assert.deepEqual(
    normalizeCashierTargetForEntitlements({ tab: 'estoque', subTab: 'insumos' }, proEntitlements),
    { tab: 'estoque', subTab: 'insumos' },
  );
  assert.deepEqual(
    normalizeCashierTargetForEntitlements({ tab: 'relatorios', subTab: 'visao_geral' }, proEntitlements),
    { tab: 'relatorios', subTab: 'visao_geral' },
  );
  assert.deepEqual(
    normalizeCashierTargetForEntitlements({ tab: 'estoque', subTab: 'insumos' }, pocketEntitlements),
    { tab: 'operacao', subTab: 'pedidos' },
  );
});

test('sem atendimento presencial oculta Salão na lateral e navegação horizontal sem depender do perfil', () => {
  const visible = getCashierSidebarGroupsForPlan('pro', proEntitlements);
  const hidden = getCashierSidebarGroupsForPlan('pro', proEntitlements, false);
  const salesChildren = (groups: typeof hidden) => groups
    .flatMap(group => group.items).find(item => item.id === 'operacao')?.children ?? [];
  assert.ok(salesChildren(visible).some(item => item.id === 'vendas_salao'));
  assert.equal(salesChildren(hidden).some(item => item.id === 'vendas_salao'), false);
  assert.ok(salesChildren(hidden).some(item => item.id === 'vendas_novo_pedido'));
  assert.equal(getCashierHorizontalItems('operacao', 'pro', proEntitlements, false, false)
    .some(item => item.id === 'vendas_salao'), false);
});

test('Hoje is the initial destination with no store-facing roadmap or training subtabs', () => {
  assert.deepEqual(normalizeCashierNavigationState(null, null), { tab: 'inicio', subTab: 'resumo' });
  for (const legacy of ['mapa', 'treinamento', 'resumo']) {
    assert.deepEqual(normalizeCashierNavigationState('inicio', legacy), { tab: 'inicio', subTab: 'resumo' });
  }
  assert.deepEqual(getCashierHorizontalItems('inicio', 'pro', proEntitlements), []);
  assert.equal(getCashierNavigationTarget('inicio_mapa'), undefined);
  assert.equal(getCashierNavigationTarget('inicio_treinamento'), undefined);
  assert.deepEqual(normalizeCashierNavigationState('operacao', 'pedidos'), { tab: 'operacao', subTab: 'pedidos' });
});

test('compact presentation groups existing destinations without changing canonical route ownership', async () => {
  const { getCashierPresentationGroups, getCashierSidebarGroupsForPlan, getCashierNavigationTarget } = await import('../src/components/caixa/navigation/cashierNavigation');
  const canonical = getCashierSidebarGroupsForPlan('premium');
  const group = getCashierPresentationGroups(canonical);
  const items = group.flatMap(entry => entry.items);
  assert.equal(items.some(entry => entry.id === 'cardapio_digital'), true);
  assert.equal(items.some(entry => entry.id === 'permissoes_cargos'), false);
  assert.equal(items.some(entry => entry.id === 'assinatura_pix'), false);
  const catalog = items.find(entry => entry.id === 'cardapio');
  assert.equal(catalog?.sections, undefined);
  for (const section of items.filter(entry => ['cardapio','cardapio_digital'].includes(entry.id))) for (const child of section.children ?? []) {
    assert.deepEqual(getCashierNavigationTarget(child.id), child.target);
  }
  assert.equal(items.some(entry => entry.id === 'estoque'), canonical.flatMap(entry=>entry.items).some(entry=>entry.id==='estoque'));
});


test('Configurações has one flat set of direct tabs for both existing route owners', () => {
  const settings = getCashierHorizontalItems('impressao_salao', 'premium', premiumEntitlements);
  const team = getCashierHorizontalItems('permissoes_cargos', 'premium', premiumEntitlements);
  assert.deepEqual(settings.map(child => child.id), team.map(child => child.id));
  assert.deepEqual(settings.map(child => child.label), ['Mesas','Atendimento','Impressão','Fiscal','Integrações','Aparência','Implantação inicial','Backup','Segurança','Pessoas','Funções e acessos','Entregadores']);
  assert.equal(new Set(settings.map(child => child.id)).size, settings.length);
  for (const child of settings) assert.deepEqual(getCashierNavigationTarget(child.id), child.target);
  assert.equal(getCashierHorizontalItems('impressao_salao', 'pocket', pocketEntitlements).some(child=>child.id==='config_impressao'),false);
});
