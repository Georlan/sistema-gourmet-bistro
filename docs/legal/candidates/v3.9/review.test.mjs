import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { stripTypeScriptTypes } from 'node:module';
import { basename } from 'node:path';
import { SourceTextModule } from 'node:vm';

const manifest = JSON.parse(readFileSync(new URL('./manifest.json', import.meta.url), 'utf8'));
const expectedSlugs = [
  'termos', 'planos', 'privacidade', 'dpa', 'suboperadores', 'cookies',
  'cardapio-termos', 'cardapio-privacidade',
];
const expectedBase = Object.freeze({
  legalVersion: '3.8',
  sourcePath: 'src/legal/legalContentV38.ts',
  sourceCommit: 'be7f6014f4cdcf41516bc76a1cb774bfb71c9665',
  sourceBlob: 'db431d6aa89a8d9173c066d5b5161105006f29e7',
});

function frozenSource(filename) {
  assert.match(filename, /^legalContent(?:V\d+|Recurring)\.ts$/);
  return execFileSync('git', [
    'show', expectedBase.sourceCommit + ':src/legal/' + filename,
  ]);
}

async function frozenDocuments() {
  const modules = new Map();
  function load(filename) {
    if (!modules.has(filename)) {
      const source = stripTypeScriptTypes(frozenSource(filename).toString('utf8'));
      modules.set(filename, new SourceTextModule(source, { identifier: filename }));
    }
    return modules.get(filename);
  }
  const root = load(basename(expectedBase.sourcePath));
  await root.link(specifier => {
    assert.match(specifier, /^\.\/legalContent(?:V\d+|Recurring)$/);
    return load(specifier.slice(2) + '.ts');
  });
  await root.evaluate();
  assert.equal(root.namespace.LEGAL_VERSION, expectedBase.legalVersion);
  return root.namespace.LEGAL_DOCUMENTS;
}

test('o candidato não é publicável, ativável nem tem vigência', () => {
  assert.deepEqual(Object.keys(manifest).sort(), [
    'activationAllowed', 'base', 'candidateRevision', 'documents', 'effectiveAt', 'gates',
    'publishable', 'schemaVersion', 'scope', 'status', 'targetLegalVersion', 'unresolvedFields',
  ].sort());
  assert.equal(manifest.schemaVersion, 1);
  assert.equal(manifest.candidateRevision, '3.9.0-rc.2');
  assert.equal(manifest.targetLegalVersion, '3.9');
  assert.equal(manifest.status, 'review-only');
  assert.equal(manifest.publishable, false);
  assert.equal(manifest.activationAllowed, false);
  assert.equal(manifest.effectiveAt, null);
});

test('aprovação profissional, publicação e ativação são marcos vazios e separados', () => {
  assert.deepEqual(manifest.gates.map(({ id, status, evidence }) => [id, status, evidence]), [
    ['professionalApproval', 'pending', null],
    ['publication', 'not-requested', null],
    ['activation', 'not-requested', null],
  ]);
  assert.deepEqual(manifest.unresolvedFields, [
    'providerLegalName', 'providerTaxId', 'providerBusinessAddress', 'providerRepresentationEvidence',
    'supportChannel', 'privacyChannel', 'processorInventory', 'transferMechanisms',
    'fiscalAndRecipientEvidence', 'effectiveAt',
    'noticeAndReacceptance', 'cancellationAndExport', 'supportAndIncidentCommitments',
  ]);
});

test('todos os oito slugs sem textos privados são listados uma vez', () => {
  assert.deepEqual(manifest.documents.map(document => document.slug), expectedSlugs);
  for (const document of manifest.documents) {
    assert.deepEqual(Object.keys(document).sort(), [
      'approval', 'baseAnchors', 'overlay', 'reviewTopic', 'slug',
    ]);
    assert.equal(document.overlay, 'restricted-review');
    assert.equal(document.approval, 'pending');
    assert.ok(document.baseAnchors.length > 0);
  }
  assert.doesNotMatch(JSON.stringify(manifest), /\b\d{11,14}\b|\b\d{2}\.\d{3}\.\d{3}\/\d{4}-\d{2}\b|@/);
});

test('o manifesto mantém a proveniência real dos bytes congelados da Legal 3.8', () => {
  assert.deepEqual(manifest.base, expectedBase);
  const bytes = frozenSource(basename(expectedBase.sourcePath));
  const blob = createHash('sha1').update('blob ' + bytes.length + '\0').update(bytes).digest('hex');
  assert.equal(blob, expectedBase.sourceBlob);
  assert.deepEqual(readFileSync(expectedBase.sourcePath), bytes);
});

test('âncoras são validadas contra os oito documentos efetivos da base, com herança', async () => {
  const documents = await frozenDocuments();
  assert.deepEqual(Array.from(documents, document => document.slug), expectedSlugs);
  for (const candidate of manifest.documents) {
    const sections = documents.find(document => document.slug === candidate.slug).sections;
    for (const title of candidate.baseAnchors) {
      assert.ok(sections.some(section => section.title === title), candidate.slug + ' / ' + title);
    }
  }
});

test('fachadas e configuração do aceite não apontam para este candidato de revisão', () => {
  for (const path of [
    'src/legal/legalContent.ts', 'src/legal/legalEvidence.ts', 'src/legal/LegalPage.tsx',
    'src/legal/PlanContractPageV2.tsx', 'src/legal/ContractInviteAcceptPage.tsx',
    'src/components/assinatura/PendingContractOfferForm.tsx',
    'backend/app/legal_config.py', 'backend/app/routes/contracts.py',
  ]) {
    assert.doesNotMatch(readFileSync(path, 'utf8'), /candidates\/v3\.9|3\.9\.0-rc\.\d+|restricted-review/);
  }
});

test('a oferta continua na fachada pública PF e no pacote congelado', () => {
  const read = path => readFileSync(path, 'utf8');
  assert.match(read('src/legal/legalContent.ts'), /export \* from '\.\/legalContentV38'/);
  assert.match(read('src/legal/legalEvidence.ts'), /from '\.\/legalContentV38'/);
  const config = read('backend/app/legal_config.py');
  assert.match(config, /^LEGAL_VERSION = "3\.8"$/m);
  assert.match(config, /^PJ_APPROVED_LEGAL_BUNDLE: .* = None$/m);
  assert.match(read('src/legal/PlanContractPageV2.tsx'), /legal_version: LEGAL_VERSION/);
});
