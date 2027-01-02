/** Immutable prospective PF snapshot. Effective only upon official publication.
 * Existing receipts and the separate future PJ version are not modified.
 */
import {
  LEGAL_DOCUMENTS as V38_DOCUMENTS,
  LEGAL_PROVIDER_LOCATION,
  LEGAL_PROVIDER_NAME,
  LEGAL_SUPPORT_SCHEDULE,
  type LegalDocument,
  type LegalDocumentSlug,
  type LegalSection,
} from './legalContentV38';

export type { LegalDocument, LegalDocumentSlug, LegalSection };
export { LEGAL_PROVIDER_LOCATION, LEGAL_PROVIDER_NAME, LEGAL_SUPPORT_SCHEDULE };

export const LEGAL_VERSION = '3.8.1';
export const LEGAL_EFFECTIVE_DATE = 'A partir da publicação oficial desta versão, sem efeito retroativo';

const termsTrial: LegalSection = {
  title: '11. Teste gratuito',
  paragraphs: [
    'O Pocket desta versão é elegível ao teste gratuito do componente fixo, nas mesmas condições dos planos Pro e Premium.',
    'Salvo oferta individual diferente, a primeira contratação comercial elegível recebe 7 dias completos sem cobrança do componente fixo, contados da data e hora do aceite eletrônico dos Termos de Contratação e das Condições Comerciais. Não há cobrança da mensalidade no aceite.',
    'A implantação mínima exige dados básicos do estabelecimento, horários de funcionamento, ao menos um produto ativo publicado no catálogo e modalidades de operação configuradas. A liberação operacional continua condicionada à implantação essencial; a implantação, a criação de senha, o primeiro pedido ou um novo acesso não adiam, reiniciam nem renovam o prazo gratuito já concedido.',
    'O comprovante individual registra a data e a hora do aceite eletrônico. A primeira cobrança do componente fixo vence ao término dos 7 dias completos, se a contratação permanecer vigente. Novo aceite, alteração de plano ou renovação de cliente existente não concede outro período gratuito. Contratações anteriores a esta versão preservam seu comprovante, prazo gratuito já concedido, calendário e condições comerciais; a publicação desta versão não os modifica retroativamente.',
    'Nesta versão, a comissão KÔMA sobre pedidos online é 0% nos três planos, inclusive durante o teste. Tarifas de terceiros permanecem separadas e são pagas pelo estabelecimento diretamente ao provedor conectado. O trial alcança somente o componente fixo.',
    'No Pix da mensalidade, cada QR Code é uma cobrança independente e não cria débito automático para períodos posteriores.',
  ],
};
const plansTrial: LegalSection = {
  title: '7. Teste gratuito de 7 dias',
  paragraphs: [
    'Salvo oferta individual diferente, na primeira contratação comercial elegível de Pocket, Pro ou Premium o prazo gratuito do componente fixo inicia-se na data e hora do aceite eletrônico registrado. São 7 dias completos, independentemente da data de implantação, liberação ou primeiro acesso.',
    'O prazo concedido não é reiniciado por novo aceite, troca de plano, renovação, login ou conclusão de configuração. O primeiro vencimento ocorre após o fim do prazo gratuito. A data contratual de cada vencimento não é deslocada pela data de emissão, pagamento em atraso ou envio de aviso. Esta versão não altera retroativamente condições ou calendário de contratos anteriores.',
    'Durante o teste, a comissão KÔMA sobre pedidos online é 0% nos três planos. Tarifas de terceiros permanecem separadas e são pagas pelo estabelecimento diretamente ao provedor conectado.',
    'O cancelamento solicitado antes do fim do período gratuito impede a primeira cobrança do componente fixo. Na primeira contratação, o titular pode cancelar pela inscrição privada antes da ativação da conta; após a ativação, em Meu Plano. Se houver cobrança já emitida ou o período gratuito tiver terminado, aplicam-se as regras de cancelamento, pagamento e estorno do contrato.',
  ],
};
const plansLate: LegalSection = {
  title: '11. Inadimplência',
  paragraphs: [
    'Após o vencimento contratual existe tolerância de 5 dias corridos, contados do vencimento e não da emissão da cobrança, de avisos, da leitura de mensagens ou de um novo acesso. Persistindo o atraso após o prazo, o KÔMA pode suspender de forma reversível funcionalidades operacionais até a regularização.',
    'Se a inadimplência ultrapassar 30 dias corridos, o contrato poderá ser encerrado após comunicação ao contato oficial, preservadas a janela de exportação e as retenções legalmente necessárias.',
    'A suspensão por inadimplência não autoriza hard delete imediato dos dados.',
  ],
};

export const LEGAL_DOCUMENTS: LegalDocument[] = V38_DOCUMENTS.map(doc => ({
  ...doc,
  version: LEGAL_VERSION,
  effectiveDate: LEGAL_EFFECTIVE_DATE,
  sections: doc.sections.map(section => {
    const key = section.title.split('.', 1)[0];
    const selected = doc.slug === 'termos' && key === '11' ? termsTrial
      : doc.slug === 'planos' && key === '7' ? plansTrial
      : doc.slug === 'planos' && key === '11' ? plansLate : section;
    return { ...selected, paragraphs: selected.paragraphs ? [...selected.paragraphs] : undefined,
      bullets: selected.bullets ? [...selected.bullets] : undefined };
  }),
}));
