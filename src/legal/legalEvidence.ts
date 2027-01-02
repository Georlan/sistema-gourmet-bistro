import { LEGAL_DOCUMENTS, LEGAL_VERSION, LEGAL_PF_381_ENABLED, type LegalDocument } from './legalContent';

export const LEGAL_SOURCE_COMMIT_V38 = 'be7f6014f4cdcf41516bc76a1cb774bfb71c9665';
export const LEGAL_SOURCE_BLOB_SHA_V38 = 'db431d6aa89a8d9173c066d5b5161105006f29e7';
export const LEGAL_SOURCE_COMMIT_V381 = '203f789e6c1eea3a1893bd1e7482ae0274877525';
export const LEGAL_SOURCE_BLOB_SHA_V381 = 'bf1a0b2a6dfc56417b359e5c0f7b9d97e4855cd4';

export const LEGAL_SOURCE_COMMIT = LEGAL_PF_381_ENABLED ? LEGAL_SOURCE_COMMIT_V381 : LEGAL_SOURCE_COMMIT_V38;
export const LEGAL_SOURCE_BLOB_SHA = LEGAL_PF_381_ENABLED ? LEGAL_SOURCE_BLOB_SHA_V381 : LEGAL_SOURCE_BLOB_SHA_V38;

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
