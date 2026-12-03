import { LEGAL_DOCUMENTS, LEGAL_VERSION, type LegalDocument } from './legalContentV38';

export const LEGAL_SOURCE_COMMIT = 'be7f6014f4cdcf41516bc76a1cb774bfb71c9665';
export const LEGAL_SOURCE_BLOB_SHA = 'db431d6aa89a8d9173c066d5b5161105006f29e7';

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
