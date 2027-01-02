import test from 'node:test';
import assert from 'node:assert/strict';
import { LEGAL_DOCUMENTS as candidate, LEGAL_VERSION as candidateVersion } from '../src/legal/legalContentV381Candidate';
import { LEGAL_DOCUMENTS as active, LEGAL_VERSION } from '../src/legal/legalContent';
import { readFileSync } from 'node:fs';

test('candidate has prospective commercial dates and does not activate its legal version',()=>{
  assert.equal(LEGAL_VERSION,'3.8');
  assert.equal(candidateVersion,'3.8.1');
  assert.equal(candidate.length,active.length);
  const text=(docs:typeof active,slug:string,section:string)=>docs.find(d=>d.slug===slug)?.sections.find(s=>s.title.startsWith(section))?.paragraphs?.join(' ')??'';
  assert.match(text(active,'termos','11.'),/não começa durante inscrição, aceite/);
  assert.match(text(candidate,'termos','11.'),/contados da data e hora do aceite eletrônico/);
  assert.match(text(candidate,'termos','11.'),/Novo aceite de termos ou renovação de cliente existente não concede outro teste/);
  assert.match(text(candidate,'planos','11.'),/5 dias corridos, contados do vencimento e não da emissão/);
  assert.match(readFileSync('backend/app/legal_config.py','utf8'),/LEGAL_VERSION = "3\.8"/);
});
