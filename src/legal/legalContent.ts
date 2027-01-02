// Fachada canônica: o pacote novo só é selecionado no build autorizado.
// O legado permanece imutável, e a versão PJ segue separada.
import * as V38 from './legalContentV38';
import * as V381 from './legalContentV381';
import type { LegalDocument } from './legalContentV38';

export type { LegalDocument, LegalDocumentSlug, LegalSection } from './legalContentV38';
export { LEGAL_PROVIDER_LOCATION, LEGAL_PROVIDER_NAME, LEGAL_SUPPORT_SCHEDULE } from './legalContentV38';

export const LEGAL_PF_381_ENABLED = import.meta.env?.VITE_KOMA_LEGAL_PF_381_ENABLED === 'true';
export function selectLegalContent(prospective: boolean) {
  return prospective ? V381 : V38;
}
const selected = selectLegalContent(LEGAL_PF_381_ENABLED);
export const LEGAL_VERSION = selected.LEGAL_VERSION;
export const LEGAL_EFFECTIVE_DATE = selected.LEGAL_EFFECTIVE_DATE;
export const LEGAL_DOCUMENTS = selected.LEGAL_DOCUMENTS;

export function findLegalDocument(slug: string): LegalDocument | undefined {
  return LEGAL_DOCUMENTS.find(document => document.slug === slug);
}
