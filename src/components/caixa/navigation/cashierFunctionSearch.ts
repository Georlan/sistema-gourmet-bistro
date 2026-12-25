import {
  operationalEntitlementEnabled,
  subscriptionHasFeature,
  type SubscriptionEntitlements,
  type SubscriptionFeatureId,
} from '../../../config/subscriptionPlans';
import { CASHIER_SIDEBAR_GROUPS, type CashierNavigationGroup } from './cashierNavigation';

export type CashierFunctionSearchEntry = {
  id: string;
  label: string;
  context: string;
  navigationId: string;
  description?: string;
  aliases?: readonly string[];
  upgradePlanLabel?: 'Pro' | 'Premium';
};

const NAVIGATION_ALIASES: Readonly<Record<string, readonly string[]>> = {
  inicio: ['hoje', 'tela inicial', 'painel inicial'],
  vendas_pedidos: ['fila', 'fila de pedidos'],
  vendas_novo_pedido: ['pdv', 'balcao', 'balcão', 'comanda', 'abrir pedido'],
  vendas_salao: ['atendimento salao', 'atendimento salão'],
  vendas_cozinha: ['kds', 'producao', 'produção'],
  vendas_retiradas: ['retirada', 'retiradas', 'pickup', 'pedido para retirar', 'retirar pedido', 'balcao retirada', 'balcão retirada'],
  vendas_entregas: ['delivery', 'entregas', 'fila entregas', 'despachar entrega', 'em rota', 'acertos entregas', 'atribuir entregador'],
  caixa_turno_atual: ['abrir caixa', 'caixa aberto', 'caixa fechado'],
  caixa_movimentacoes: ['sangria', 'suprimento', 'retirada caixa', 'entrada caixa', 'ajuste caixa'],
  caixa_fechamento: ['fechar caixa', 'conferencia', 'conferência', 'conferencia cega', 'conferência cega'],
  cardapio_produtos: ['produto', 'produtos', 'prato', 'pratos', 'item', 'itens'],
  cardapio_complementos: ['adicional', 'adicionais', 'modificador', 'modificadores'],
  cardapio_preparo: ['categoria', 'categorias', 'preparo', 'impressao cozinha', 'impressão cozinha'],
  estoque_ingredientes: ['insumo', 'insumos', 'ingrediente', 'ingredientes', 'ficha tecnica', 'fichas tecnicas', 'receita', 'receitas', 'composicao produto', 'baixa automatica', 'estoque minimo', 'reposicao'],
  estoque_historico: ['entrada estoque', 'compras', 'nota entrada', 'notas entrada', 'xml'],
  estoque_lotes: ['lotes', 'validade', 'fefo', 'perdas', 'desperdicio', 'pedido compra'],
  estoque_producao: ['producao interna', 'sub-receita', 'subreceita', 'rendimento', 'buffet', 'peso'],
  estoque_inventario: ['contagem', 'inventario', 'inventário'],
  estoque_fornecedores: ['fornecedor', 'fornecedores', 'distribuidor', 'distribuidores'],
  clientes: ['crm', 'cadastro cliente', 'cadastro clientes'],
  clientes_cadastro: ['crm', 'cadastro cliente', 'cadastro clientes', 'historico cliente', 'clientes inativos', 'clientes recorrentes'],
  clientes_fidelidade: ['fidelidade', 'pontos', 'pontuacao', 'cashback', 'recompensas', 'resgate', 'programa de pontos'],
  clientes_cupons: ['cupom desconto', 'cupons', 'promocoes', 'desconto promocional', 'codigo promocional'],
  clientes_bloqueios: ['clientes bloqueados', 'bloqueio cliente', 'desbloquear cliente', 'historico bloqueios', 'histórico bloqueios'],
  online_perfil: ['loja online', 'loja e aparencia', 'dados da loja', 'perfil cardapio', 'perfil cardápio', 'dados restaurante online'],
  online_marca: ['marca cardapio', 'marca cardápio', 'logo cardapio', 'banner cardapio'],
  online_pedidos: ['pedidos online', 'horario', 'horários', 'pedidos agendados'],
  online_entrega: ['entrega online', 'delivery online', 'taxa de entrega', 'valor por km', 'frete', 'ponto de partida'],
  online_pagamentos: ['pagamentos', 'recebimento', 'pagamentos online', 'formas de pagamento', 'pix cardapio', 'dinheiro cardapio'],
  online_divulgacao: ['qr code', 'qrcode', 'link cardapio', 'link cardápio'],
  relatorios: ['dashboard', 'indicadores', 'faturamento'],
  relatorios_visao_geral: ['dashboard', 'indicadores', 'visao geral', 'visão geral', 'faturamento'],
  relatorios_financeiro: ['recebimentos', 'financeiro', 'estornos', 'conciliacao'],
  relatorios_dre: ['dre', 'demonstrativo', 'lucro', 'resultado', 'competencia'],
  relatorios_fluxo_caixa: ['fluxo de caixa', 'saldo', 'realizado', 'previsto', 'liquidez'],
  relatorios_contas_financeiras: ['contas a pagar', 'contas a receber', 'despesas', 'parcelas', 'baixa'],
  relatorios_produtos: ['mais vendidos', 'top produtos', 'cmv por produto', 'produtos'],
  relatorios_cardapio: ['cmv', 'custo da mercadoria vendida', 'custo de mercadorias vendidas', 'custo dos ingredientes', 'margem', 'margem de contribuicao', 'precificacao', 'engenharia de cardapio', 'popularidade', 'matriz do cardapio', 'simulacao de preco', 'simulador', 'custos incompletos'],
  relatorios_equipe: ['desempenho equipe', 'garcom', 'garçom', 'equipe'],
  relatorios_entregas: ['relatorio entregas', 'relatório entregas', 'historico entregas', 'histórico entregas', 'desempenho entregadores', 'tempos entrega', 'acertos entregadores'],
  permissoes_cargos: ['equipe'],
  equipe_pessoas: ['pessoas', 'funcionarios', 'funcionários', 'colaboradores', 'convites'],
  equipe_funcoes_acessos: ['funcoes', 'funções', 'acessos', 'cargos', 'permissoes', 'permissões'],
  equipe_entregadores: ['entregadores', 'entregador', 'motoboy', 'motoboys', 'cadastro entregador', 'link entregador', 'pwa entregador', 'revogar entregador'],
  impressao_salao: ['configuracao', 'configuração', 'preferencias', 'preferências'],
  config_aparencia: ['tema', 'tema claro', 'tema escuro', 'fonte', 'tamanho do texto', 'texto grande'],
  config_impressao: ['impressora', 'impressoras', 'cupom', 'fila impressao', 'fila impressão', 'teste impressora'],
  config_mesas: ['cadastro mesas', 'capacidade mesa', 'nomes mesas'],
  config_atendimento: ['taxa servico', 'taxa serviço', 'gorjeta', 'percentual servico', 'percentual serviço', '10%'],
  config_implantacao: ['implantacao', 'implantação', 'ativacao', 'ativação', 'primeiro acesso', 'onboarding'],
  config_fiscal: ['fiscal', 'nfce', 'nfc e', 'nfe', 'nf e', 'nota fiscal', 'notas fiscais', 'sefaz', 'certificado digital', 'tributacao', 'impostos'],
  config_integracoes: ['integracao', 'integração', 'integracoes', 'integrações', 'mercado pago', 'pagbank', 'whatsapp', 'avisos de pedidos', 'pix', 'oauth'],
  assinatura_pix: ['assinatura', 'cobranca', 'cobrança', 'conta assinatura'],
  assinatura_meu_plano: ['meu plano', 'plano atual', 'assinatura atual'],
  assinatura_planos_upgrade: ['planos', 'upgrade', 'comparar planos', 'mudar plano'],
  assinatura_contrato_documentos: ['contrato', 'documentos', 'comprovante', 'termos'],
};

// Index capabilities actually present in each screen, not customer/order data.
const FUNCTION_DESCRIPTIONS: Readonly<Record<string, string>> = {
  inicio: 'Estado da operação, controle de canais e números do dia',
  vendas_pedidos: 'Fila de pedidos e etapas do atendimento',
  vendas_entregas: 'Fila operacional do turno, despacho e acertos de entregas',
  caixa_movimentacoes: 'Sangria, suprimento e ajustes do caixa',
  cardapio_produtos: 'Cadastro, preços e disponibilidade dos produtos',
  cardapio_preparo: 'Categorias e destinos de preparo e impressão',
  estoque_ingredientes: 'Ingredientes, fichas técnicas e custos de compra',
  estoque_historico: 'Entradas de estoque, compras e importação de XML',
  clientes_cadastro: 'Cadastro, histórico e relacionamento com clientes',
  clientes_fidelidade: 'Pontos, cashback e regras de recompensa',
  clientes_cupons: 'Cupons de desconto e promoções',
  clientes_bloqueios: 'Clientes impedidos de pedir online, liberação e histórico',
  online_perfil: 'Dados da loja, logo, capa e aparência do cardápio online',
  online_pedidos: 'Horários do cardápio online, disponibilidade e pedidos agendados',
  online_entrega: 'Taxas, bairros e área de entrega',
  online_pagamentos: 'Formas de pagamento por canal e recebimento online',
  relatorios_financeiro: 'Recebimentos, meios de pagamento e estornos',
  relatorios_produtos: 'Vendas e desempenho dos produtos',
  relatorios_cardapio: 'CMV estimado, custos, margens e simulação de preços',
  relatorios_equipe: 'Desempenho de vendas da equipe',
  relatorios_entregas: 'Histórico por período, tempos, desempenho por entregador e acertos',
  equipe_funcoes_acessos: 'Cargos e permissões dos funcionários',
  equipe_entregadores: 'Cadastro, links do PWA, ativação e permissões dos entregadores',
  config_atendimento: 'Taxa de serviço e opções do atendimento',
  config_fiscal: 'Configuração fiscal e documentos eletrônicos',
  config_integracoes: 'PagBank, Mercado Pago e avisos pelo WhatsApp',
};

const QUERY_STOP_WORDS = new Set(['a', 'as', 'o', 'os', 'de', 'da', 'das', 'do', 'dos', 'e', 'em', 'no', 'na', 'nos', 'nas', 'para', 'por', 'onde', 'como', 'quero', 'ver', 'vejo', 'achar', 'encontrar']);

export function normalizeCashierFunctionSearch(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleLowerCase('pt-BR')
    .replace(/[^a-z0-9%]+/g, ' ')
    .trim()
    .replace(/\s+/g, ' ');
}

function labelTokens(value: string): string[] {
  return normalizeCashierFunctionSearch(value).split(' ').filter(Boolean);
}

function scoreEntry(entry: CashierFunctionSearchEntry, normalizedQuery: string): number | null {
  if (!normalizedQuery) return null;

  const label = normalizeCashierFunctionSearch(entry.label);
  const context = normalizeCashierFunctionSearch(entry.context);
  const aliases = (entry.aliases ?? []).map(normalizeCashierFunctionSearch);
  const labelWords = labelTokens(entry.label);

  if (label === normalizedQuery) return 1200;
  if (aliases.includes(normalizedQuery)) return 1150;
  if (label.startsWith(normalizedQuery)) return 1050;
  if (labelWords.includes(normalizedQuery)) return 1000;
  if (aliases.some((alias) => alias.startsWith(normalizedQuery))) return 950;
  if (label.includes(normalizedQuery)) return 900;
  if (aliases.some((alias) => alias.includes(normalizedQuery))) return 850;

  const queryTokens = normalizedQuery.split(' ').filter(Boolean);
  const searchable = [label, context, ...aliases, normalizeCashierFunctionSearch(entry.description ?? '')].join(' ');
  if (queryTokens.every((token) => searchable.includes(token))) {
    const labelHits = queryTokens.filter((token) => label.includes(token)).length;
    const aliasHits = queryTokens.filter((token) => aliases.some((alias) => alias.includes(token))).length;
    return 600 + (labelHits * 40) + (aliasHits * 20);
  }

  return null;
}

function minimumPlanBadgeForFeature(feature: SubscriptionFeatureId): 'Pro' | 'Premium' | null {
  if (subscriptionHasFeature('pocket', feature)) return null;
  if (subscriptionHasFeature('pro', feature)) return 'Pro';
  if (subscriptionHasFeature('premium', feature)) return 'Premium';
  return null;
}

function minimumPlanBadgeForFeatures(features: readonly SubscriptionFeatureId[]): 'Pro' | 'Premium' | null {
  const badges = features
    .map(minimumPlanBadgeForFeature)
    .filter((badge): badge is 'Pro' | 'Premium' => badge !== null);
  if (badges.includes('Pro')) return 'Pro';
  if (badges.includes('Premium')) return 'Premium';
  return null;
}

export function buildCashierFunctionSearchEntries(
  groups: readonly CashierNavigationGroup[],
  hasOnlineMenu: boolean,
  options?: {
    includeUpgradeEntries?: boolean;
    entitlements?: SubscriptionEntitlements;
  },
): CashierFunctionSearchEntry[] {
  const navigationEntries = groups.flatMap((group) =>
    group.items.flatMap((item) => {
      if (item.capability === 'online-menu' && !hasOnlineMenu) return [];

      const parent: CashierFunctionSearchEntry = {
        id: item.id,
        label: item.label,
        context: group.category,
        navigationId: item.id,
        aliases: NAVIGATION_ALIASES[item.id],
        description: FUNCTION_DESCRIPTIONS[item.id],
      };
      const children = (item.children ?? []).map<CashierFunctionSearchEntry>((child) => ({
        id: child.id,
        label: child.label,
        context: `${group.category} › ${item.label}`,
        navigationId: child.id,
        aliases: [...(NAVIGATION_ALIASES[child.id] ?? []), ...(child.searchAliases ?? [])],
        description: FUNCTION_DESCRIPTIONS[child.id],
      }));

      // A same-name child is a more precise result than a duplicate parent.
      if (item.id === 'inicio' && hasOnlineMenu) {
        return [parent, {id:'inicio_canais',label:'Controle de canais',context:'Operação › Início',navigationId:'inicio',
          aliases:['canais de venda','ativar entrega','ativar retirada','consumo no local'], description:'Controle de canais na tela Início'}, ...children];
      }
      return children.some((child) => child.label === parent.label) ? children : [parent, ...children];
    }),
  );

  if (!options?.includeUpgradeEntries) {
    return navigationEntries;
  }

  const includedNavigationIds = new Set(navigationEntries.map((entry) => entry.navigationId));
  const upgradeEntries: CashierFunctionSearchEntry[] = CASHIER_SIDEBAR_GROUPS.flatMap((group) =>
    group.items.flatMap((item) => {
      if (item.capability === 'online-menu' && !hasOnlineMenu) return [];

      const entitlements = options.entitlements;
      const parentLocked = item.requiredFeature && !operationalEntitlementEnabled(entitlements, item.requiredFeature);
      const parentPlanBadge = item.requiredFeature ? minimumPlanBadgeForFeature(item.requiredFeature) : null;

      const childUpgrades: CashierFunctionSearchEntry[] = (item.children ?? []).flatMap((child) => {
        if (includedNavigationIds.has(child.id)) return [];
        const requiredFeatures = child.requiredFeature
          ? [child.requiredFeature]
          : child.requiredAnyFeatures ?? (parentLocked && item.requiredFeature ? [item.requiredFeature] : []);
        if (!requiredFeatures.length) return [];
        const hasAnyRequired = child.requiredAnyFeatures?.length
          ? child.requiredAnyFeatures.some((feature) => operationalEntitlementEnabled(entitlements, feature))
          : requiredFeatures.every((feature) => operationalEntitlementEnabled(entitlements, feature));
        if (hasAnyRequired) return [];
        const planBadge = minimumPlanBadgeForFeatures(requiredFeatures) ?? parentPlanBadge;
        if (!planBadge) return [];
        return [{
          id: `upgrade_${child.id}`,
          label: child.label,
          context: `${group.category} › ${item.label} · Plano ${planBadge}`,
          navigationId: 'assinatura_planos_upgrade',
          aliases: [...(NAVIGATION_ALIASES[child.id] ?? []), ...(child.searchAliases ?? [])],
          description: FUNCTION_DESCRIPTIONS[child.id]
            ? `${FUNCTION_DESCRIPTIONS[child.id]} · Disponível no ${planBadge}`
            : `Recurso do plano ${planBadge} · Ver Planos & Upgrade`,
          upgradePlanLabel: planBadge,
        }];
      });

      const parentNeedsUpgrade = Boolean(
        parentLocked && parentPlanBadge && !includedNavigationIds.has(item.id)
        && !childUpgrades.some((child) => child.label === item.label),
      );

      if (!parentNeedsUpgrade) return childUpgrades;

      const parentUpgrade: CashierFunctionSearchEntry = {
        id: `upgrade_${item.id}`,
        label: item.label,
        context: `${group.category} · Plano ${parentPlanBadge}`,
        navigationId: 'assinatura_planos_upgrade',
        aliases: NAVIGATION_ALIASES[item.id],
        description: FUNCTION_DESCRIPTIONS[item.id]
          ? `${FUNCTION_DESCRIPTIONS[item.id]} · Disponível no ${parentPlanBadge}`
          : `Recurso do plano ${parentPlanBadge} · Ver Planos & Upgrade`,
        upgradePlanLabel: parentPlanBadge!,
      };

      return [parentUpgrade, ...childUpgrades];
    }),
  );

  if (!operationalEntitlementEnabled(options.entitlements, 'courier_app')) {
    const courierBadge = minimumPlanBadgeForFeature('courier_app');
    if (courierBadge) {
      upgradeEntries.push({
        id: 'upgrade_courier_app',
        label: 'App do Entregador',
        context: `Sistema › Equipe · Plano ${courierBadge}`,
        navigationId: 'assinatura_planos_upgrade',
        aliases: ['app entregador', 'pwa entregador', 'link entregador', 'rastreamento entregador'],
        description: `Link de entregas no celular do motoboy · Disponível no ${courierBadge}`,
        upgradePlanLabel: courierBadge,
      });
    }
  }

  return [...navigationEntries, ...upgradeEntries];
}

export function searchCashierFunctions(
  entries: readonly CashierFunctionSearchEntry[],
  query: string,
  limit = 7,
): CashierFunctionSearchEntry[] {
  const fullQuery = normalizeCashierFunctionSearch(query);
  const normalizedQuery = fullQuery.split(' ').filter((word) => !QUERY_STOP_WORDS.has(word)).join(' ');
  if (!normalizedQuery) return [];

  return entries
    .map((entry) => ({ entry, score: scoreEntry(entry, fullQuery) ?? scoreEntry(entry, normalizedQuery) }))
    .filter((candidate): candidate is { entry: CashierFunctionSearchEntry; score: number } => candidate.score !== null)
    .sort((a, b) =>
      b.score - a.score
      || Number(Boolean(a.entry.upgradePlanLabel)) - Number(Boolean(b.entry.upgradePlanLabel))
      || a.entry.label.localeCompare(b.entry.label, 'pt-BR'),
    )
    .slice(0, limit)
    .map(({ entry }) => entry);
}
