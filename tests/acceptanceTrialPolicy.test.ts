import test from 'node:test';
import assert from 'node:assert/strict';
import { LEGAL_DOCUMENTS as candidate, LEGAL_VERSION as candidateVersion } from '../src/legal/legalContentV381';
import { LEGAL_DOCUMENTS as active, LEGAL_VERSION } from '../src/legal/legalContent';
import { readFileSync } from 'node:fs';

test('candidate has prospective commercial dates and does not activate its legal version',()=>{
  assert.equal(LEGAL_VERSION,'3.8');
  assert.equal(candidateVersion,'3.8.1');
  assert.equal(candidate.length,active.length);
  const text=(docs:typeof active,slug:string,section:string)=>docs.find(d=>d.slug===slug)?.sections.find(s=>s.title.startsWith(section))?.paragraphs?.join(' ')??'';
  assert.match(text(active,'termos','11.'),/não começa durante inscrição, aceite/);
  assert.match(text(candidate,'termos','11.'),/contados da data e hora do aceite eletrônico/);
  assert.match(text(candidate,'termos','11.'),/Novo aceite, alteração de plano ou renovação de cliente existente não concede outro período gratuito/);
  assert.match(text(candidate,'planos','11.'),/5 dias corridos, contados do vencimento e não da emissão/);
  assert.match(readFileSync('backend/app/legal_config.py','utf8'),/KOMA_LEGAL_PF_381_ENABLED/);
});

test('only intended clauses changed and backend canonical policy evidence matches frontend',()=>{
  const normalize=(v:unknown):unknown=>Array.isArray(v)?v.map(normalize):v&&typeof v==='object'?Object.fromEntries(Object.entries(v as Record<string,unknown>).filter(([,x])=>x!==undefined).sort(([a],[b])=>a.localeCompare(b)).map(([k,x])=>[k,normalize(x)])):v;
  for(const a of active){
    const b=candidate.find(d=>d.slug===a.slug)!;
    assert.deepEqual(normalize({...a,version:candidateVersion,effectiveDate:b.effectiveDate,sections:a.sections.filter(x=>!(a.slug==='termos'&&x.title.startsWith('11.'))&&!(a.slug==='planos'&&(x.title.startsWith('7.')||x.title.startsWith('11.'))))}),normalize({...b,sections:b.sections.filter(x=>!(b.slug==='termos'&&x.title.startsWith('11.'))&&!(b.slug==='planos'&&(x.title.startsWith('7.')||x.title.startsWith('11.'))))}));
  }
  const fixture=JSON.parse(readFileSync('backend/tests/fixtures/legal_381_documents.json','utf8'));
  for(const [key,slug] of Object.entries({terms:'termos',commercial:'planos',dpa:'dpa',privacy:'privacidade'})) {
    assert.deepEqual(normalize(fixture[key]),normalize(candidate.find(d=>d.slug===slug)));
  }
});
