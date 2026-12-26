import {
  ClipboardList,
  CreditCard,
  DollarSign,
  Globe,
  Home,
  Package,
  ShieldCheck,
  ShoppingCart,
  SlidersHorizontal,
  TrendingUp,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { CashierTab } from '../cashierContracts';
import {
  operationalEntitlementEnabled,
  type SubscriptionEntitlements,
  type SubscriptionFeatureId,
  type SubscriptionPlanId,
} from '../../../config/subscriptionPlans';

export type CashierNavigationTarget = {
  tab: CashierTab;
  subTab: string;
};

export type CashierNavigationAction = 'open-counter';

export type CashierNavigationChild = {
  id: string;
  label: string;
  target: CashierNavigationTarget;
  action?: CashierNavigationAction;
  badge?: 'orders';
  searchAliases?: readonly string[];
  plans?: readonly SubscriptionPlanId[];
  requiredFeature?: SubscriptionFeatureId;
  requiredAnyFeatures?: readonly SubscriptionFeatureId[];
  /** Kept for legacy routes and function search, but not shown as a sixth destination. */
  navigationHidden?: boolean;

  /** Links this child to the central pending/active feature registry. */
  pendingFeatureId?: string;
};

export type CashierNavigationItem = {
  id: string;
  label: string;
  icon: LucideIcon;
  target: CashierNavigationTarget;
  capability?: 'online-menu';
  plans?: readonly SubscriptionPlanId[];
  requiredFeature?: SubscriptionFeatureId;
  /** Links this item to the central pending/active feature registry. */
  pendingFeatureId?: string;
  children?: readonly CashierNavigationChild[];
  /** Presentation-only grouped workspaces; canonical targets remain independent. */
  sections?: readonly CashierNavigationItem[];
};

export type CashierNavigationGroup = {
  category: 'Operação' | 'Cardápio e vendas online' | 'Gestão' | 'Sistema';
  items: readonly CashierNavigationItem[];
};

/**
 * Navigation Tree v2.
 *
 * This catalog owns information architecture, default destinations and the
 * semantic action required before a route transition. Desktop, mobile and
 * future command-palette/breadcrumb presentations consume the same tree.
 *
 * Keep parent IDs compatible with the existing CashierTab contract while the
 * internal views migrate independently. Child IDs are stable navigation IDs;
 * their targets continue to use the existing tab/subtab screen owners.
 */
export const CASHIER_SIDEBAR_GROUPS: readonly CashierNavigationGroup[] = [
  {
    category: 'Operação',
    items: [
      {
        id: 'inicio',
        label: 'Início',
        icon: Home,
        target: { tab: 'inicio', subTab: 'resumo' },
        pendingFeatureId: 'inicio',
      },
      {
        id: 'operacao',
        label: 'Vendas',
        icon: ShoppingCart,
        target: { tab: 'operacao', subTab: 'pedidos' },
        children: [
          { id: 'vendas_pedidos', label: 'Pedidos', target: { tab: 'operacao', subTab: 'pedidos' }, badge: 'orders' },
          {
            id: 'vendas_novo_pedido',
            label: 'Novo pedido',
            target: { tab: 'operacao', subTab: 'balcao' },
            action: 'open-counter',
          },
          { id: 'vendas_salao', label: 'Salão', target: { tab: 'operacao', subTab: 'mesas' } },
          { id: 'vendas_cozinha', label: 'Cozinha', target: { tab: 'operacao', subTab: 'kds' } },
          { id: 'vendas_retiradas', navigationHidden: true, label: 'Retiradas', target: { tab: 'operacao', subTab: 'retiradas' } },
          { id: 'vendas_entregas', label: 'Entregas', target: { tab: 'operacao', subTab: 'entregas' } },
          { id: 'vendas_rastreio_acerto', label: 'Acerto', target: { tab: 'operacao', subTab: 'rastreio_acerto' }, pendingFeatureId: 'rastreio_acerto' },
          { id: 'vendas_historico', label: 'Histórico', searchAliases: ['histórico do turno', 'pedidos concluídos', 'pedidos cancelados'], target: { tab: 'operacao', subTab: 'historico_pedidos' } },
        ],
      },
      {
        id: 'financeiro',
        label: 'Caixa',
        icon: DollarSign,
        target: { tab: 'financeiro', subTab: 'turno_atual' },
        children: [
          { id: 'caixa_turno_atual', label: 'Turno atual', target: { tab: 'financeiro', subTab: 'turno_atual' } },
          { id: 'caixa_movimentacoes', label: 'Movimentações', target: { tab: 'financeiro', subTab: 'movimentacoes' } },
          { id: 'caixa_fechamento', label: 'Fechamento', target: { tab: 'financeiro', subTab: 'fechamento' } },
          { id: 'caixa_pix_online', label: 'Recebimentos Pix', searchAliases: ['Pix Online'], target: { tab: 'financeiro', subTab: 'pix_online' } },
        ],
      },
    ],
  },
  {
    category: 'Cardápio e vendas online',
    items: [
      {
        id: 'cardapio',
        label: 'Cardápio',
        icon: ClipboardList,
        target: { tab: 'cardapio', subTab: 'produtos' },
        children: [
          { id: 'cardapio_produtos', label: 'Produtos', target: { tab: 'cardapio', subTab: 'produtos' } },
          { id: 'cardapio_complementos', label: 'Complementos', target: { tab: 'cardapio', subTab: 'complementos' } },
          {
            id: 'cardapio_promocoes',
            label: 'Promoções e vitrine',
            target: { tab: 'cardapio', subTab: 'promocoes' },
            searchAliases: ['promocoes', 'ofertas', 'combos', 'destaque', 'vitrine', 'compre e ganhe'],
          },
          { id: 'cardapio_preparo', label: 'Preparo e impressão', target: { tab: 'cardapio', subTab: 'categorias' } },
        ],
      },
      {
        id: 'cardapio_digital',
        label: 'Cardápio online',
        icon: Globe,
        target: { tab: 'cardapio_digital', subTab: 'cardapio_perfil' },
        capability: 'online-menu',
        children: [
          {
            id: 'online_perfil',
            label: 'Loja e aparência',
            target: { tab: 'cardapio_digital', subTab: 'cardapio_perfil' },
            searchAliases: ['dados da loja', 'aparencia', 'aparência', 'marca', 'logo', 'capa', 'banner'],
          },
          { id: 'online_pedidos', label: 'Horários e pedidos', target: { tab: 'cardapio_digital', subTab: 'cardapio_pedidos' } },
          { id: 'online_entrega', label: 'Entrega', target: { tab: 'cardapio_digital', subTab: 'cardapio_entrega' } },
          {
            id: 'online_pagamentos',
            label: 'Recebimento',
            searchAliases: ['pagamentos', 'formas de pagamento', 'recebimento'],
            target: { tab: 'cardapio_digital', subTab: 'cardapio_pagamentos' },
          },
          { id: 'online_divulgacao', label: 'Divulgação', target: { tab: 'cardapio_digital', subTab: 'cardapio_qr_links' } },
          { id: 'online_divulgacao_pixels', label: 'Pixels e links', target: { tab: 'cardapio_digital', subTab: 'divulgacao_pixels' }, pendingFeatureId: 'divulgacao_pixels' },
          { id: 'online_agendamento', label: 'Agendamento', target: { tab: 'cardapio_digital', subTab: 'agendamento' }, pendingFeatureId: 'agendamento_pedidos' },
          // Compatibility destinations remain searchable and deep-linkable without cluttering navigation.
          { id: 'online_marca', label: 'Marca', navigationHidden: true, target: { tab: 'cardapio_digital', subTab: 'cardapio_marca' } },
        ],
      },
    ],
  },
  {
    category: 'Gestão',
    items: [
      {
        id: 'estoque',
        label: 'Estoque & compras',
        requiredFeature: 'inventory',
        icon: Package,
        target: { tab: 'estoque', subTab: 'insumos' },
        children: [
          { id: 'estoque_ingredientes', label: 'Ingredientes', target: { tab: 'estoque', subTab: 'insumos' } },
          { id: 'estoque_historico', label: 'Compras', target: { tab: 'estoque', subTab: 'historico' } },
          { id: 'estoque_lotes', label: 'Lotes e perdas', target: { tab: 'estoque', subTab: 'lotes' } },
          { id: 'estoque_producao', label: 'Produção', target: { tab: 'estoque', subTab: 'producao' } },
          { id: 'estoque_inventario', label: 'Inventário', target: { tab: 'estoque', subTab: 'inventario' } },
          { id: 'estoque_fornecedores', label: 'Fornecedores', target: { tab: 'estoque', subTab: 'fornecedores' } },
          { id: 'estoque_cmv_nfe', label: 'Custos e notas', target: { tab: 'estoque', subTab: 'cmv_nfe' }, pendingFeatureId: 'cmv_nfe' },
        ],
      },
      {
        id: 'clientes',
        label: 'Relacionamento',
        icon: Users,
        target: { tab: 'clientes', subTab: 'oportunidades' },
        children: [
          { id: 'clientes_oportunidades', label: 'Hoje', target: { tab: 'clientes', subTab: 'oportunidades' }, searchAliases: ['ações para hoje'] },
          { id: 'clientes_cadastro', label: 'Clientes', target: { tab: 'clientes', subTab: 'clientes' } },
          { id: 'clientes_campanhas', label: 'Campanhas', target: { tab: 'clientes', subTab: 'campanhas' } },
          { id: 'clientes_beneficios', label: 'Benefícios', requiredAnyFeatures: ['loyalty', 'coupons'], target: { tab: 'clientes', subTab: 'beneficios' } },
          { id: 'clientes_resultados', label: 'Resultados', target: { tab: 'clientes', subTab: 'resultados' } },
          {
            id: 'clientes_bloqueios',
            label: 'Bloqueios',
            target: { tab: 'clientes', subTab: 'bloqueios' },
            searchAliases: ['clientes bloqueados', 'bloqueio cliente', 'desbloquear cliente', 'historico bloqueios', 'histórico bloqueios'],
          },
          { id: 'clientes_whatsapp_auto', label: 'WhatsApp', target: { tab: 'clientes', subTab: 'whatsapp_auto' }, pendingFeatureId: 'whatsapp_automatico' },
          // Compatibility destinations remain searchable and independently entitlement-gated.
          { id: 'clientes_fidelidade', label: 'Fidelidade', requiredFeature: 'loyalty', navigationHidden: true, target: { tab: 'clientes', subTab: 'fidelidade' } },
          { id: 'clientes_cupons', label: 'Cupons', requiredFeature: 'coupons', navigationHidden: true, target: { tab: 'clientes', subTab: 'cupons' } },
        ],
      },
      {
        id: 'relatorios',
        label: 'Relatórios',
        requiredFeature: 'advanced_reports',
        icon: TrendingUp,
        target: { tab: 'relatorios', subTab: 'visao_geral' },
        children: [
          { id: 'relatorios_visao_geral', label: 'Visão geral', target: { tab: 'relatorios', subTab: 'visao_geral' } },
          { id: 'relatorios_financeiro', label: 'Recebimentos', target: { tab: 'relatorios', subTab: 'financeiro' } },
          { id: 'relatorios_dre', label: 'DRE Gerencial', target: { tab: 'relatorios', subTab: 'dre' } },
          { id: 'relatorios_fluxo_caixa', label: 'Fluxo de Caixa', target: { tab: 'relatorios', subTab: 'fluxo_caixa' } },
          { id: 'relatorios_contas_financeiras', label: 'Contas a pagar e receber', target: { tab: 'relatorios', subTab: 'contas_financeiras' } },
          { id: 'relatorios_produtos', label: 'Vendas por produto', target: { tab: 'relatorios', subTab: 'produtos' } },
          { id: 'relatorios_cardapio', label: 'Inteligência do Cardápio', target: { tab: 'relatorios', subTab: 'gestao_cardapio' } },
          { id: 'relatorios_equipe', label: 'Desempenho da equipe', target: { tab: 'relatorios', subTab: 'equipe' } },
          {
            id: 'relatorios_entregas',
            label: 'Entregas',
            target: { tab: 'relatorios', subTab: 'entregas' },
            searchAliases: ['entregadores', 'motoboys', 'historico entregas', 'acertos entregas', 'tempos entrega'],
          },
        ],
      },
      {
        id: 'permissoes_cargos',
        label: 'Equipe',
        icon: ShieldCheck,
        target: { tab: 'permissoes_cargos', subTab: 'pessoas' },
        children: [
          { id: 'equipe_pessoas', label: 'Pessoas', target: { tab: 'permissoes_cargos', subTab: 'pessoas' } },
          { id: 'equipe_funcoes_acessos', label: 'Funções e acessos', target: { tab: 'permissoes_cargos', subTab: 'cargos_permissoes' } },
          {
            id: 'equipe_entregadores',
            label: 'Entregadores',
            target: { tab: 'permissoes_cargos', subTab: 'entregadores' },
            searchAliases: ['motoboy', 'motoboys', 'entregador', 'entregadores', 'cadastro entregador', 'link entregador'],
          },
        ],
      },
    ],
  },
  {
    category: 'Sistema',
    items: [
      {
        id: 'impressao_salao',
        label: 'Configurações',
        icon: SlidersHorizontal,
        target: { tab: 'impressao_salao', subTab: 'mesas' },
        children: [
          { id: 'config_mesas', label: 'Mesas', target: { tab: 'impressao_salao', subTab: 'mesas' } },
          { id: 'config_atendimento', label: 'Atendimento', searchAliases: ['garcom', 'app garcom', 'atendente', 'permissoes garcom'], target: { tab: 'impressao_salao', subTab: 'atendimento' } },
          { id: 'config_impressao', label: 'Impressão', requiredFeature: 'printing', target: { tab: 'impressao_salao', subTab: 'impressao' } },
          { id: 'config_fiscal', label: 'Fiscal', target: { tab: 'impressao_salao', subTab: 'fiscal' } },
          { id: 'config_integracoes', label: 'Integrações', target: { tab: 'impressao_salao', subTab: 'integracoes' } },
          { id: 'config_aparencia', label: 'Aparência', target: { tab: 'impressao_salao', subTab: 'aparencia' } },
          { id: 'config_implantacao', label: 'Implantação inicial', target: { tab: 'impressao_salao', subTab: 'implantacao' } },
          { id: 'config_continuidade_backup', label: 'Backup', target: { tab: 'impressao_salao', subTab: 'continuidade_backup' }, pendingFeatureId: 'continuidade_backup' },
          { id: 'config_seguranca_acessos', label: 'Segurança', target: { tab: 'impressao_salao', subTab: 'seguranca_acessos' }, pendingFeatureId: 'seguranca_acessos' },
        ],
      },
      {
        id: 'assinatura_pix',
        label: 'Conta & assinatura',
        icon: CreditCard,
        target: { tab: 'assinatura_pix', subTab: 'meu_plano' },
        children: [
          { id: 'assinatura_meu_plano', label: 'Meu Plano', target: { tab: 'assinatura_pix', subTab: 'meu_plano' } },
          { id: 'assinatura_planos_upgrade', label: 'Planos & Upgrade', target: { tab: 'assinatura_pix', subTab: 'planos_upgrade' } },
          { id: 'assinatura_contrato_documentos', label: 'Contrato e documentos', target: { tab: 'assinatura_pix', subTab: 'contrato_documentos' } },
        ],
      },
    ],
  },
] as const;

function isNavigationEntryAvailable(
  plans: readonly SubscriptionPlanId[] | undefined,
  planId: SubscriptionPlanId,
  requiredFeature?: SubscriptionFeatureId,
  entitlements?: SubscriptionEntitlements,
): boolean {
  if (requiredFeature) return operationalEntitlementEnabled(entitlements, requiredFeature);
  return !plans || plans.includes(planId);
}

export function getCashierSidebarGroupsForPlan(
  planId: SubscriptionPlanId,
  entitlements?: SubscriptionEntitlements,
  showSalon = true,
  showPhysicalConfig = showSalon,
): readonly CashierNavigationGroup[] {
  return CASHIER_SIDEBAR_GROUPS
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => isNavigationEntryAvailable(item.plans, planId, item.requiredFeature, entitlements))
        .map((item) => {
          if (!item.children?.length) return item;

          const children = item.children
            .filter((child) => (showSalon || child.id !== 'vendas_salao')
              && (showPhysicalConfig || child.id !== 'config_mesas')
              && isNavigationEntryAvailable(child.plans, planId, child.requiredFeature, entitlements)
              && (!child.requiredAnyFeatures?.length || child.requiredAnyFeatures.some((feature) => operationalEntitlementEnabled(entitlements, feature))))
            .map((child) => {
              if (child.id === 'config_atendimento' && (!showPhysicalConfig || !operationalEntitlementEnabled(entitlements, 'waiter_app'))) return { ...child, searchAliases: [] };
              if (child.id === 'cardapio_preparo' && !operationalEntitlementEnabled(entitlements, 'printing')) {
                return { ...child, label: 'Preparo' };
              }
              if (child.id === 'vendas_cozinha' && !operationalEntitlementEnabled(entitlements, 'kds')) {
                return { ...child, label: 'Preparo', target: { ...child.target, subTab: 'preparo' } };
              }
              return child;
            });

          return { ...item, children };
        }),
    }))
    .filter((group) => group.items.length > 0);
}

const SETUP_ALLOWED_PARENT_IDS = new Set([
  'cardapio',
  'cardapio_digital',
  'permissoes_cargos',
  'impressao_salao',
]);

const SETUP_ALLOWED_CHILD_IDS = new Set([
  'cardapio_produtos',
  'cardapio_complementos',
  'cardapio_promocoes',
  'cardapio_preparo',
  'online_perfil',
  'online_marca',
  'online_pedidos',
  'online_entrega',
  'online_pagamentos',
  'online_divulgacao',
  'equipe_pessoas',
  'equipe_funcoes_acessos',
  'equipe_entregadores',
  'config_aparencia',
  'config_impressao',
  'config_mesas',
  'config_atendimento',
  'config_integracoes',
  'config_fiscal',
]);

/**
 * A implantação expõe somente configuração e cadastro. Operação, caixa,
 * relatórios e rotinas do dia a dia continuam bloqueados até a liberação.
 */
export function getCashierSetupSidebarGroupsForPlan(
  planId: SubscriptionPlanId,
  entitlements?: SubscriptionEntitlements,
  showPhysicalConfig = true,
): readonly CashierNavigationGroup[] {
  return getCashierSidebarGroupsForPlan(planId, entitlements, showPhysicalConfig, showPhysicalConfig)
    .map((group) => ({
      ...group,
      items: group.items
        .filter((item) => SETUP_ALLOWED_PARENT_IDS.has(item.id))
        .map((item) => ({
          ...item,
          children: item.children?.filter((child) => SETUP_ALLOWED_CHILD_IDS.has(child.id)),
        }))
        .filter((item) => !item.children || item.children.length > 0),
    }))
    .filter((group) => group.items.length > 0);
}

export function isCashierSetupTargetAllowed(tab: CashierTab, subTab: string): boolean {
  if (tab === 'cardapio') return true;
  if (tab === 'permissoes_cargos') return true;
  if (tab === 'cardapio_digital') {
    return subTab !== 'cardapio_bloqueios';
  }
  if (tab === 'impressao_salao') {
    return ['aparencia', 'impressao', 'mesas', 'garcom', 'taxa', 'atendimento', 'integracoes', 'fiscal'].includes(subTab);
  }
  return false;
}

const CASHIER_PARENT_ITEMS = CASHIER_SIDEBAR_GROUPS.flatMap((group) => group.items);
const CASHIER_CHILD_ITEMS = CASHIER_PARENT_ITEMS.flatMap((parent) =>
  (parent.children ?? []).map((child) => ({ parentId: parent.id, child })),
);

const TAB_ALIASES: Readonly<Record<string, CashierTab>> = {
  config_cardapio: 'cardapio_digital',
  configuracoes_cardapio: 'cardapio_digital',
  dashboard: 'relatorios',
  indicadores: 'relatorios',
  robo_ia: 'operacao',
  assistente_koma: 'operacao',
  chat_copiloto: 'operacao',
};

const SUBTAB_ALIASES: Readonly<Partial<Record<CashierTab, Readonly<Record<string, string>>>>> = {
  operacao: {
    fila_pedidos: 'pedidos',
    terminal_balcao: 'balcao',
    pdv: 'balcao',
    layout_salao: 'mesas',
    salon: 'mesas',
    cozinha: 'kds',
    retirada: 'retiradas',
    retiradas: 'retiradas',
    pickup: 'retiradas',
    entregas: 'entregas',
    entregadores: 'entregas',
    motoboys: 'entregas',
    chat_copiloto: 'pedidos',
    chat: 'pedidos',
    robo_ia: 'pedidos',
    prompt: 'pedidos',
    prompt_atendente: 'pedidos',
    configuracao: 'pedidos',
    simulador: 'pedidos',
    simulador_chat: 'pedidos',
  },
  financeiro: {
    fluxo: 'turno_atual',
    ajustes: 'movimentacoes',
    ajustes_caixa: 'movimentacoes',
    suprimento: 'movimentacoes',
    sangria: 'movimentacoes',
    conferencia: 'fechamento',
    conferencia_cega: 'fechamento',
    fiscal: 'turno_atual',
    notas_fiscais: 'turno_atual',
  },
  cardapio: {
    disponibilidade: 'produtos',
    adicionais: 'complementos',
    modificadores: 'complementos',
    ofertas: 'promocoes',
    combos: 'promocoes',
    vitrine: 'promocoes',
  },
  estoque: {
    estoque_insumos: 'insumos',
    xml: 'historico',
    notas: 'historico',
    notas_entrada: 'historico',
    entradas: 'historico',
    movimentacoes: 'historico',
    contagem: 'inventario',
    distribuidores: 'fornecedores',
  },
  clientes: {
    crm: 'clientes',
    banco_clientes: 'clientes',
    programa_fidelidade: 'fidelidade',
    cupom: 'cupons',
    promocoes: 'cupons',
    descontos: 'cupons',
    cupons_desconto: 'cupons',
    recuperador: 'clientes',
    carrinhos_abandonados: 'clientes',
    cardapio_bloqueios: 'bloqueios',
    clientes_bloqueados: 'bloqueios',
  },
  relatorios: {
    metas: 'visao_geral',
    vendas: 'visao_geral',
    indicadores: 'visao_geral',
    dashboard: 'visao_geral',
    relatorio_geral: 'visao_geral',
    faturamento_garcom: 'visao_geral',
    demonstrativo_dre: 'dre',
    produtos_mais_vendidos: 'produtos',
    top10: 'produtos',
    mais_vendidos: 'produtos',
    desempenho_equipe: 'equipe',
    desempenho: 'equipe',
    relatorio_garcons: 'equipe',
    'relatorio_garçons': 'equipe',
    entregas: 'entregas',
    entregadores: 'entregas',
    historico_entregas: 'entregas',
  },
  permissoes_cargos: {
    equipe: 'pessoas',
    convites: 'pessoas',
    cargos: 'cargos_permissoes',
    permissoes: 'cargos_permissoes',
    entregadores: 'entregadores',
    motoboys: 'entregadores',
  },
  cardapio_digital: {
    cardapio_digital: 'cardapio_perfil',
  },
  impressao_salao: {
    impressoras: 'impressao',
    salao_impressao: 'impressao',
    salao_e_impressao: 'impressao',
    notas_fiscais: 'fiscal',
    nfce: 'fiscal',
  },
  assinatura_pix: {
    planos: 'meu_plano',
    plano: 'meu_plano',
    upgrade: 'planos_upgrade',
    contrato: 'contrato_documentos',
    documentos: 'contrato_documentos',
  },
};

const VALID_TABS = new Set<CashierTab>(CASHIER_PARENT_ITEMS.map((item) => item.target.tab));

const CHILD_DETAIL_SUBTABS: Readonly<Record<string, readonly string[]>> = {
  vendas_entregas: ['entregas', 'entregadores'],
  clientes_beneficios: ['beneficios', 'fidelidade', 'cupons'],
  clientes_bloqueios: ['bloqueios', 'cardapio_bloqueios'],
  vendas_cozinha: ['kds', 'preparo'],
  config_atendimento: ['atendimento', 'garcom', 'taxa'],
  relatorios_visao_geral: ['visao_geral', 'metas', 'vendas', 'indicadores', 'relatorio_geral', 'consolidado_vendas'],
  relatorios_financeiro: ['financeiro'],
  relatorios_dre: ['dre', 'demonstrativo_dre'],
  relatorios_fluxo_caixa: ['fluxo_caixa'],
  relatorios_contas_financeiras: ['contas_financeiras'],
  relatorios_produtos: ['produtos', 'produtos_mais_vendidos', 'top10', 'mais_vendidos'],
  relatorios_cardapio: ['gestao_cardapio'],
  relatorios_equipe: ['equipe', 'desempenho_equipe', 'desempenho', 'relatorio_garcons', 'relatorio_garçons'],
  relatorios_entregas: ['entregas', 'entregadores', 'historico_entregas'],
  equipe_pessoas: ['pessoas', 'equipe', 'convites'],
  equipe_funcoes_acessos: ['cargos_permissoes', 'cargos', 'permissoes'],
  equipe_entregadores: ['entregadores', 'motoboys'],
  assinatura_meu_plano: ['meu_plano', 'planos', 'plano'],
  assinatura_planos_upgrade: ['planos_upgrade', 'upgrade'],
  assinatura_contrato_documentos: ['contrato_documentos', 'contrato', 'documentos'],
  online_perfil: ['cardapio_perfil', 'cardapio_marca'],
  online_marca: ['cardapio_marca'],
  online_pedidos: ['cardapio_pedidos'],
  online_entrega: ['cardapio_entrega'],
  online_pagamentos: ['cardapio_pagamentos'],
  online_divulgacao: ['cardapio_qr_links'],
};

function childOwnsSubTab(child: CashierNavigationChild, subTab: string): boolean {
  return (CHILD_DETAIL_SUBTABS[child.id] ?? [child.target.subTab]).includes(subTab);
}

function normalizeLegacySettingsTab(savedSubTab: string): CashierTab {
  if (['equipe', 'pessoas', 'convites', 'cargos', 'cargos_permissoes', 'permissoes', 'entregadores'].includes(savedSubTab)) {
    return 'permissoes_cargos';
  }
  if (savedSubTab === 'planos') return 'assinatura_pix';
  return 'impressao_salao';
}

/**
 * Converts persisted legacy routes into a coherent pair owned by the current
 * navigation tree. A parent with visible children always resolves to exactly
 * one of those children, preventing stale sessionStorage pairs from opening a
 * blank view with no active shortcut.
 */
export function normalizeCashierNavigationState(
  savedTab?: string | null,
  savedSubTab?: string | null,
): CashierNavigationTarget {
  const rawTab = (savedTab || 'inicio').trim();
  const rawSubTab = (savedSubTab || '').trim();
  if (rawSubTab === 'cardapio_bloqueios' && (rawTab === 'cardapio_digital' || rawTab === 'config_cardapio' || rawTab === 'configuracoes_cardapio')) {
    return { tab: 'clientes', subTab: 'bloqueios' };
  }
  const tab = rawTab === 'configuracoes'
    ? normalizeLegacySettingsTab(rawSubTab)
    : TAB_ALIASES[rawTab] ?? (VALID_TABS.has(rawTab as CashierTab) ? rawTab as CashierTab : 'operacao');
  const parent = CASHIER_PARENT_ITEMS.find((item) => item.target.tab === tab);
  const defaultSubTab = parent?.target.subTab ?? 'pedidos';
  if (tab === 'inicio') return { tab, subTab: 'resumo' };
  const normalizedSubTab = SUBTAB_ALIASES[tab]?.[rawSubTab] ?? (rawSubTab || defaultSubTab);

  if (parent?.children?.length) {
    const matchingChild = parent.children.find((child) => childOwnsSubTab(child, normalizedSubTab));
    return matchingChild ? { tab: matchingChild.target.tab, subTab: normalizedSubTab } : parent.target;
  }

  return { tab, subTab: normalizedSubTab };
}

/**
 * Applies the effective backend capability set to any persisted/programmatic
 * destination. This is the fail-closed barrier for stale sessionStorage, legacy
 * aliases and direct navigation attempts before a privileged workspace mounts.
 */
export function normalizeCashierTargetForEntitlements(
  target: CashierNavigationTarget,
  entitlements?: SubscriptionEntitlements,
): CashierNavigationTarget {
  if (target.tab === 'estoque' && !operationalEntitlementEnabled(entitlements, 'inventory')) {
    return { tab: 'operacao', subTab: 'pedidos' };
  }
  if (
    (target.tab === 'relatorios' || target.tab === 'dashboard')
    && !operationalEntitlementEnabled(entitlements, 'advanced_reports')
  ) {
    return { tab: 'operacao', subTab: 'pedidos' };
  }
  if (target.tab === 'operacao' && target.subTab === 'kds' && !operationalEntitlementEnabled(entitlements, 'kds')) {
    return { ...target, subTab: 'preparo' };
  }
  if (target.tab === 'operacao' && target.subTab === 'preparo' && operationalEntitlementEnabled(entitlements, 'kds')) {
    return { ...target, subTab: 'kds' };
  }
  if (target.tab === 'impressao_salao' && target.subTab === 'impressao' && !operationalEntitlementEnabled(entitlements, 'printing')) {
    return { tab: 'impressao_salao', subTab: 'aparencia' };
  }
  if (target.tab === 'impressao_salao' && target.subTab === 'garcom' && !operationalEntitlementEnabled(entitlements, 'waiter_app')) {
    return { tab: 'impressao_salao', subTab: 'aparencia' };
  }
  if (target.tab === 'clientes' && target.subTab === 'beneficios'
    && !operationalEntitlementEnabled(entitlements, 'loyalty')
    && !operationalEntitlementEnabled(entitlements, 'coupons')) {
    return { tab: 'clientes', subTab: 'clientes' };
  }
  if (target.tab === 'clientes' && target.subTab === 'fidelidade' && !operationalEntitlementEnabled(entitlements, 'loyalty')) {
    return { tab: 'clientes', subTab: 'clientes' };
  }
  if (target.tab === 'clientes' && target.subTab === 'cupons' && !operationalEntitlementEnabled(entitlements, 'coupons')) {
    return { tab: 'clientes', subTab: 'clientes' };
  }
  return target;
}

export function isCashierNavigationActive(
  navigationId: string,
  activeTab: string,
  activeSubTab: string,
): boolean {
  const state = normalizeCashierNavigationState(activeTab, activeSubTab);
  const parentId = getCashierNavigationParentId(navigationId);
  const target = getCashierNavigationTarget(navigationId);
  if (!target) return false;
  if (parentId) {
    const child = getCashierNavigationChild(navigationId);
    return Boolean(child && state.tab === target.tab && childOwnsSubTab(child, state.subTab));
  }
  const parent = getCashierNavigationItem(navigationId);
  return state.tab === target.tab || Boolean(
    parent?.children?.some((child) => !child.navigationHidden && state.tab === child.target.tab && childOwnsSubTab(child, state.subTab)),
  );
}

export function getCashierNavigationItem(id: string): CashierNavigationItem | undefined {
  return CASHIER_PARENT_ITEMS.find((item) => item.id === id);
}

export function getCashierNavigationChild(id: string): CashierNavigationChild | undefined {
  return CASHIER_CHILD_ITEMS.find((entry) => entry.child.id === id)?.child;
}

export function getCashierNavigationParentId(id: string): string | undefined {
  return CASHIER_CHILD_ITEMS.find((entry) => entry.child.id === id)?.parentId;
}

export function getCashierNavigationTarget(id: string): CashierNavigationTarget | undefined {
  if (id === 'config_garcom' || id === 'config_taxa') return { tab: 'impressao_salao', subTab: id === 'config_garcom' ? 'garcom' : 'taxa' };
  if (id === 'online_bloqueios') return { tab: 'clientes', subTab: 'bloqueios' };
  return getCashierNavigationItem(id)?.target ?? getCashierNavigationChild(id)?.target;
}

export function getCashierNavigationAction(id: string): CashierNavigationAction | undefined {
  return getCashierNavigationChild(id)?.action;
}
/** Horizontal navigation shares labels, order, capabilities and owners with the sidebar. */
export function getCashierHorizontalItems(tab: string, planId: SubscriptionPlanId, entitlements?: SubscriptionEntitlements, setupMode = false, showSalon = true, showPhysicalConfig = showSalon): readonly CashierNavigationChild[] {
  const groups = setupMode ? getCashierSetupSidebarGroupsForPlan(planId, entitlements, showPhysicalConfig) : getCashierSidebarGroupsForPlan(planId, entitlements, showSalon, showPhysicalConfig);
  const parents = groups.flatMap(group => group.items);
  const children = (id: string) => parents.find(item => item.id === id)?.children?.filter(child => !child.navigationHidden) ?? [];
  if (tab === 'impressao_salao' || tab === 'permissoes_cargos') {
    return [...children('impressao_salao'), ...children('permissoes_cargos')];
  }
  return children(tab === 'dashboard' ? 'relatorios' : tab);
}


/** Compact shell is a projection; route ownership, entitlement and search use
 * the canonical tree above. No routes are synthesized or reassigned. */
export function getCashierPresentationGroups(groups: readonly CashierNavigationGroup[]): readonly CashierNavigationGroup[] {
  const items = groups.flatMap(group => group.items);
  const take = (id: string) => items.find(item => item.id === id);
  const combine = (id: string, siblingId: string, labels: [string, string]) => {
    const primary = take(id), sibling = take(siblingId);
    if (!primary || !sibling) return primary ?? sibling;
    return { ...primary, sections: [{ ...primary, label: labels[0] }, { ...sibling, label: labels[1] }] };
  };
  const settingsGroup = combine('impressao_salao', 'permissoes_cargos', ['Geral', 'Equipe']);
  const settings = settingsGroup ? { ...settingsGroup, children: settingsGroup.sections?.flatMap(section => section.children ?? []) ?? settingsGroup.children } : undefined;
  const operation = take('operacao');
  const group = (category: CashierNavigationGroup['category'], entries: (CashierNavigationItem | undefined)[]) => ({
    category, items: entries.filter((item): item is CashierNavigationItem => Boolean(item)),
  });
  return [
    group('Operação', [take('inicio'), operation && {...operation, label:'Pedidos'}, take('financeiro')]),
    group('Cardápio e vendas online', [take('cardapio'), take('cardapio_digital')]),
    group('Gestão', [take('estoque'), take('clientes'), take('relatorios')]),
    group('Sistema', [settings]),
  ].filter(group => group.items.length > 0);
}
