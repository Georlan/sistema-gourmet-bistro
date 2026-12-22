import type { GrupoModificador } from '../components/cardapio/ComplementosTab';

export const normalizeChoice = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').trim().replace(/\s+/g,' ').toLowerCase();

function describe(g: GrupoModificador) {
  const options = g.opcoes.filter(o=>o.nome.trim()).map(o=>[
    normalizeChoice(o.nome), Number(o.preco_adicional), o.ativo !== false, o.opcao_origem_id || null,
  ]).sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b)));
  return {
    name: normalizeChoice(g.nome),
    names: JSON.stringify(options.map(o=>o[0])),
    prices: JSON.stringify(options.map(o=>o[1])),
    availability: JSON.stringify(options.map(o=>o.slice(2))),
    rule: JSON.stringify([g.tipo,g.min_selecoes,g.max_selecoes,!!g.validar_limites_no_pedido,
      g.tipo==='meio_a_meio' ? g.regra_preco_meio_a_meio || 'maior_preco' : null,
      g.grupo_origem_id || null,g.preco_novo_adicional ?? null,g.preco_novo_ovo ?? null]),
  };
}

// A lista já vem autenticada. Não manter índice global entre sessões.
export function reviewGroups(groups: GrupoModificador[], draft: GrupoModificador) {
  const target = describe(draft);
  return groups.flatMap(group=>{
    if(group.id===draft.id) return [];
    const other = describe(group);
    const sameName = other.name===target.name;
    const sameOptions = other.names===target.names && target.names!=='[]';
    if(!sameName && !sameOptions) return [];
    const differences = [
      !sameName && 'nome', !sameOptions && 'opções', sameOptions && other.prices!==target.prices && 'preços',
      other.rule!==target.rule && 'regra de seleção ou cobrança',
      sameOptions && other.availability!==target.availability && 'disponibilidade ou origem',
    ].filter(Boolean);
    return [{group, equal: differences.length===0, reason: differences.length
      ? (sameName?'Mesmo nome':'Mesmas opções')+' · Diferenças em '+differences.join(', ')
      : 'Nome, opções, preços, disponibilidade e regras coincidem.'}];
  }).sort((a,b)=>Number(b.equal)-Number(a.equal));
}
