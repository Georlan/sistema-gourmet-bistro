export type PanelFeatureStatus = 'active' | 'pending';

export type PanelFeatureTier = 'P1' | 'P2' | 'P3';

export interface PanelPendingBlock {
  id: string;
  label: string;
  description: string;
}

export interface PanelFeatureDestination {
  tab: string;
  subTab: string;
}

export interface PanelFeatureEntry {
  id: string;
  label: string;
  parent: string;
  tier: PanelFeatureTier;
  status: PanelFeatureStatus;
  summary: string;
  missingRequirement: string;
  requiredCapability?: string;
  activeDestination?: PanelFeatureDestination;
  plannedBlocks?: readonly PanelPendingBlock[];
}

/**
 * Single central registry for planned/pending panel tabs, subtabs and grouped candidates.
 *
 * To promote a feature from pending to active, update `status` to `'active'` here
 * (and wire its real screen/data source). Navigation badges and placeholder views read
 * exclusively from this file.
 */
export const PANEL_FEATURE_REGISTRY: Readonly<Record<string, PanelFeatureEntry>> = {
  // P1 — Core navigable pending destinations
  inicio: {
    id: 'inicio',
    label: 'Início',
    parent: 'Operação',
    tier: 'P1',
    status: 'pending',
    summary: 'Painel inicial de resumo operacional da loja, ainda aguardando consolidação dos indicadores reais no backend.',
    missingRequirement: 'Endpoints consolidados de metas, resumo do dia/mês, origem dos pedidos e progresso de implantação.',
    plannedBlocks: [
      { id: 'vendas_dia_mes', label: 'Vendas do dia e do mês', description: 'Total vendido no período atual com leitura consolidada do servidor.' },
      { id: 'ticket_medio', label: 'Ticket médio', description: 'Média de valor por pedido concluído no período selecionado.' },
      { id: 'meta', label: 'Meta', description: 'Acompanhamento de meta mensal definida pela própria loja.' },
      { id: 'origem', label: 'Origem dos pedidos', description: 'Distribuição entre salão, balcão, cardápio online e canais integrados.' },
      { id: 'formas_pagamento', label: 'Formas de pagamento', description: 'Separação por Pix, cartão, dinheiro e outros meios registrados.' },
      { id: 'alertas', label: 'Alertas operacionais', description: 'Avisos reais de turno, integrações, fiscal e pendências da loja.' },
      { id: 'onboarding_pct', label: 'Onboarding %', description: 'Progresso calculado pelas etapas reais de configuração da loja.' },
    ],
  },
  pix_online: {
    id: 'pix_online',
    label: 'Pix Online',
    parent: 'Caixa',
    tier: 'P1',
    status: 'pending',
    summary: 'Gestão financeira de Pix Online na operação da loja, pendente de integração bancária/PSP para leitura real e conciliação.',
    missingRequirement: 'Contrato de provedor homologado, consulta segura de saldo/extrato e trilha de auditoria para saques.',
    plannedBlocks: [
      { id: 'saldo', label: 'Saldo', description: 'Posição financeira consultada diretamente no provedor conectado.' },
      { id: 'extrato', label: 'Extrato', description: 'Entradas, estornos e liquidações conciliadas por pedido.' },
      { id: 'chaves', label: 'Chaves', description: 'Visualização e validação das chaves Pix vinculadas à conta.' },
      { id: 'qr', label: 'QR', description: 'Geração de QR Code vinculada a pedido ou cobrança autorizada.' },
      { id: 'limites', label: 'Limites', description: 'Consulta dos limites operacionais definidos pelo provedor.' },
      { id: 'saque', label: 'Saque', description: 'Solicitação de transferência sujeita a permissão e auditoria.' },
    ],
  },
  integracoes_status: {
    id: 'integracoes_status',
    label: 'Integrações',
    parent: 'Configurações',
    tier: 'P1',
    status: 'active',
    summary: 'As integrações ativas de Pagamentos, Canais iFood e WhatsApp ficam em Configurações → Integrações; demais integrações seguem pendentes.',
    missingRequirement: 'Novos conectores externos permanecem fora de uso até homologação.',
    activeDestination: { tab: 'impressao_salao', subTab: 'integracoes' },
  },
  treinamento: {
    id: 'treinamento',
    label: 'Treinamento',
    parent: 'Ajuda',
    tier: 'P1',
    status: 'pending',
    summary: 'Trilhas guiadas de operação para novos restaurantes e equipes, aguardando validação de progresso real por loja.',
    missingRequirement: 'Vinculação das trilhas aos eventos reais de cadastro, venda e fechamento.',
    plannedBlocks: [
      { id: 'primeiro_produto', label: 'Primeiro produto', description: 'Passo a passo para cadastrar categoria, produto e adicionais sem redundância.' },
      { id: 'primeiro_pedido', label: 'Primeiro pedido', description: 'Fluxo de criação, preparo, conferência e finalização de um pedido.' },
      { id: 'fechar_caixa', label: 'Fechar caixa', description: 'Conferência de movimentações, sangria, suprimento e fechamento do turno.' },
    ],
  },

  // P2 — Grouped pending roadmap items (no clutter on active screens)
  rel_receita_campanha: {
    id: 'rel_receita_campanha',
    label: 'Receita atribuída por campanha',
    parent: 'Relacionamento',
    tier: 'P2',
    status: 'pending',
    summary: 'Atribuição de pedidos e receita gerada por campanha, pendente de rastreamento consistente de conversão.',
    missingRequirement: 'Identificador persistido de campanha no pedido concluído.',
    requiredCapability: 'loyalty',
  },
  rel_recuperacao_inativo: {
    id: 'rel_recuperacao_inativo',
    label: 'Recuperação de inativo',
    parent: 'Relacionamento',
    tier: 'P2',
    status: 'pending',
    summary: 'Fluxo estruturado para reengajar clientes sem compra recente com medição de retorno.',
    missingRequirement: 'Regras de janela de inatividade e registro de envio autorizado.',
    requiredCapability: 'loyalty',
  },
  rel_aniversario: {
    id: 'rel_aniversario',
    label: 'Aniversário',
    parent: 'Relacionamento',
    tier: 'P2',
    status: 'pending',
    summary: 'Lista e ação programada para clientes aniversariantes respeitando consentimento de contato.',
    missingRequirement: 'Coleta validada de data de nascimento e controle de opt-in.',
    requiredCapability: 'loyalty',
  },
  rel_avaliacoes: {
    id: 'rel_avaliacoes',
    label: 'Avaliações',
    parent: 'Relacionamento',
    tier: 'P2',
    status: 'pending',
    summary: 'Painel consolidado de notas e comentários enviados por clientes após o pedido.',
    missingRequirement: 'Coleta pós-pedido padronizada e moderação por loja.',
  },
  est_importacao_nfe: {
    id: 'est_importacao_nfe',
    label: 'Importação de NFe',
    parent: 'Estoque & compras',
    tier: 'P2',
    status: 'pending',
    summary: 'Entrada de compras via arquivo XML de NFe com conferência de fornecedor e conversão de unidades.',
    missingRequirement: 'Parser validado de XML fiscal e conciliação manual de insumos.',
    requiredCapability: 'inventory',
  },
  est_cmv_produto: {
    id: 'est_cmv_produto',
    label: 'CMV por produto',
    parent: 'Estoque & compras',
    tier: 'P2',
    status: 'pending',
    summary: 'Custo de mercadoria vendida por produto a partir da ficha técnica e últimas compras.',
    missingRequirement: 'Ficha técnica completa e histórico consistente de custo unitário.',
    requiredCapability: 'inventory',
  },
  rep_comparativo_semanal: {
    id: 'rep_comparativo_semanal',
    label: 'Comparativo semanal',
    parent: 'Relatórios',
    tier: 'P2',
    status: 'pending',
    summary: 'Comparação entre semanas equivalentes para leitura de evolução de vendas e pedidos.',
    missingRequirement: 'Agregação semanal comparativa validada no backend.',
    requiredCapability: 'advanced_reports',
  },
  rep_funil_visita_pedido: {
    id: 'rep_funil_visita_pedido',
    label: 'Funil visita para pedido',
    parent: 'Relatórios',
    tier: 'P2',
    status: 'pending',
    summary: 'Acompanhamento entre acesso ao cardápio, sacola e pedido finalizado.',
    missingRequirement: 'Eventos agregados e anonimizados de navegação no cardápio público.',
    requiredCapability: 'advanced_reports',
  },
  rep_tempo_entrega: {
    id: 'rep_tempo_entrega',
    label: 'Tempo por etapa de entrega',
    parent: 'Relatórios',
    tier: 'P2',
    status: 'pending',
    summary: 'Medição do tempo entre confirmação, preparo, saída e entrega final.',
    missingRequirement: 'Carimbos obrigatórios de transição de status em todas as modalidades.',
    requiredCapability: 'advanced_reports',
  },
  online_cupom_boas_vindas: {
    id: 'online_cupom_boas_vindas',
    label: 'Cupom de boas-vindas',
    parent: 'Cardápio online',
    tier: 'P2',
    status: 'pending',
    summary: 'Configuração de benefício automático para primeira compra no cardápio online.',
    missingRequirement: 'Validação segura de primeira compra no servidor.',
    requiredCapability: 'coupons',
  },
  online_prova_social: {
    id: 'online_prova_social',
    label: 'Prova social',
    parent: 'Cardápio online',
    tier: 'P2',
    status: 'pending',
    summary: 'Exibição de sinais reais de avaliação e preferência de clientes no cardápio.',
    missingRequirement: 'Base real de avaliações verificadas por pedido.',
  },
  online_pausa_programada: {
    id: 'online_pausa_programada',
    label: 'Pausa programada',
    parent: 'Cardápio online',
    tier: 'P2',
    status: 'pending',
    summary: 'Agendamento de pausa temporária de produtos ou da loja sem alterar horários fixos.',
    missingRequirement: 'Rotina agendada no backend respeitando o fuso da loja.',
  },
  online_banner_campanha: {
    id: 'online_banner_campanha',
    label: 'Banner de campanha',
    parent: 'Cardápio online',
    tier: 'P2',
    status: 'pending',
    summary: 'Gerenciamento de banner promocional com vigência real e destino no cardápio.',
    missingRequirement: 'Contrato de mídia, recorte responsivo e janela de publicação.',
  },
  kds_tempo_pedido: {
    id: 'kds_tempo_pedido',
    label: 'Tempo por pedido',
    parent: 'Cozinha/KDS',
    tier: 'P2',
    status: 'pending',
    summary: 'Monitoramento do tempo real de preparo por pedido na fila da cozinha.',
    missingRequirement: 'Sincronização confiável dos marcos de início e pronto por item.',
    requiredCapability: 'kds',
  },
  kds_chamada_pronto: {
    id: 'kds_chamada_pronto',
    label: 'Chamada de pronto',
    parent: 'Cozinha/KDS',
    tier: 'P2',
    status: 'pending',
    summary: 'Aviso operacional imediato quando um pedido ou retirada fica pronto.',
    missingRequirement: 'Canal de alerta em tela e confirmação de leitura pela equipe.',
    requiredCapability: 'kds',
  },
  fin_recorrencia_anexo: {
    id: 'fin_recorrencia_anexo',
    label: 'Recorrência com anexo',
    parent: 'Financeiro',
    tier: 'P2',
    status: 'pending',
    summary: 'Lançamentos financeiros recorrentes com armazenamento seguro de comprovante.',
    missingRequirement: 'Armazenamento privado de anexos e geração automática sem duplicidade.',
    requiredCapability: 'advanced_reports',
  },
  fiscal_nfce_homologacao: {
    id: 'fiscal_nfce_homologacao',
    label: 'Emissão NFC-e em homologação',
    parent: 'Fiscal',
    tier: 'P2',
    status: 'pending',
    summary: 'Fluxo fiscal de NFC-e mantido em homologação e pendente de validação completa com contador.',
    missingRequirement: 'Credenciais fiscais, validação de rejeições e homologação oficial por UF.',
  },
  fiscal_xml_contador: {
    id: 'fiscal_xml_contador',
    label: 'Fechamento XML para o contador',
    parent: 'Fiscal',
    tier: 'P2',
    status: 'pending',
    summary: 'Exportação mensal agrupada dos documentos fiscais autorizados e cancelados.',
    missingRequirement: 'Consolidação auditada de XMLs emitidos no período.',
  },
  equipe_permissao_fina: {
    id: 'equipe_permissao_fina',
    label: 'Permissão fina',
    parent: 'Equipe',
    tier: 'P2',
    status: 'pending',
    summary: 'Controle granular por ação dentro de cada área operacional do painel.',
    missingRequirement: 'Validação de escopo granular em cada endpoint do backend.',
  },
  equipe_senha_gerente: {
    id: 'equipe_senha_gerente',
    label: 'Senha de gerente',
    parent: 'Equipe',
    tier: 'P2',
    status: 'pending',
    summary: 'Aprovação supervisionada para ações sensíveis como estorno e cancelamento.',
    missingRequirement: 'Fluxo seguro de verificação e auditoria do aprovador.',
  },
  equipe_historico_alteracoes: {
    id: 'equipe_historico_alteracoes',
    label: 'Histórico de alterações',
    parent: 'Equipe',
    tier: 'P2',
    status: 'pending',
    summary: 'Registro cronológico de mudanças de preço, permissão e configuração pela equipe.',
    missingRequirement: 'Trilha de auditoria consultável com filtros por usuário e data.',
  },
  entregas_rota_agrupada: {
    id: 'entregas_rota_agrupada',
    label: 'Rota agrupada',
    parent: 'Entregas',
    tier: 'P2',
    status: 'pending',
    summary: 'Agrupamento de pedidos próximos para despacho conjunto por entregador.',
    missingRequirement: 'Regras de ordenação e validação operacional em campo.',
  },
  entregas_acerto_entregador: {
    id: 'entregas_acerto_entregador',
    label: 'Acerto do entregador',
    parent: 'Entregas',
    tier: 'P2',
    status: 'pending',
    summary: 'Fechamento de corridas e valores a acertar por turno com cada entregador.',
    missingRequirement: 'Conciliação entre taxas de entrega, adiantamentos e recebimentos.',
  },

  // P3 — Single grouped Candidates marker (no individual tabs)
  candidatos_p3: {
    id: 'candidatos_p3',
    label: 'Candidatos',
    parent: 'Mapa de construção',
    tier: 'P3',
    status: 'pending',
    summary: 'Ideias agrupadas para avaliação futura, sem compromisso de escopo ou tela individual no painel.',
    missingRequirement: 'Priorização de produto e validação de demanda real antes de iniciar desenvolvimento.',
    plannedBlocks: [
      { id: 'fiado', label: 'Fiado', description: 'Controle de conta a prazo para clientes autorizados.' },
      { id: 'tablet_mesa', label: 'Tablet de mesa', description: 'Autoatendimento direto na mesa com integração ao salão.' },
      { id: 'rodizio', label: 'Rodízio', description: 'Modelo comercial por pessoa com controle de permanência.' },
      { id: 'preco_programado', label: 'Preço programado', description: 'Regras automáticas de preço por dia e horário.' },
      { id: 'multilojas', label: 'Multilojas', description: 'Visão consolidada para redes com múltiplas unidades.' },
      { id: 'api_publica', label: 'API pública', description: 'Acesso documentado para integrações externas de parceiros.' },
      { id: 'inteligencia_automacao', label: 'Inteligência e automação', description: 'Sugestões e rotinas automatizadas baseadas em dados reais.' },
      { id: 'autoatendimento_terminais', label: 'Autoatendimento e terminais', description: 'Totens e terminais dedicados ao autoatendimento.' },
      { id: 'tef', label: 'TEF', description: 'Integração direta com transferência eletrônica de fundos.' },
      { id: 'balanca', label: 'Balança', description: 'Leitura direta de peso para venda por quilo.' },
      { id: 'sms', label: 'SMS', description: 'Notificações transacionais por mensagem SMS.' },
    ],
  },
};

export function getPanelFeatureMeta(id: string): PanelFeatureEntry | undefined {
  return PANEL_FEATURE_REGISTRY[id];
}

export function isFeaturePending(id: string): boolean {
  return PANEL_FEATURE_REGISTRY[id]?.status === 'pending';
}

export function getPendingFeatureMeta(id: string): PanelFeatureEntry | undefined {
  const entry = PANEL_FEATURE_REGISTRY[id];
  return entry?.status === 'pending' ? entry : undefined;
}

export function getPendingFeaturesByTier(tier: PanelFeatureTier): readonly PanelFeatureEntry[] {
  return Object.values(PANEL_FEATURE_REGISTRY).filter(
    (entry) => entry.status === 'pending' && entry.tier === tier,
  );
}

export function getPendingFeaturesByParent(parent: string): readonly PanelFeatureEntry[] {
  return Object.values(PANEL_FEATURE_REGISTRY).filter(
    (entry) => entry.status === 'pending' && entry.parent === parent,
  );
}

export function getPendingFeaturesGroupedByParent(
  tier: PanelFeatureTier,
): readonly { parent: string; items: readonly PanelFeatureEntry[] }[] {
  const groups = new Map<string, PanelFeatureEntry[]>();
  for (const entry of getPendingFeaturesByTier(tier)) {
    const list = groups.get(entry.parent);
    if (list) list.push(entry);
    else groups.set(entry.parent, [entry]);
  }
  return Array.from(groups.entries()).map(([parent, items]) => ({ parent, items }));
}

export function isFeatureLockedForCapabilities(
  id: string,
  entitlements?: Readonly<Record<string, boolean | undefined>>,
): boolean {
  const capability = PANEL_FEATURE_REGISTRY[id]?.requiredCapability;
  if (!capability || !entitlements) return false;
  return entitlements[capability] === false;
}
