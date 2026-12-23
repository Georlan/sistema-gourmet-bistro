import {
  LEGAL_DOCUMENTS as LEGAL_V37_DOCUMENTS,
  LEGAL_PROVIDER_LOCATION,
  LEGAL_PROVIDER_NAME,
  LEGAL_SUPPORT_SCHEDULE,
  type LegalDocument,
  type LegalDocumentSlug,
  type LegalSection,
} from './legalContentV37';

export type { LegalDocument, LegalDocumentSlug, LegalSection };
export { LEGAL_PROVIDER_LOCATION, LEGAL_PROVIDER_NAME, LEGAL_SUPPORT_SCHEDULE };

export const LEGAL_VERSION = '3.8';
export const LEGAL_EFFECTIVE_DATE = '03/12/2026';

// Snapshot congelado: novas versões não podem alterar este texto.
const plansSections: Record<string, LegalSection> = {
  '6': {
    title: '6. Métodos de pagamento da assinatura',
    paragraphs: [
      'Quando houver componente fixo, o checkout KÔMA apresenta os meios de pagamento efetivamente disponíveis e habilitados pelo backend para o ciclo contratado, com cobrança da mensalidade SaaS via Pix por QR Code dinâmico interoperável (provedor Asaas), com tarifa do meio Pix absorvida pelo KÔMA no preço-base vigente.',
      'No Pix mensal ou anual convencional, cada vencimento gera cobrança própria por QR Code e Pix Copia e Cola, sem débito automático em conta. Pix Automático, boleto bancário e cartão de crédito somente são ofertados quando expressamente habilitados e homologados na contratação.',
      'A conexão do restaurante para receber pagamentos de seus próprios clientes (Mercado Pago, PagBank ou Pix Direto) é independente do meio utilizado para pagar a mensalidade do KÔMA.',
    ],
  },
};

const REFUND_CYCLE_SECTION: LegalSection = {
  title: '10. Estornos, contestação e acesso por ciclo',
  paragraphs: [
    'Estornos e contestações seguem a regra de acesso por ciclo: estorno parcial concluído não revoga o acesso ao período pago nem cancela automaticamente a assinatura.',
    'Estorno integral concluído referente ao ciclo vigente encerra a cobertura paga daquele ciclo após decisão auditada, sem gerar nova cobrança automática. Estorno integral referente a ciclo anterior preserva ciclo posterior já liquidado.',
    'Pedidos de estorno pendentes, em processamento ou negados pelo provedor preservam o acesso vigente e não geram reversão financeira. Consultas de histórico, exportação de dados e suporte permanecem disponíveis durante eventuais revisões.',
  ],
};

export const LEGAL_DOCUMENTS: LegalDocument[] = LEGAL_V37_DOCUMENTS.map(document => {
  const mappedSections: LegalSection[] = document.sections.map(section => {
    const replacement = document.slug === 'planos' ? plansSections[section.title.split('.', 1)[0]] : undefined;
    const selected = replacement ?? section;
    return {
      ...selected,
      paragraphs: selected.paragraphs ? [...selected.paragraphs] : undefined,
      bullets: selected.bullets ? [...selected.bullets] : undefined,
    };
  });

  if (document.slug === 'planos') {
    mappedSections.push({
      ...REFUND_CYCLE_SECTION,
      paragraphs: REFUND_CYCLE_SECTION.paragraphs ? [...REFUND_CYCLE_SECTION.paragraphs] : undefined,
    });
  }

  return {
    ...document,
    version: LEGAL_VERSION,
    effectiveDate: LEGAL_EFFECTIVE_DATE,
    sections: mappedSections,
  };
});

export function findLegalDocument(slug: string): LegalDocument | undefined {
  return LEGAL_DOCUMENTS.find(document => document.slug === slug);
}
