import { LEGAL_DOCUMENTS, LEGAL_VERSION, type LegalDocument } from './legalContentV37';

export const LEGAL_SOURCE_COMMIT = '03427cae3ff5ee38c177d90b02fb9b2cbe7e9904';
export const LEGAL_SOURCE_BLOB_SHA = 'ef71bf434db62906db0d0430a1afbbd08b634347';

const bySlug = new Map(LEGAL_DOCUMENTS.map(document => [document.slug, document]));

function requireDocument(slug: LegalDocument['slug']): LegalDocument {
  const document = bySlug.get(slug);
  if (!document || document.version !== LEGAL_VERSION) {
    throw new Error(`Documento jurídico indisponível ou desatualizado: ${slug}`);
  }
  return document;
}

export function contractLegalBundle() {
  return {
    terms: requireDocument('termos'),
    commercial: requireDocument('planos'),
    dpa: requireDocument('dpa'),
    privacy: requireDocument('privacidade'),
  };
}
