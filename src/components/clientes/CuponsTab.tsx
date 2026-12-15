import { useActionDialog } from '../shared/useActionDialog';
import React, { useState, useEffect, useMemo } from 'react';
import {
  Ticket, Plus, Edit3, XCircle,
  Search, X, RotateCcw,
} from 'lucide-react';
import clsx from 'clsx';
import GrowthEconomicsCalculator, { GrowthEconomicsOption } from './GrowthEconomicsCalculator';

export interface CupomData {
  id: string;
  codigo: string;
  tipo_desconto: 'porcentagem' | 'fixo';
  valor_desconto: number;
  valor_minimo_pedido: number;
  limite_usos?: number | null;
  usos_atuais: number;
  valido_ate?: string | null;
  apenas_primeira_compra: boolean;
  ativo: boolean;
  cliente_id?: string | null;
  criado_em: string;
}

interface CuponsTabProps {
  apiBaseUrl: string;
  authHeaders: Record<string, string>;
  onShowNotification?: (msg: string, type?: 'success' | 'error') => void;
  onUseCupomInCampaign?: (cupom: CupomData) => void;
}

type CouponStatusFilter = 'todos' | 'ativos' | 'pausados';

const currency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });

export default function CuponsTab({ apiBaseUrl, authHeaders, onShowNotification, onUseCupomInCampaign }: CuponsTabProps) {
  const actionDialog = useActionDialog(authHeaders.Authorization);
  const [cupons, setCupons] = useState<CupomData[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<CouponStatusFilter>('todos');
  const [isModalOpen, setIsModalOpen] = useState(false);
  const [editingCupom, setEditingCupom] = useState<CupomData | null>(null);

  // Form states
  const [codigo, setCodigo] = useState('');
  const [tipoDesconto, setTipoDesconto] = useState<'porcentagem' | 'fixo'>('porcentagem');
  const [valorDesconto, setValorDesconto] = useState('');
  const [valorMinimo, setValorMinimo] = useState('');
  const [limiteUsos, setLimiteUsos] = useState('');
  const [validoAte, setValidoAte] = useState('');
  const [apenasPrimeiraCompra, setApenasPrimeiraCompra] = useState(false);
  const [ativo, setAtivo] = useState(true);
  const [saving, setSaving] = useState(false);

  const fetchCupons = async () => {
    try {
      setLoading(true);
      const res = await fetch(`${apiBaseUrl}/caixa/cupons`, {
        headers: authHeaders,
      });
      if (res.ok) {
        const data = await res.json();
        setCupons(Array.isArray(data) ? data : []);
      }
    } catch (err) {
      console.error('Erro ao carregar cupons:', err);
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    fetchCupons();
  }, [apiBaseUrl]);

  const handleOpenModal = (cupom?: CupomData) => {
    if (cupom) {
      setEditingCupom(cupom);
      setCodigo(cupom.codigo);
      setTipoDesconto(cupom.tipo_desconto);
      setValorDesconto(String(cupom.valor_desconto));
      setValorMinimo(String(cupom.valor_minimo_pedido || ''));
      setLimiteUsos(cupom.limite_usos ? String(cupom.limite_usos) : '');
      setValidoAte(cupom.valido_ate ? cupom.valido_ate.slice(0, 10) : '');
      setApenasPrimeiraCompra(cupom.apenas_primeira_compra);
      setAtivo(cupom.ativo);
    } else {
      setEditingCupom(null);
      setCodigo('');
      setTipoDesconto('porcentagem');
      setValorDesconto('');
      setValorMinimo('');
      setLimiteUsos('');
      setValidoAte('');
      setApenasPrimeiraCompra(false);
      setAtivo(true);
    }
    setIsModalOpen(true);
  };

  const handleApplyGrowthOption = (option: GrowthEconomicsOption) => {
    if (tipoDesconto === 'porcentagem') {
      setValorDesconto(String(option.coupon.percentage_discount));
    } else {
      setValorDesconto(String(option.coupon.fixed_discount_on_average_ticket));
      setValorMinimo(String(option.coupon.suggested_minimum_order_for_fixed_discount));
    }
    onShowNotification?.(
      'Sugestão aplicada ao formulário. Revise e edite se quiser antes de salvar.',
      'success'
    );
  };

  const handleSaveCupom = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!codigo.trim() || !valorDesconto) {
      onShowNotification?.('Preencha o código e o valor do desconto.', 'error');
      return;
    }

    try {
      setSaving(true);
      const payload = {
        codigo: codigo.trim().toUpperCase(),
        tipo_desconto: tipoDesconto,
        valor_desconto: parseFloat(valorDesconto),
        valor_minimo_pedido: valorMinimo ? parseFloat(valorMinimo) : 0,
        limite_usos: limiteUsos ? parseInt(limiteUsos, 10) : null,
        valido_ate: validoAte ? `${validoAte}T23:59:59Z` : null,
        apenas_primeira_compra: apenasPrimeiraCompra,
        ativo,
      };

      const url = editingCupom
        ? `${apiBaseUrl}/caixa/cupons/${editingCupom.id}`
        : `${apiBaseUrl}/caixa/cupons`;

      const method = editingCupom ? 'PUT' : 'POST';

      const res = await fetch(url, {
        method,
        headers: {
          ...authHeaders,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(payload),
      });

      if (!res.ok) {
        const errorData = await res.json().catch(() => ({}));
        throw new Error(errorData.detail || 'Erro ao salvar cupom');
      }

      onShowNotification?.(
        editingCupom ? 'Cupom atualizado com sucesso!' : 'Cupom criado com sucesso!',
        'success'
      );
      setIsModalOpen(false);
      fetchCupons();
    } catch (err: any) {
      onShowNotification?.(err.message || 'Falha ao salvar cupom', 'error');
    } finally {
      setSaving(false);
    }
  };

  const handleDeactivateCupom = async (id: string) => {
    if (!await actionDialog.ask('Desativar este cupom? O histórico e os usos serão preservados e ele poderá ser reativado pela edição.')) return;
    try {
      const res = await fetch(`${apiBaseUrl}/caixa/cupons/${id}`, {
        method: 'DELETE',
        headers: authHeaders,
      });
      if (res.ok) {
        onShowNotification?.('Cupom desativado. Histórico preservado.', 'success');
        setCupons(prev => prev.map(c => c.id === id ? { ...c, ativo: false } : c));
      } else {
        onShowNotification?.('Não foi possível desativar o cupom.', 'error');
      }
    } catch (err) {
      onShowNotification?.('Erro ao desativar cupom.', 'error');
    }
  };

  const activeCount = useMemo(() => cupons.filter((c) => c.ativo).length, [cupons]);
  const pausedCount = useMemo(() => cupons.filter((c) => !c.ativo).length, [cupons]);

  const filteredCupons = useMemo(() => {
    return cupons.filter(c => {
      if (statusFilter === 'ativos' && !c.ativo) return false;
      if (statusFilter === 'pausados' && c.ativo) return false;
      return c.codigo.toLowerCase().includes(search.toLowerCase());
    });
  }, [cupons, search, statusFilter]);

  const now = new Date();

  return (
    <div className="space-y-4">
      {actionDialog.dialog}
      {/* Header com resumo de estados, busca e 1 ação primária forte */}
      <div className="rounded-2xl border border-koma-border bg-koma-panel p-4 sm:p-5 space-y-3">
        <div className="flex flex-col justify-between gap-3 sm:flex-row sm:items-center">
          <div>
            <div className="flex items-center gap-2 text-sm font-bold text-emerald-700 dark:text-emerald-300">
              <Ticket className="h-5 w-5" aria-hidden="true" />
              <span>Cupons promocionais</span>
            </div>
            <p className="mt-1 text-xs text-koma-muted">
              Válidos no cardápio digital e no balcão · <strong className="font-mono tabular-nums text-koma-foreground">{activeCount}</strong> ativo{activeCount === 1 ? '' : 's'} · <strong className="font-mono tabular-nums text-koma-foreground">{pausedCount}</strong> pausado{pausedCount === 1 ? '' : 's'}.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative flex-1 sm:flex-initial">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-koma-muted" aria-hidden="true" />
              <input
                type="text"
                placeholder="Buscar cupom..."
                aria-label="Buscar cupom"
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="min-h-11 w-full rounded-xl border border-koma-border bg-koma-input pl-9 pr-3 text-xs text-koma-foreground focus:border-emerald-500 focus:outline-none sm:w-56"
              />
            </div>
            <button
              type="button"
              onClick={() => handleOpenModal()}
              className="koma-btn-success inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Novo Cupom</span>
            </button>
          </div>
        </div>

        <div className="flex flex-wrap gap-1.5 border-t border-koma-border pt-3" role="group" aria-label="Filtrar cupons por estado">
          {([
            ['todos', `Todos (${cupons.length})`],
            ['ativos', `Ativos (${activeCount})`],
            ['pausados', `Pausados (${pausedCount})`],
          ] as const).map(([key, label]) => (
            <button
              key={key}
              type="button"
              aria-pressed={statusFilter === key}
              onClick={() => setStatusFilter(key)}
              className={`min-h-10 rounded-xl border px-3 text-xs font-bold transition-colors ${
                statusFilter === key
                  ? 'border-emerald-600 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300'
                  : 'border-koma-border bg-koma-card text-koma-muted hover:text-koma-foreground'
              }`}
            >
              {label}
            </button>
          ))}
        </div>
      </div>

      {/* Grid de Cupons */}
      {loading ? (
        <div className="py-12 text-center text-xs text-koma-muted">Carregando cupons...</div>
      ) : filteredCupons.length === 0 ? (
        <div className="rounded-2xl border border-koma-border bg-koma-panel py-12 text-center">
          <Ticket className="mx-auto mb-3 h-10 w-10 text-koma-muted opacity-40" aria-hidden="true" />
          <h3 className="text-sm font-bold text-koma-foreground">
            {cupons.length === 0 ? 'Nenhum cupom cadastrado' : 'Nenhum cupom encontrado'}
          </h3>
          <p className="mx-auto mt-1 max-w-sm text-xs text-koma-muted">
            {cupons.length === 0
              ? 'Ofereça um desconto controlado na próxima compra.'
              : 'Ajuste a busca ou o filtro de estado.'}
          </p>
          {cupons.length === 0 && (
            <button
              type="button"
              onClick={() => handleOpenModal()}
              className="koma-btn-success mt-4 inline-flex min-h-11 items-center gap-1.5 rounded-xl px-4 py-2 text-xs font-bold"
            >
              <Plus className="h-4 w-4" aria-hidden="true" />
              <span>Criar primeiro cupom</span>
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:grid-cols-3">
          {filteredCupons.map(cupom => {
            const isExpired = Boolean(cupom.valido_ate && new Date(cupom.valido_ate) < now);
            const isExhausted = cupom.limite_usos != null && cupom.usos_atuais >= cupom.limite_usos;
            const statusBadge = !cupom.ativo
              ? { label: 'Pausado', className: 'koma-badge-neutral' }
              : isExpired
              ? { label: 'Expirado', className: 'koma-badge-warning' }
              : isExhausted
              ? { label: 'Limite atingido', className: 'koma-badge-warning' }
              : { label: 'Ativo', className: 'koma-badge-success' };

            return (
              <div
                key={cupom.id}
                className={clsx(
                  'relative flex flex-col justify-between overflow-hidden rounded-2xl border bg-koma-card p-4 transition',
                  cupom.ativo ? 'border-koma-border' : 'border-koma-border/70 bg-koma-panel/80'
                )}
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="inline-flex items-center gap-1 rounded-lg border border-emerald-500/25 bg-emerald-500/10 px-2.5 py-1 font-mono text-xs font-black tracking-wider text-emerald-700 dark:text-emerald-300">
                        <Ticket className="h-3.5 w-3.5" aria-hidden="true" />
                        {cupom.codigo}
                      </span>
                      <span className={`koma-status-badge ${statusBadge.className}`}>{statusBadge.label}</span>
                    </div>
                    <div className="mt-2 font-mono text-lg font-black tabular-nums text-koma-foreground">
                      {cupom.tipo_desconto === 'porcentagem'
                        ? `${cupom.valor_desconto}% OFF`
                        : `${currency.format(cupom.valor_desconto)} OFF`}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <button
                      type="button"
                      onClick={() => handleOpenModal(cupom)}
                      className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
                      title="Editar"
                      aria-label={`Editar cupom ${cupom.codigo}`}
                    >
                      <Edit3 className="h-4 w-4" />
                    </button>
                    {cupom.ativo && (
                      <button
                        type="button"
                        onClick={() => handleDeactivateCupom(cupom.id)}
                        className="inline-flex min-h-11 min-w-11 items-center justify-center rounded-xl text-koma-muted hover:bg-rose-500/10 hover:text-rose-700 dark:hover:text-rose-300"
                        title="Desativar"
                        aria-label={`Desativar cupom ${cupom.codigo}`}
                      >
                        <XCircle className="h-4 w-4" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="mt-4 space-y-1.5 border-t border-koma-border/60 pt-3 text-[11px] text-koma-muted">
                  <div className="flex justify-between gap-2">
                    <span>Pedido mínimo:</span>
                    <span className="font-mono font-semibold tabular-nums text-koma-foreground">
                      {cupom.valor_minimo_pedido > 0 ? currency.format(cupom.valor_minimo_pedido) : 'Sem mínimo'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Canais suportados:</span>
                    <span className="font-semibold text-koma-foreground">Cardápio Digital e Balcão</span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Público elegível:</span>
                    <span className="font-semibold text-koma-foreground">
                      {cupom.apenas_primeira_compra
                        ? 'Apenas 1ª compra'
                        : cupom.cliente_id
                        ? 'Cliente específico'
                        : 'Todos os clientes'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2">
                    <span>Utilizações:</span>
                    <span className="font-mono font-semibold tabular-nums text-koma-foreground">
                      {cupom.usos_atuais} {cupom.limite_usos ? `/ ${cupom.limite_usos}` : 'usos (sem limite)'}
                    </span>
                  </div>
                  <div className="flex justify-between gap-2 text-[11px]">
                    <span>Validade:</span>
                    <span className="font-mono font-medium tabular-nums text-koma-foreground">
                      {cupom.valido_ate
                        ? new Date(cupom.valido_ate).toLocaleDateString('pt-BR')
                        : 'Sem data limite'}
                    </span>
                  </div>
                  <div className="flex flex-wrap gap-1.5 pt-1">
                    {!cupom.ativo && (
                      <span className="koma-status-badge koma-badge-neutral">
                        Desativado — histórico preservado
                      </span>
                    )}
                    {cupom.apenas_primeira_compra && (
                      <span className="koma-status-badge koma-badge-warning">
                        Apenas 1ª compra
                      </span>
                    )}
                  </div>
                  {!cupom.ativo && (
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => handleOpenModal(cupom)}
                        className="koma-btn-secondary inline-flex min-h-10 w-full items-center justify-center gap-1.5 rounded-xl py-1.5 text-xs font-bold"
                      >
                        <RotateCcw className="h-3.5 w-3.5" aria-hidden="true" /> Reativar ou editar
                      </button>
                    </div>
                  )}
                  {cupom.ativo && onUseCupomInCampaign && (
                    <div className="pt-2">
                      <button
                        type="button"
                        onClick={() => onUseCupomInCampaign(cupom)}
                        className="koma-btn-secondary inline-flex min-h-10 w-full items-center justify-center rounded-xl py-1.5 text-xs font-bold"
                      >
                        Usar este cupom em campanha
                      </button>
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal de Criação / Edição */}
      {isModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 animate-fade-in">
          <div className="max-h-[90vh] w-full max-w-md space-y-5 overflow-y-auto rounded-2xl border border-koma-border bg-koma-panel p-6 shadow-2xl animate-scale-up">
            <div className="flex items-center justify-between border-b border-koma-border pb-3">
              <h3 className="flex items-center gap-2 text-sm font-bold text-koma-foreground">
                <Ticket className="h-4 w-4 text-emerald-700 dark:text-emerald-300" aria-hidden="true" />
                {editingCupom ? 'Editar Cupom' : 'Novo Cupom Promocional'}
              </h3>
              <button
                type="button"
                onClick={() => setIsModalOpen(false)}
                aria-label="Fechar modal de cupom"
                className="inline-flex min-h-9 min-w-9 items-center justify-center rounded-lg text-koma-muted hover:bg-koma-raised hover:text-koma-foreground"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleSaveCupom} className="space-y-4">
              <div>
                <label className="mb-1 block text-xs font-bold text-koma-muted">Código do Cupom</label>
                <input
                  type="text"
                  placeholder="EX: PRIMEIRACOMPRA, PIZZA10"
                  value={codigo}
                  onChange={e => setCodigo(e.target.value.toUpperCase())}
                  className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-card px-3 py-2 font-mono text-xs font-bold uppercase tracking-wider text-koma-foreground focus:border-emerald-500 focus:outline-none"
                  required
                />
              </div>

              <GrowthEconomicsCalculator
                apiBaseUrl={apiBaseUrl}
                authHeaders={authHeaders}
                onApplyOption={handleApplyGrowthOption}
                applyLabel="Preencher cupom"
                compact
              />

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-bold text-koma-muted">Tipo de Desconto</label>
                  <select
                    value={tipoDesconto}
                    onChange={e => setTipoDesconto(e.target.value as 'porcentagem' | 'fixo')}
                    className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs text-koma-foreground focus:border-emerald-500 focus:outline-none"
                  >
                    <option value="porcentagem">Porcentagem (%)</option>
                    <option value="fixo">Valor Fixo (R$)</option>
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-koma-muted">Valor do Desconto</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder={tipoDesconto === 'porcentagem' ? '10%' : 'R$ 15,00'}
                    value={valorDesconto}
                    onChange={e => setValorDesconto(e.target.value)}
                    className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-card px-3 py-2 font-mono text-xs text-koma-foreground focus:border-emerald-500 focus:outline-none"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="mb-1 block text-xs font-bold text-koma-muted">Pedido Mínimo (R$)</label>
                  <input
                    type="number"
                    step="0.01"
                    placeholder="0.00"
                    value={valorMinimo}
                    onChange={e => setValorMinimo(e.target.value)}
                    className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-card px-3 py-2 font-mono text-xs text-koma-foreground focus:border-emerald-500 focus:outline-none"
                  />
                </div>
                <div>
                  <label className="mb-1 block text-xs font-bold text-koma-muted">Limite de Usos</label>
                  <input
                    type="number"
                    placeholder="Ilimitado"
                    value={limiteUsos}
                    onChange={e => setLimiteUsos(e.target.value)}
                    className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-card px-3 py-2 font-mono text-xs text-koma-foreground focus:border-emerald-500 focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="mb-1 block text-xs font-bold text-koma-muted">Validade (Opcional)</label>
                <input
                  type="date"
                  value={validoAte}
                  onChange={e => setValidoAte(e.target.value)}
                  className="min-h-10 w-full rounded-xl border border-koma-border bg-koma-card px-3 py-2 text-xs text-koma-foreground focus:border-emerald-500 focus:outline-none"
                />
              </div>

              <div className="flex items-center gap-2 pt-2">
                <input
                  type="checkbox"
                  id="chk-primeira"
                  checked={apenasPrimeiraCompra}
                  onChange={e => setApenasPrimeiraCompra(e.target.checked)}
                  className="h-4 w-4 rounded border-koma-border bg-koma-card accent-emerald-500"
                />
                <label htmlFor="chk-primeira" className="cursor-pointer text-xs text-koma-foreground">
                  Válido apenas para a 1ª compra do cliente
                </label>
              </div>

              <div className="flex items-center gap-2">
                <input
                  type="checkbox"
                  id="chk-ativo"
                  checked={ativo}
                  onChange={e => setAtivo(e.target.checked)}
                  className="h-4 w-4 rounded border-koma-border bg-koma-card accent-emerald-500"
                />
                <label htmlFor="chk-ativo" className="cursor-pointer text-xs text-koma-foreground">
                  Cupom ativo para uso
                </label>
              </div>

              <div className="flex items-center justify-end gap-3 border-t border-koma-border pt-4">
                <button
                  type="button"
                  onClick={() => setIsModalOpen(false)}
                  className="koma-btn-secondary inline-flex min-h-10 items-center rounded-xl px-4 py-2 text-xs font-bold"
                >
                  Cancelar
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="koma-btn-success inline-flex min-h-10 items-center rounded-xl px-5 py-2 text-xs font-bold disabled:opacity-50"
                >
                  {saving ? 'Salvando...' : editingCupom ? 'Atualizar Cupom' : 'Criar Cupom'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
