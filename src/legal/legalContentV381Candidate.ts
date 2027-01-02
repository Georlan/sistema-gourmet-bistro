/** Candidate ONLY. Do not export from legalContent.ts or legalEvidence.ts until
 * formal approval, dated publication, and immutable commit/blob provenance.
 * The existing PF v3.8 and the planned PJ 3.9 are not modified.
 */
import {
  LEGAL_DOCUMENTS as V38_DOCUMENTS,
  type LegalDocument,
  type LegalSection,
} from './legalContentV38';

export const LEGAL_VERSION = '3.8.1';
export const LEGAL_EFFECTIVE_DATE = 'A definir após aprovação';

const termsTrial: LegalSection = {
  title: '11. Teste gratuito',
  paragraphs: [
    'Pocket, Pro e Premium são elegíveis ao teste gratuito do componente fixo nas mesmas condições.',
    'Salvo oferta individual diferente, a primeira contratação comercial elegível recebe 7 dias completos sem cobrança do componente fixo, contados da data e hora do aceite eletrônico dos Termos de Contratação e das Condições Comerciais. Não há cobrança da mensalidade no aceite.',
    'A implantação mínima exige dados básicos do estabelecimento, horário, ao menos um produto ativo e modalidades de operação configuradas. A implantação, a criação de senha, o primeiro pedido ou um novo acesso não adiam, reiniciam nem renovam o prazo gratuito já concedido.',
    'O comprovante individual informa o momento do aceite e o início do período gratuito. A primeira mensalidade vence após os 7 dias completos, se houver contratação válida ainda vigente. Novo aceite de termos ou renovação de cliente existente não concede outro teste gratuito.',
    'Nesta versão, a comissão KÔMA sobre pedidos online é 0% nos três planos, inclusive durante o teste. Tarifas de terceiros permanecem separadas e são pagas pelo estabelecimento diretamente ao provedor conectado. O trial alcança somente o componente fixo.',
    'No Pix da mensalidade, cada QR Code é uma cobrança independente e não cria débito automático para períodos posteriores.',
  ],
};
const plansTrial: LegalSection = {
  title: '7. Teste gratuito de 7 dias',
  paragraphs: [
    'Salvo oferta individual diferente, na primeira contratação comercial elegível de Pocket, Pro ou Premium o prazo gratuito do componente fixo inicia-se na data e hora do aceite eletrônico registrado. São 7 dias completos, independentemente da data de implantação, liberação ou primeiro acesso.',
    'O prazo concedido não é reiniciado por novo aceite, troca de plano, renovação, login ou conclusão de configuração. O primeiro vencimento ocorre após o fim do prazo gratuito. A data contratual do vencimento não é deslocada pela data de emissão, pagamento ou envio de aviso.',
    'Durante o teste, a comissão KÔMA sobre pedidos online é 0% nos três planos. Tarifas de terceiros permanecem separadas e são pagas pelo estabelecimento diretamente ao provedor conectado.',
    'O cancelamento da recorrência antes do fim do trial impede a primeira cobrança fixa quando houver componente fixo recorrente.',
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
