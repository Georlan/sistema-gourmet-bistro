import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CalendarClock,
  ChevronDown,
  FileUp,
  PackageCheck,
  Plus,
  RefreshCw,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react';
import type {
  B8LoteEstoque,
  B8PedidoCompra,
  B8PerdaEstoque,
  B8XmlPreviewResponse,
} from '../../contracts/b8Contracts';
import type { Distribuidor, Insumo } from '../../types';
import { snapshotFetch as fetch } from '../../utils/snapshotFetch';

interface EstoqueLotesPerdasTabProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  insumos: Insumo[];
  distribuidores: Distribuidor[];
  showToast: (msg: string, type?: 'success' | 'error' | 'warning' | 'info') => void;
  onChanged: () => void;
}

type ActiveComposer = 'compra' | 'perda' | null;
type ViewFilter = 'todos' | 'compras' | 'lotes' | 'perdas';

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}

function purchaseStatusBadge(status: string) {
  if (status === 'recebido') return { label: 'Recebido', className: 'koma-badge-success' };
  if (status === 'recebido_parcial') return { label: 'Recebido parcial', className: 'koma-badge-warning' };
  if (status === 'cancelado') return { label: 'Cancelado', className: 'koma-badge-neutral' };
  return { label: 'Aberto', className: 'koma-badge-info' };
}

function lossCategoryLabel(category: string) {
  return ({
    vencimento: 'Vencimento',
    avaria: 'Avaria / Queda',
    erro_preparo: 'Erro de preparo',
    sobra_buffet: 'Sobra descartada',
    outro: 'Outro',
  } as Record<string, string>)[category] || category;
}

export default function EstoqueLotesPerdasTab({
  apiBaseUrl,
  authHeaders,
  insumos,
  distribuidores,
  showToast,
  onChanged,
}: EstoqueLotesPerdasTabProps) {
  const [lotes, setLotes] = useState<B8LoteEstoque[]>([]);
  const [compras, setCompras] = useState<B8PedidoCompra[]>([]);
  const [perdas, setPerdas] = useState<B8PerdaEstoque[]>([]);
  const [loading, setLoading] = useState(true);
  const [activeComposer, setActiveComposer] = useState<ActiveComposer>(null);
  const [viewFilter, setViewFilter] = useState<ViewFilter>('todos');

  // Perda detalhada
  const [perdaInsumoId, setPerdaInsumoId] = useState(insumos[0]?.id || '');
  const [perdaQtd, setPerdaQtd] = useState('');
  const [perdaCategoria, setPerdaCategoria] = useState('vencimento');
  const [perdaObs, setPerdaObs] = useState('');

  // Pedido de compra
  const [compraDistribuidorId, setCompraDistribuidorId] = useState(distribuidores[0]?.id || '');
  const [compraInsumoId, setCompraInsumoId] = useState(insumos[0]?.id || '');
  const [compraQtd, setCompraQtd] = useState('');
  const [compraFator, setCompraFator] = useState('1');
  const [compraCusto, setCompraCusto] = useState('');
  const [gerarCpRecebimento, setGerarCpRecebimento] = useState(true);

  // Recebimento parcial/total
  const [recebimentoTarget, setRecebimentoTarget] = useState<B8PedidoCompra | null>(null);
  const [recebimentoQtds, setRecebimentoQtds] = useState<Record<number, string>>({});
  const [recebimentoVenc, setRecebimentoVenc] = useState(todayIso);

  // Conferência XML NF-e De-Para
  const xmlInputRef = useRef<HTMLInputElement | null>(null);
  const [xmlPreview, setXmlPreview] = useState<B8XmlPreviewResponse | null>(null);
  const [xmlMappings, setXmlMappings] = useState<Array<{ insumo_id: string; fator_conversao: string; data_validade: string }>>([]);
  const [xmlGerarCp, setXmlGerarCp] = useState(true);
  const [xmlVencCp, setXmlVencCp] = useState(todayIso);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [lRes, cRes, pRes] = await Promise.all([
        fetch(`${apiBaseUrl}/b8/supply/lotes`, { headers: authHeaders }),
        fetch(`${apiBaseUrl}/b8/supply/pedidos-compra`, { headers: authHeaders }),
        fetch(`${apiBaseUrl}/b8/supply/perdas`, { headers: authHeaders }),
      ]);
      if (lRes.ok) {
        const list = await lRes.json();
        setLotes(Array.isArray(list) ? list : []);
      }
      if (cRes.ok) {
        const list = await cRes.json();
        setCompras(Array.isArray(list) ? list : []);
      }
      if (pRes.ok) {
        const list = await pRes.json();
        setPerdas(Array.isArray(list) ? list : []);
      }
    } finally {
      setLoading(false);
    }
  }, [apiBaseUrl, authHeaders]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  useEffect(() => {
    if (!perdaInsumoId && insumos[0]?.id) setPerdaInsumoId(insumos[0].id);
    if (!compraInsumoId && insumos[0]?.id) setCompraInsumoId(insumos[0].id);
    if (!compraDistribuidorId && distribuidores[0]?.id) setCompraDistribuidorId(distribuidores[0].id);
  }, [compraDistribuidorId, compraInsumoId, distribuidores, insumos, perdaInsumoId]);

  const insumoById = useMemo(
    () => new Map(insumos.map((item) => [item.id, item])),
    [insumos],
  );

  const today = todayIso();
  const openPurchasesCount = useMemo(
    () => compras.filter((c) => c.status !== 'recebido' && c.status !== 'cancelado').length,
    [compras],
  );
  const expiredLotsCount = useMemo(
    () => lotes.filter((l) => Boolean(l.data_validade && l.data_validade < today)).length,
    [lotes, today],
  );
  const totalLossesValue = useMemo(
    () => perdas.reduce((sum, item) => sum + Number(item.custo_estimado || 0), 0),
    [perdas],
  );

  const handleRegistrarPerda = async (e: React.FormEvent) => {
    e.preventDefault();
    const qtd = Number(perdaQtd);
    if (!perdaInsumoId || !qtd || qtd <= 0) {
      showToast('Informe ingrediente e quantidade válida para perda.', 'warning');
      return;
    }
    const res = await fetch(`${apiBaseUrl}/b8/supply/perdas`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        insumo_id: perdaInsumoId,
        quantidade: qtd,
        categoria_perda: perdaCategoria,
        observacao: perdaObs.trim(),
      }),
    });
    if (res.ok) {
      setPerdaQtd('');
      setPerdaObs('');
      setActiveComposer(null);
      showToast('Perda registrada no controle FEFO.', 'success');
      await loadData();
      onChanged();
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Erro ao registrar perda.', 'error');
    }
  };

  const handleCriarCompra = async (e: React.FormEvent) => {
    e.preventDefault();
    const qtd = Number(compraQtd);
    const fator = Number(compraFator) || 1;
    const custo = Number(compraCusto);
    if (!compraDistribuidorId || !compraInsumoId || !qtd || qtd <= 0 || custo < 0) {
      showToast('Selecione fornecedor, ingrediente, quantidade e custo unitário.', 'warning');
      return;
    }
    const res = await fetch(`${apiBaseUrl}/b8/supply/pedidos-compra`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        distribuidor_id: compraDistribuidorId,
        data_emissao: todayIso(),
        itens: [
          {
            insumo_id: compraInsumoId,
            quantidade_pedida: qtd,
            fator_conversao: fator,
            preco_unitario_previsto: custo,
          },
        ],
      }),
    });
    if (res.ok) {
      setCompraQtd('');
      setCompraCusto('');
      setActiveComposer(null);
      showToast('Pedido de compra registrado.', 'success');
      await loadData();
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Erro ao criar pedido de compra.', 'error');
    }
  };

  const openRecebimento = (pc: B8PedidoCompra) => {
    setActiveComposer(null);
    setRecebimentoTarget(pc);
    const map: Record<number, string> = {};
    for (const item of pc.itens) {
      const restante = Math.max(0, item.quantidade_pedida - item.quantidade_recebida);
      map[item.id] = restante > 0 ? String(restante) : '0';
    }
    setRecebimentoQtds(map);
    setRecebimentoVenc(todayIso());
  };

  const handleConfirmRecebimento = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recebimentoTarget) return;
    const recebimentos = recebimentoTarget.itens
      .map((item) => ({
        item_id: item.id,
        quantidade_recebida: Number(recebimentoQtds[item.id] || 0),
        preco_unitario_recebido: item.preco_unitario_previsto,
      }))
      .filter((r) => r.quantidade_recebida > 0);
    if (recebimentos.length === 0) {
      showToast('Informe ao menos uma quantidade positiva recebida.', 'warning');
      return;
    }
    const res = await fetch(`${apiBaseUrl}/b8/supply/pedidos-compra/${recebimentoTarget.id}/receber`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        recebimentos,
        gerar_conta_pagar: gerarCpRecebimento,
        data_vencimento_financeiro: gerarCpRecebimento ? recebimentoVenc : null,
      }),
    });
    if (res.ok) {
      setRecebimentoTarget(null);
      showToast('Recebimento registrado com entrada de lotes FEFO.', 'success');
      await loadData();
      onChanged();
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Erro ao receber pedido de compra.', 'error');
    }
  };

  const handleXmlFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    const form = new FormData();
    form.append('file', file);
    const res = await fetch(`${apiBaseUrl}/b8/supply/xml/preview`, {
      method: 'POST',
      headers: authHeaders,
      body: form,
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Falha ao ler XML NF-e.', 'error');
      return;
    }
    const preview: B8XmlPreviewResponse = await res.json();
    setActiveComposer(null);
    setXmlPreview(preview);
    setXmlMappings(
      preview.itens.map((it) => ({
        insumo_id: it.insumo_id || insumos[0]?.id || '',
        fator_conversao: String(it.fator_conversao || 1),
        data_validade: '',
      })),
    );
  };

  const handleConfirmXml = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!xmlPreview) return;
    if (xmlPreview.duplicada) {
      showToast('Esta NF-e já foi importada anteriormente.', 'error');
      return;
    }
    const res = await fetch(`${apiBaseUrl}/b8/supply/xml/confirmar`, {
      method: 'POST',
      headers: { ...authHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        chave_acesso: xmlPreview.chave_acesso,
        numero_nota: xmlPreview.numero_nota,
        fornecedor_nome: xmlPreview.fornecedor_nome,
        fornecedor_cnpj: xmlPreview.fornecedor_cnpj,
        data_emissao: xmlPreview.data_emissao,
        gerar_conta_pagar: xmlGerarCp,
        data_vencimento_financeiro: xmlGerarCp ? xmlVencCp : null,
        itens: xmlPreview.itens.map((it, idx) => ({
          codigo_fornecedor: it.codigo_fornecedor,
          descricao_fornecedor: it.descricao_fornecedor,
          unidade_compra: it.unidade_compra,
          insumo_id: xmlMappings[idx]?.insumo_id || '',
          quantidade_compra: it.quantidade_compra,
          fator_conversao: Number(xmlMappings[idx]?.fator_conversao || 1),
          valor_unitario_compra: it.valor_unitario_compra,
          data_validade: xmlMappings[idx]?.data_validade || null,
        })),
      }),
    });
    if (res.ok) {
      setXmlPreview(null);
      showToast('XML NF-e confirmado com de-para e lotes FEFO.', 'success');
      await loadData();
      onChanged();
    } else {
      const err = await res.json().catch(() => ({}));
      showToast(err.detail || 'Erro ao confirmar XML NF-e.', 'error');
    }
  };

  const showCompras = viewFilter === 'todos' || viewFilter === 'compras';
  const showLotes = viewFilter === 'todos' || viewFilter === 'lotes';
  const showPerdas = viewFilter === 'todos' || viewFilter === 'perdas';

  return (
    <div className="space-y-4 text-left animate-fade-in">
      {/* Cabeçalho com 1 ação primária forte e secundárias organizadas */}
      <section className="rounded-2xl border border-koma-border bg-koma-panel p-4 space-y-3">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="min-w-0">
            <h3 className="text-sm font-bold text-koma-foreground">Compras, XML De-Para, Lotes FEFO e Perdas</h3>
            <p className="mt-0.5 text-xs text-koma-muted">
              Consumo por menor validade (FEFO), recebimento parcial/total e rastreio de perdas.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              ref={xmlInputRef}
              type="file"
              accept=".xml,text/xml,application/xml"
              onChange={(e) => void handleXmlFileChange(e)}
              className="hidden"
            />
            <button
              type="button"
              onClick={() => setActiveComposer((cur) => (cur === 'compra' ? null : 'compra'))}
              className="koma-btn-success inline-flex min-h-11 items-center justify-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
            >
              <Plus size={15} aria-hidden="true" />
              <span>Novo pedido de compra</span>
            </button>
            <button
              type="button"
              onClick={() => xmlInputRef.current?.click()}
              className="koma-btn-secondary inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
            >
              <FileUp size={14} aria-hidden="true" />
              <span>Conferir XML NF-e</span>
            </button>
            <button
              type="button"
              onClick={() => setActiveComposer((cur) => (cur === 'perda' ? null : 'perda'))}
              className="koma-btn-secondary inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-3 py-2 text-xs font-semibold"
            >
              <Trash2 size={14} aria-hidden="true" />
              <span>Registrar perda</span>
            </button>
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              aria-label="Atualizar compras, lotes e perdas"
              className="koma-btn-secondary inline-flex min-h-10 min-w-10 items-center justify-center rounded-xl px-2.5 py-2 text-xs font-semibold"
            >
              <RefreshCw size={14} className={loading ? 'animate-spin' : ''} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* Resumo enxuto de 3 indicadores */}
        <div className="grid grid-cols-3 gap-2 border-t border-koma-border pt-3 text-xs">
          <div className="rounded-xl bg-koma-raised/50 px-3 py-2">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-koma-muted">Pedidos em aberto</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums text-koma-foreground">{openPurchasesCount}</strong>
          </div>
          <div className="rounded-xl bg-koma-raised/50 px-3 py-2">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-koma-muted">Lotes FEFO ativos</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums text-koma-foreground">
              {lotes.length}
              {expiredLotsCount > 0 && (
                <span className="ml-1.5 text-[11px] font-sans font-bold text-rose-700 dark:text-rose-300">
                  ({expiredLotsCount} vencido{expiredLotsCount > 1 ? 's' : ''})
                </span>
              )}
            </strong>
          </div>
          <div className="rounded-xl bg-koma-raised/50 px-3 py-2">
            <span className="block text-[10px] font-bold uppercase tracking-wide text-koma-muted">Perdas registradas</span>
            <strong className="mt-0.5 block font-mono text-sm tabular-nums text-koma-foreground">
              {perdas.length}
              {totalLossesValue > 0 && (
                <span className="ml-1.5 text-[11px] font-normal text-koma-muted">
                  ({currency.format(totalLossesValue)})
                </span>
              )}
            </strong>
          </div>
        </div>
      </section>

      {/* Painel único sob demanda: Pedido de Compra OU Perda (nunca os dois competindo) */}
      {activeComposer === 'compra' && (
        <form onSubmit={handleCriarCompra} className="space-y-3 rounded-2xl border border-emerald-500/35 bg-koma-panel p-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-koma-foreground">
              <ShoppingBag size={14} className="text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
              Novo pedido de compra
            </h4>
            <button
              type="button"
              onClick={() => setActiveComposer(null)}
              aria-label="Fechar formulário de compra"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
            >
              <X size={15} />
            </button>
          </div>
          {distribuidores.length === 0 ? (
            <p className="text-xs text-koma-muted">
              Cadastre um fornecedor na aba Fornecedores para emitir pedidos de compra.
            </p>
          ) : (
            <>
              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                <label className="space-y-1 text-xs">
                  <span className="block text-[10px] font-bold uppercase text-koma-muted">Fornecedor</span>
                  <select
                    value={compraDistribuidorId}
                    onChange={(e) => setCompraDistribuidorId(e.target.value)}
                    className="koma-toolbar__select w-full max-w-none"
                  >
                    {distribuidores.map((d) => <option key={d.id} value={d.id}>{d.nome_fantasia}</option>)}
                  </select>
                </label>
                <label className="space-y-1 text-xs">
                  <span className="block text-[10px] font-bold uppercase text-koma-muted">Ingrediente</span>
                  <select
                    value={compraInsumoId}
                    onChange={(e) => setCompraInsumoId(e.target.value)}
                    className="koma-toolbar__select w-full max-w-none"
                  >
                    {insumos.map((i) => <option key={i.id} value={i.id}>{i.nome} ({i.unidade_medida})</option>)}
                  </select>
                </label>
                <div className="grid grid-cols-2 gap-2">
                  <label className="space-y-1 text-xs">
                    <span className="block text-[10px] font-bold uppercase text-koma-muted">Quantidade</span>
                    <input
                      type="number"
                      step="0.001"
                      min="0.001"
                      placeholder="Qtd"
                      value={compraQtd}
                      onChange={(e) => setCompraQtd(e.target.value)}
                      className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground"
                    />
                  </label>
                  <label className="space-y-1 text-xs">
                    <span className="block text-[10px] font-bold uppercase text-koma-muted">Fator conv.</span>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      placeholder="Fator"
                      value={compraFator}
                      onChange={(e) => setCompraFator(e.target.value)}
                      className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-2.5 font-mono text-xs text-koma-foreground"
                    />
                  </label>
                </div>
                <label className="space-y-1 text-xs">
                  <span className="block text-[10px] font-bold uppercase text-koma-muted">Preço unitário (R$)</span>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    placeholder="0,00"
                    value={compraCusto}
                    onChange={(e) => setCompraCusto(e.target.value)}
                    className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground"
                  />
                </label>
              </div>
              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setActiveComposer(null)}
                  className="koma-btn-secondary inline-flex min-h-10 items-center justify-center rounded-xl px-3.5 text-xs font-semibold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  className="koma-btn-success inline-flex min-h-10 items-center justify-center gap-1.5 rounded-xl px-4 text-xs font-bold"
                >
                  <Plus size={14} aria-hidden="true" /> Criar pedido
                </button>
              </div>
            </>
          )}
        </form>
      )}

      {activeComposer === 'perda' && (
        <form onSubmit={handleRegistrarPerda} className="space-y-3 rounded-2xl border border-rose-500/35 bg-koma-panel p-4">
          <div className="flex items-center justify-between gap-2">
            <h4 className="flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-koma-foreground">
              <Trash2 size={14} className="text-rose-700 dark:text-rose-300" aria-hidden="true" />
              Registrar perda detalhada
            </h4>
            <button
              type="button"
              onClick={() => setActiveComposer(null)}
              aria-label="Fechar formulário de perda"
              className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
            >
              <X size={15} />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Ingrediente</span>
              <select
                value={perdaInsumoId}
                onChange={(e) => setPerdaInsumoId(e.target.value)}
                className="koma-toolbar__select w-full max-w-none"
              >
                {insumos.map((i) => <option key={i.id} value={i.id}>{i.nome} ({i.unidade_medida})</option>)}
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Quantidade</span>
              <input
                type="number"
                step="0.001"
                min="0.001"
                placeholder="Quantidade"
                value={perdaQtd}
                onChange={(e) => setPerdaQtd(e.target.value)}
                className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 font-mono text-xs text-koma-foreground"
              />
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Motivo</span>
              <select
                value={perdaCategoria}
                onChange={(e) => setPerdaCategoria(e.target.value)}
                className="koma-toolbar__select w-full max-w-none"
              >
                <option value="vencimento">Vencimento</option>
                <option value="avaria">Avaria / Queda</option>
                <option value="erro_preparo">Erro de preparo</option>
                <option value="sobra_buffet">Sobra descartada</option>
                <option value="outro">Outro</option>
              </select>
            </label>
            <label className="space-y-1 text-xs">
              <span className="block text-[10px] font-bold uppercase text-koma-muted">Observação</span>
              <input
                placeholder="Observação"
                value={perdaObs}
                onChange={(e) => setPerdaObs(e.target.value)}
                className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-input px-3 text-xs text-koma-foreground"
              />
            </label>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveComposer(null)}
              className="koma-btn-secondary inline-flex min-h-10 items-center justify-center rounded-xl px-3.5 text-xs font-semibold"
            >
              Cancelar
            </button>
            <button
              type="submit"
              className="koma-btn-success inline-flex min-h-10 items-center justify-center rounded-xl px-4 text-xs font-bold"
            >
              Confirmar perda
            </button>
          </div>
        </form>
      )}

      {xmlPreview && (
        <form onSubmit={handleConfirmXml} className="space-y-3 rounded-2xl border border-emerald-500/40 bg-koma-panel p-4 text-xs">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <strong className="text-koma-foreground">NF-e {xmlPreview.numero_nota} · {xmlPreview.fornecedor_nome}</strong>
              <span className="ml-2 font-mono tabular-nums text-koma-muted">Total {currency.format(xmlPreview.valor_total)}</span>
              {xmlPreview.duplicada && (
                <span className="ml-2 font-bold text-rose-700 dark:text-rose-300">(XML duplicado — bloqueado)</span>
              )}
            </div>
            <button type="button" onClick={() => setXmlPreview(null)} className="min-h-9 px-2 text-koma-muted hover:text-koma-foreground">
              Fechar
            </button>
          </div>
          <div className="space-y-2">
            {xmlPreview.itens.map((it, idx) => (
              <div key={`${it.codigo_fornecedor}-${idx}`} className="grid gap-2 rounded-xl border border-koma-border bg-koma-raised/30 p-2.5 sm:grid-cols-4 sm:items-center">
                <div>
                  <strong className="block text-koma-foreground">{it.descricao_fornecedor}</strong>
                  <span className="text-[11px] text-koma-muted">{it.quantidade_compra} {it.unidade_compra} · {currency.format(it.valor_unitario_compra)}</span>
                </div>
                <select
                  value={xmlMappings[idx]?.insumo_id || ''}
                  onChange={(e) => setXmlMappings((cur) => cur.map((m, i) => i === idx ? { ...m, insumo_id: e.target.value } : m))}
                  className="koma-toolbar__select w-full max-w-none"
                >
                  <option value="">Selecione o insumo…</option>
                  {insumos.map((ins) => <option key={ins.id} value={ins.id}>{ins.nome} ({ins.unidade_medida})</option>)}
                </select>
                <label className="flex items-center gap-1.5">
                  <span className="text-[11px] text-koma-muted">Fator:</span>
                  <input
                    type="number"
                    step="0.0001"
                    min="0.0001"
                    value={xmlMappings[idx]?.fator_conversao || '1'}
                    onChange={(e) => setXmlMappings((cur) => cur.map((m, i) => i === idx ? { ...m, fator_conversao: e.target.value } : m))}
                    className="min-h-9 w-24 rounded-lg border border-koma-border bg-koma-input px-2 font-mono text-xs text-koma-foreground"
                  />
                </label>
                <input
                  type="date"
                  value={xmlMappings[idx]?.data_validade || ''}
                  onChange={(e) => setXmlMappings((cur) => cur.map((m, i) => i === idx ? { ...m, data_validade: e.target.value } : m))}
                  aria-label="Validade do lote"
                  className="min-h-9 rounded-lg border border-koma-border bg-koma-input px-2 text-xs text-koma-foreground"
                />
              </div>
            ))}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-koma-foreground">
              <input type="checkbox" checked={xmlGerarCp} onChange={(e) => setXmlGerarCp(e.target.checked)} />
              Gerar Conta a Pagar
              {xmlGerarCp && <input type="date" value={xmlVencCp} onChange={(e) => setXmlVencCp(e.target.value)} className="min-h-9 rounded-lg border border-koma-border bg-koma-input px-2 text-xs text-koma-foreground" />}
            </label>
            <button type="submit" disabled={xmlPreview.duplicada} className="koma-btn-success inline-flex min-h-10 items-center rounded-xl px-4 text-xs font-bold">
              Confirmar entrada XML
            </button>
          </div>
        </form>
      )}

      {recebimentoTarget && (
        <form onSubmit={handleConfirmRecebimento} className="space-y-3 rounded-2xl border border-emerald-500/40 bg-koma-panel p-4 text-xs">
          <div className="flex items-center justify-between">
            <strong className="text-koma-foreground">
              Receber Pedido #{recebimentoTarget.numero_pedido || recebimentoTarget.id.slice(-6)} · {recebimentoTarget.fornecedor_nome}
            </strong>
            <button type="button" onClick={() => setRecebimentoTarget(null)} className="min-h-9 px-2 text-koma-muted hover:text-koma-foreground">
              Fechar
            </button>
          </div>
          <div className="space-y-2">
            {recebimentoTarget.itens.map((item) => {
              const ins = insumoById.get(item.insumo_id);
              return (
                <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-koma-border bg-koma-raised/30 px-3 py-2">
                  <span>{ins?.nome || item.insumo_id} · Pedido {item.quantidade_pedida} · Já recebido {item.quantidade_recebida}</span>
                  <input
                    type="number"
                    step="0.001"
                    min="0"
                    value={recebimentoQtds[item.id] || '0'}
                    onChange={(e) => setRecebimentoQtds((cur) => ({ ...cur, [item.id]: e.target.value }))}
                    className="min-h-9 w-28 rounded-lg border border-koma-border bg-koma-input px-2 font-mono text-xs text-koma-foreground"
                  />
                </div>
              );
            })}
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label className="flex items-center gap-2 text-koma-foreground">
              <input type="checkbox" checked={gerarCpRecebimento} onChange={(e) => setGerarCpRecebimento(e.target.checked)} />
              Gerar Conta a Pagar
              {gerarCpRecebimento && <input type="date" value={recebimentoVenc} onChange={(e) => setRecebimentoVenc(e.target.value)} className="min-h-9 rounded-lg border border-koma-border bg-koma-input px-2 text-xs text-koma-foreground" />}
            </label>
            <button type="submit" className="koma-btn-success inline-flex min-h-10 items-center rounded-xl px-4 text-xs font-bold">
              Confirmar recebimento
            </button>
          </div>
        </form>
      )}

      {/* Filtro segmentado enxuto */}
      <div className="flex flex-nowrap gap-1.5 overflow-x-auto pb-1 sm:flex-wrap" role="group" aria-label="Filtrar visão de lotes e compras">
        {([
          ['todos', 'Visão completa'],
          ['compras', `Compras (${compras.length})`],
          ['lotes', `Lotes FEFO (${lotes.length})`],
          ['perdas', `Perdas (${perdas.length})`],
        ] as const).map(([key, label]) => (
          <button
            key={key}
            type="button"
            aria-pressed={viewFilter === key}
            onClick={() => setViewFilter(key)}
            className={`min-h-10 shrink-0 rounded-xl border px-3 text-xs font-bold transition-colors ${
              viewFilter === key
                ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                : 'border-koma-border bg-koma-panel text-koma-muted hover:text-koma-foreground'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      {showCompras && (
        <section className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel">
          <header className="flex items-center justify-between border-b border-koma-border bg-koma-raised/40 px-4 py-2.5 text-xs font-bold uppercase text-koma-foreground">
            <span>Pedidos de Compra</span>
            <span className="font-mono text-[11px] font-semibold text-koma-muted">{compras.length}</span>
          </header>
          {compras.length === 0 ? (
            <p className="p-6 text-center text-xs text-koma-muted">Nenhum pedido de compra registrado.</p>
          ) : (
            <div className="divide-y divide-koma-border text-xs">
              {compras.map((c) => {
                const badge = purchaseStatusBadge(c.status);
                return (
                  <article key={c.id} className="space-y-2 px-4 py-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <strong className="text-koma-foreground">{c.fornecedor_nome || 'Fornecedor'}</strong>
                          <span className={`koma-status-badge ${badge.className}`}>{badge.label}</span>
                        </div>
                        <p className="mt-0.5 text-[11px] text-koma-muted">
                          {c.numero_pedido ? `Pedido ${c.numero_pedido} · ` : ''}Emissão {c.data_emissao} · {c.itens.length} {c.itens.length === 1 ? 'item' : 'itens'}
                        </p>
                      </div>
                      <div className="flex items-center gap-2.5">
                        <span className="font-mono font-bold tabular-nums text-koma-foreground">
                          {currency.format(c.valor_total_previsto)}
                        </span>
                        {c.status !== 'recebido' && c.status !== 'cancelado' && (
                          <button
                            type="button"
                            onClick={() => openRecebimento(c)}
                            className="koma-btn-success inline-flex min-h-9 items-center gap-1 rounded-xl px-3 py-1.5 text-xs font-bold"
                          >
                            <PackageCheck size={13} aria-hidden="true" /> Receber
                          </button>
                        )}
                      </div>
                    </div>
                    {c.itens.length > 0 && (
                      <details className="text-[11px] text-koma-muted">
                        <summary className="inline-flex min-h-8 cursor-pointer items-center gap-1 font-semibold text-koma-secondary hover:text-koma-foreground">
                          <ChevronDown size={13} aria-hidden="true" /> Detalhes dos itens
                        </summary>
                        <ul className="mt-1.5 space-y-1 rounded-xl border border-koma-border bg-koma-raised/30 p-2.5">
                          {c.itens.map((item) => {
                            const ins = insumoById.get(item.insumo_id);
                            return (
                              <li key={item.id} className="flex flex-wrap justify-between gap-2">
                                <span className="text-koma-foreground">{ins?.nome || item.insumo_id}</span>
                                <span className="font-mono tabular-nums">
                                  Pedido: {item.quantidade_pedida} · Recebido: {item.quantidade_recebida} · {currency.format(item.preco_unitario_previsto)}/un
                                </span>
                              </li>
                            );
                          })}
                        </ul>
                      </details>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </section>
      )}

      {showLotes && (
        <section className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel">
          <header className="flex items-center justify-between border-b border-koma-border bg-koma-raised/40 px-4 py-2.5 text-xs font-bold uppercase text-koma-foreground">
            <span>Lotes ativos em estoque (ordem FEFO)</span>
            <span className="font-mono text-[11px] font-semibold text-koma-muted">{lotes.length}</span>
          </header>
          {lotes.length === 0 ? (
            <p className="p-6 text-center text-xs text-koma-muted">Nenhum lote ativo com saldo positivo.</p>
          ) : (
            <div className="divide-y divide-koma-border text-xs">
              {lotes.map((lote) => {
                const vencido = Boolean(lote.data_validade && lote.data_validade < today);
                const ins = insumoById.get(lote.insumo_id);
                const unit = ins?.unidade_medida || 'un';
                return (
                  <div key={lote.id} className="flex flex-wrap items-center justify-between gap-3 px-4 py-3">
                    <div className="min-w-0">
                      <strong className="text-koma-foreground">{lote.insumo_nome || ins?.nome || lote.insumo_id}</strong>
                      <span className="ml-2 text-[11px] text-koma-muted">
                        Lote {lote.codigo_lote || lote.id.slice(-6)} · {lote.origem_tipo}
                      </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2.5">
                      {lote.data_validade && (
                        <span
                          className={`koma-status-badge ${vencido ? 'koma-badge-danger' : 'koma-badge-neutral'}`}
                        >
                          {vencido ? <AlertCircle size={11} aria-hidden="true" /> : <CalendarClock size={11} aria-hidden="true" />}
                          {vencido ? `Vencido ${lote.data_validade}` : `Val. ${lote.data_validade}`}
                        </span>
                      )}
                      <span className="font-mono font-semibold tabular-nums text-koma-foreground">
                        {lote.quantidade_disponivel} {unit} · {currency.format(lote.custo_unitario)}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}

      {showPerdas && (
        <section className="overflow-hidden rounded-2xl border border-koma-border bg-koma-panel">
          <header className="flex items-center justify-between border-b border-koma-border bg-koma-raised/40 px-4 py-2.5 text-xs font-bold uppercase text-koma-foreground">
            <span>Histórico de Perdas</span>
            <span className="font-mono text-[11px] font-semibold text-koma-muted">{perdas.length}</span>
          </header>
          {perdas.length === 0 ? (
            <p className="p-6 text-center text-xs text-koma-muted">Nenhuma perda registrada.</p>
          ) : (
            <div className="divide-y divide-koma-border text-xs">
              {perdas.map((p) => {
                const ins = insumoById.get(p.insumo_id);
                const unit = ins?.unidade_medida || 'un';
                return (
                  <div key={p.id} className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                    <div>
                      <strong className="text-koma-foreground">{p.insumo_nome || ins?.nome || p.insumo_id}</strong>
                      <span className="ml-2 koma-status-badge koma-badge-warning">{lossCategoryLabel(p.categoria_perda)}</span>
                      {p.observacao && <span className="ml-2 text-koma-muted">{p.observacao}</span>}
                    </div>
                    <span className="font-mono tabular-nums text-koma-foreground">
                      {p.quantidade} {unit} {p.custo_estimado !== null ? `(${currency.format(p.custo_estimado)})` : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          )}
        </section>
      )}
    </div>
  );
}
