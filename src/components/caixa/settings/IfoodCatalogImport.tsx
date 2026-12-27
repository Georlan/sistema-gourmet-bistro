import React, { useEffect, useRef, useState } from 'react';

const labels = {
  new: 'Novos', updates: 'Divergências', conflicts: 'Conflitos', unavailable: 'Indisponíveis',
  unlinked: 'Revisão manual', existing: 'Já vinculados',
};
const reasons: Record<string, string> = {
  invalid_price: 'Preço inválido ou ausente',
  invalid_name: 'Nome inválido ou ausente',
  invalid_metadata: 'Confira o código e a descrição',
  duplicate_in_batch: 'Item repetido no catálogo',
  item_id_mismatch: 'O ID do item não confere',
  unavailable: 'Indisponível no iFood',
  local_product_same_name_exists: 'Já existe um produto com esse nome',
  modifier_path_requires_manual_link: 'Confira o vínculo do complemento',
  missing_local_product: 'Produto local não encontrado',
  structure_requires_review: 'Confira as opções e os contextos de venda',
  category_requires_review: 'Confira a categoria',
};
const fields: Record<string, string> = { price: 'Preço', name: 'Nome', description: 'Descrição' };
const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const value = (v: string | number) => typeof v === 'number' ? currency.format(v) : v || 'Sem informação';
type Group = keyof typeof labels;
interface Row {
  external_path_key: string;
  name?: string;
  category_name?: string;
  price?: number;
  reason?: string;
  groups?: Array<{ id: string; name: string; min: number; max: number;
    options: Array<{ id: string; name: string; price: number }> }>;
  changes?: Record<string, { local: string | number; external: string | number }>;
}
type Preview = Record<Group, Row[]> & { preview_id: string; catalog_id: string };
const groups = Object.keys(labels) as Group[];

interface Props {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  merchantId: string;
  onApplied: () => Promise<void>;
}

export default function IfoodCatalogImport({ apiBaseUrl, authHeaders, merchantId, onApplied }: Props) {
  const [preview, setPreview] = useState<Preview | null>(null);
  const [selected, setSelected] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [result, setResult] = useState('');
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);

  async function run(apply: boolean) {
    if (busy || (apply && (!preview || !selected.length))) return;
    const ctrl = new AbortController();
    current.current = ctrl;
    setBusy(true);
    setError('');
    setResult('');
    try {
      const response = await fetch(
        apiBaseUrl + '/api/integracoes/canais/ifood/catalogo/importacao/ifood' + (apply ? '/aplicar' : ''), {
          method: 'POST', headers: { ...authHeaders, 'Content-Type': 'application/json' },
          signal: ctrl.signal, cache: 'no-store',
          body: JSON.stringify({
            merchant_id: merchantId,
            ...(apply && { catalog_id: preview?.catalog_id, preview_id: preview?.preview_id, external_path_keys: selected }),
          }),
        });
      if (!response.ok) {
        setError(response.status === 409 ? 'O catálogo mudou. Consulte a prévia novamente.'
          : [401, 403].includes(response.status) ? 'Confira a autorização da unidade e do módulo Catalog.'
            : response.status === 429 ? 'Limite de consultas atingido. Tente mais tarde.'
              : 'Não foi possível concluir. Consulte uma nova prévia antes de tentar de novo.');
        setPreview(null);
        return;
      }
      const data = await response.json();
      if (ctrl.signal.aborted) return;
      if (apply) {
        if (!Number.isInteger(data.created) || data.created < 0) throw new Error();
        setResult(data.created === 1 ? '1 produto criado e pausado.' : data.created
          ? `${data.created} produtos criados e pausados.` : 'Nenhum produto novo foi criado.');
        setPreview(null);
        await onApplied();
      } else {
        if (!data.preview_id || !data.catalog_id || !groups.every(g => Array.isArray(data[g])) ||
          !data.new.every((r: Row) => r.external_path_key && r.name && Number.isFinite(r.price) && Number(r.price) > 0)) {
          throw new Error();
        }
        setPreview(data);
        setSelected([]);
      }
    } catch {
      if (!ctrl.signal.aborted) {
        setPreview(null);
        setError('Não foi possível confirmar o resultado. Consulte a prévia novamente.');
      }
    } finally {
      if (!ctrl.signal.aborted) setBusy(false);
    }
  }

  return (
    <section aria-label="Importar do iFood" aria-busy={busy} className="space-y-3 border-b border-koma-border pb-4">
      <h3 className="font-bold text-koma-foreground">Importar do iFood · Teste</h3>
      <p className="text-sm text-koma-muted">Os produtos novos ficam pausados para revisão. Os preços atuais do KÔMA e o cardápio do iFood permanecem iguais.</p>
      <button type="button" disabled={busy} onClick={() => void run(false)}
        className="min-h-11 rounded-xl border border-koma-border px-4 text-sm font-semibold text-koma-foreground disabled:opacity-50">
        {preview ? 'Atualizar prévia' : 'Consultar cardápio'}
      </button>
      {busy && <p role="status">Aguarde a confirmação…</p>}
      {error && <p role="alert" className="text-sm text-koma-foreground">{error}</p>}
      {result && !busy && <p role="status" className="text-sm text-koma-foreground">{result}</p>}
      {preview && !busy && <>
        {groups.every(g => !preview[g].length) && <p role="status">O catálogo consultado está vazio.</p>}
        {groups.map(g => preview[g].length > 0 && (
          <details key={g} open={g === 'new'} className="text-sm text-koma-foreground">
            <summary className="cursor-pointer py-3 font-semibold">{labels[g]} ({preview[g].length})</summary>
            {g === 'new' && <label className="flex min-h-11 items-center gap-2">
              <input type="checkbox" checked={selected.length === preview.new.length}
                onChange={e => setSelected(e.target.checked ? preview.new.map(r => r.external_path_key) : [])} />
              Selecionar todos os novos
            </label>}
            {preview[g].map((row, index) => (
              <div key={index} className="border-t border-koma-border py-2 [overflow-wrap:anywhere]">
                <label className="flex min-h-11 items-center gap-2">
                  {g === 'new' && <input type="checkbox" checked={selected.includes(row.external_path_key)}
                    onChange={e => setSelected(e.target.checked ? [...selected, row.external_path_key]
                      : selected.filter(key => key !== row.external_path_key))} />}
                  <span>{row.name || row.external_path_key}{row.category_name && ' · ' + row.category_name}
                    {g === 'new' && row.price && ' · ' + currency.format(row.price)}</span>
                </label>
                {row.groups?.map(group => (
                  <div key={group.id} className="mb-2 ml-6 text-koma-muted">
                    <strong>{group.name} · {group.min === group.max ? `Escolha ${group.min}`
                      : group.min ? `Escolha de ${group.min} a ${group.max}` : `Opcional, até ${group.max}`}</strong>
                    <p>{group.options.map(o => o.name + (o.price ? ' +' + currency.format(o.price) : '')).join(' · ')}</p>
                  </div>
                ))}
                {row.reason && <p className="text-koma-muted">{reasons[row.reason] || 'Revisão necessária'}</p>}
                {Object.entries(row.changes || {}).map(([key, change]) => (
                  <p key={key} className="text-koma-muted">{fields[key] || key} · KÔMA {value(change.local)} · iFood {value(change.external)}</p>
                ))}
              </div>
            ))}
          </details>
        ))}
        {preview.new.length > 0 && <button type="button" disabled={!selected.length}
          onClick={() => void run(true)}
          className="min-h-11 rounded-xl bg-[var(--koma-action-bg)] px-4 text-sm font-bold text-[var(--koma-action-text)] disabled:opacity-50">
          Importar selecionados ({selected.length})
        </button>}
      </>}
    </section>
  );
}
