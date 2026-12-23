import test from 'node:test';
import assert from 'node:assert/strict';
import { reviewGroups } from '../src/domain/complementReview';

const base = {id:'a',nome:'Molhos da casa',tipo:'opcional' as const,min_selecoes:0,max_selecoes:2,
  produto_ids:['p','g'],opcoes:[{nome:'Vinagrete',preco_adicional:0,ativo:true},{nome:'Alho',preco_adicional:2,ativo:true}]};
const draft = {...base,id:'b',nome:' MÓLHOS  DA casa ',opcoes:[...base.opcoes].reverse()};
test('normaliza e ignora ordem e vínculos, sem alterar grupos compartilhados',()=>{
  assert.equal(reviewGroups([base],{...draft,produto_ids:[]})[0].equal,true);
  assert.deepEqual(base.produto_ids,['p','g']);
  assert.deepEqual(reviewGroups([base],base),[]);
});
test('somente nome, regras, ativação e preços diferentes não são equivalentes',()=>{
  for(const changed of [{max_selecoes:3},{min_selecoes:1},{tipo:'obrigatorio' as const},{validar_limites_no_pedido:true},
    {opcoes:[]},{opcoes:base.opcoes.map(o=>({...o,ativo:false}))},{opcoes:base.opcoes.map(o=>({...o,preco_adicional:5}))}])
    assert.equal(reviewGroups([base],{...draft,...changed})[0].equal,false);
});
test('não reutiliza índice entre lojas nem sugere por uma opção isolada',()=>{
  assert.equal(reviewGroups([base],draft).length,1);
  assert.deepEqual(reviewGroups([],draft),[]);
  assert.deepEqual(reviewGroups([base],{...draft,nome:'Extras',opcoes:[base.opcoes[0]]}),[]);
});
