import test from 'node:test';
import assert from 'node:assert/strict';
import { LEGAL_DOCUMENTS, findLegalDocument } from '../src/legal/legalContent';
import { findLegalDocument as historical } from '../src/legal/legalContentV37';
import { contractLegalBundle } from '../src/legal/legalEvidence';

test('a Central resolve os oito documentos vigentes e preserva a leitura anterior', () => {
  assert.equal(new Set(LEGAL_DOCUMENTS.map(doc => doc.slug)).size, 8);
  for (const doc of LEGAL_DOCUMENTS) {
    const before = historical(doc.slug);
    assert.equal(before?.version, '3.7');
    const frozen = JSON.stringify(before);
    assert.equal(findLegalDocument(doc.slug)?.version, '3.8');
    assert.equal(JSON.stringify(historical(doc.slug)), frozen);
  }
  assert.equal(findLegalDocument('3.9/termos'), undefined);
  for (const doc of Object.values(contractLegalBundle())) {
    assert.equal(doc, findLegalDocument(doc.slug));
  }
});
