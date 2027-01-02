import { LEGAL_DOCUMENTS, LEGAL_VERSION, LEGAL_PF_381_ENABLED, type LegalDocument } from './legalContent';

export const LEGAL_SOURCE_COMMIT_V38 = 'be7f6014f4cdcf41516bc76a1cb774bfb71c9665';
export const LEGAL_SOURCE_BLOB_SHA_V38 = 'db431d6aa89a8d9173c066d5b5161105006f29e7';
export const LEGAL_SOURCE_COMMIT_V381 = '6cb40b57118aa9cf20fd7a5084e50ce18f25eb88';
export const LEGAL_SOURCE_BLOB_SHA_V381 = '8b80bd6aa905983aaa844ba7d0329e4dd0964fa6';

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
