import {
  LEGAL_DOCUMENTS as LEGAL_V36_DOCUMENTS,
  LEGAL_PROVIDER_LOCATION,
  LEGAL_PROVIDER_NAME,
  LEGAL_SUPPORT_SCHEDULE,
  type LegalDocument,
  type LegalDocumentSlug,
  type LegalSection,
} from './legalContentV36';

export type { LegalDocument, LegalDocumentSlug, LegalSection };
export { LEGAL_PROVIDER_LOCATION, LEGAL_PROVIDER_NAME, LEGAL_SUPPORT_SCHEDULE };

export const LEGAL_VERSION = '3.7';
export const LEGAL_EFFECTIVE_DATE = '29/11/2026';

// Snapshot congelado: novas versões não podem alterar este texto.
const plansSections: Record<string, LegalSection> = {
  '1': {
    title: '1. Catálogo e preços',
    bullets: [
      'Pocket: R$ 99,90 por mês + 0% de comissão KÔMA sobre pagamentos online aprovados elegíveis.',
      'Pro: R$ 179,90 por mês + 0% de comissão KÔMA sobre pagamentos online aprovados elegíveis.',
      'Premium: R$ 299,90 por mês + 0% de comissão KÔMA sobre pagamentos online aprovados elegíveis.',
      'A implantação padrão é gratuita. Implantação VIP opcional: R$ 299,00, com cadastro assistido de até 80 produtos com complementos e sessão remota de 45 minutos.',
      'Adicionais especializados e licenças por equipamento exigem oferta específica, homologação e aceite próprio. Não há adicional avulso disponível para contratação nesta etapa. Nenhum totem é incluído nas novas ofertas.',
      'Preços indicativos de módulos em preparação não constituem contratação, cobrança ou garantia de prazo. Recursos em homologação não compõem a oferta disponível.',
      'Tarifas de provedores de pagamento e hardware são cobrados separadamente, quando aplicáveis.',
      'Contratos anteriores e benefícios Founders (até cinco beneficiários históricos, R$ 79,90 por mês e licenças adicionais homologadas gratuitas) permanecem preservados.',
    ],
  },
  '2': {
    title: '2. KÔMA Pocket',
    bullets: [
      'Caixa, mesas, comandas, balcão, App do Garçom e gestão de equipe.',
      'Cardápio digital, QR Code, retirada e delivery próprio, fila de preparo na tela, histórico de pedidos e clientes.',
      'Não inclui KDS dedicado, impressão automática, app do entregador, estoque, relatórios avançados ou fidelidade.',
    ],
  },
  '3': {
    title: '3. KÔMA Pro',
    bullets: [
      'Inclui os recursos do Pocket, KDS, impressão automática com infraestrutura compatível, aplicativo do entregador, estoque, fichas técnicas, compras, inventário e relatórios avançados.',
      'Produção por lotes e funcionalidades avançadas de perdas e validade dependem de homologação operacional.',
      'Não inclui pontos, cashback e cupons. Acessos ao motor B8 já concedidos permanecem preservados.',
    ],
  },
  '4': {
    title: '4. KÔMA Premium',
    bullets: [
      'Inclui os recursos do Pro, pontos, cashback, cupons, ferramentas de relacionamento e atendimento prioritário em horário comercial.',
      'Financeiro completo (contas a pagar e receber, DRE e fluxo de caixa) está em homologação para a oferta Premium; automações externas de recompra ainda não estão liberadas.',
      'Totem, tablet, equipamentos especializados, fiscal, iFood e outros adicionais não são automaticamente incluídos nas novas ofertas.',
    ],
  },
  '5': {
    title: '5. Modalidade anual',
    paragraphs: [
      'Para Pocket, Pro e Premium, a modalidade anual aplica 10% de desconto exclusivamente ao componente fixo. Valores desta versão: Pocket R$ 1.078,92 por ano, equivalente a R$ 89,91 por mês; Pro R$ 1.942,92 por ano, equivalente a R$ 161,91 por mês; Premium R$ 3.238,92 por ano, equivalente a R$ 269,91 por mês.',
      'A comissão KÔMA sobre pedidos online permanece em 0%. O desconto anual da base não se aplica automaticamente a adicionais.',
      'O valor mensal equivalente é apenas referência comparativa. As condições do meio de pagamento e da renovação são apresentadas na contratação.',
    ],
  },
};

export const LEGAL_DOCUMENTS: LegalDocument[] = LEGAL_V36_DOCUMENTS.map(document => ({
  ...document,
  version: LEGAL_VERSION,
  effectiveDate: LEGAL_EFFECTIVE_DATE,
  sections: document.sections.map(section => {
    const replacement = document.slug === 'planos' ? plansSections[section.title.split('.', 1)[0]] : undefined;
    const selected = replacement ?? section;
    return {
      ...selected,
      paragraphs: selected.paragraphs ? [...selected.paragraphs] : undefined,
      bullets: selected.bullets ? [...selected.bullets] : undefined,
    };
  }),
}));

export function findLegalDocument(slug: string): LegalDocument | undefined {
  return LEGAL_DOCUMENTS.find(document => document.slug === slug);
}
