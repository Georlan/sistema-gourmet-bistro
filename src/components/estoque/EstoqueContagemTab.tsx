import React from 'react';
import { Plus, ClipboardCheck, CheckCircle2, Clock, Eye } from 'lucide-react';
import { SessaoContagemEstoque } from '../../types';
import { formatBackendDateTime } from '../../utils/dateTime';
import { KomaEmptyState } from '../shared/KomaEmptyState';

interface EstoqueContagemTabProps {
  contagens: SessaoContagemEstoque[];
  isLoading: boolean;
  onOpenNovaContagemModal: (sessaoId?: string) => void;
  onRefreshContagens: () => void;
}

export const EstoqueContagemTab: React.FC<EstoqueContagemTabProps> = ({
  contagens,
  onOpenNovaContagemModal,
}) => {
  return (
    <div className="space-y-3.5 text-left animate-fade-in">
      {contagens.length > 0 && (
        <div className="koma-toolbar">
          <p className="text-xs font-medium text-koma-muted">
            <strong className="font-mono tabular-nums text-koma-foreground">{contagens.length}</strong> inventários ·{' '}
            <strong className="font-mono tabular-nums text-koma-foreground">
              {contagens.filter(item => item.status === 'rascunho').length}
            </strong>{' '}
            rascunhos
          </p>
          <div className="koma-toolbar__actions ml-auto">
            <button type="button" onClick={() => onOpenNovaContagemModal()} className="koma-btn-success min-h-11">
              <Plus size={14} aria-hidden="true" /> Novo inventário
            </button>
          </div>
        </div>
      )}

      {contagens.length === 0 ? (
        <KomaEmptyState
          icon={ClipboardCheck}
          title="Nenhum inventário realizado"
          titleAs="p"
          description="Inicie uma contagem física para comparar o saldo do sistema com o estoque real."
          action={{ label: 'Novo inventário', onClick: () => onOpenNovaContagemModal(), icon: Plus }}
        />
      ) : (
        <>
          {/* Lista mobile */}
          <div className="space-y-2 md:hidden">
            {contagens.map((c) => (
              <article key={c.id} className="rounded-2xl border border-koma-border bg-koma-panel p-3.5 space-y-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <span className="block font-mono text-xs font-semibold text-koma-foreground">
                      {formatBackendDateTime(c.created_at)}
                    </span>
                    <span className="mt-0.5 block text-xs text-koma-muted">
                      {c.itens?.length || 0} ingredientes contados
                    </span>
                  </div>
                  {c.status === 'confirmada' ? (
                    <span className="koma-status-badge koma-badge-success">
                      <CheckCircle2 size={10} aria-hidden="true" /> Confirmada
                    </span>
                  ) : (
                    <span className="koma-status-badge koma-badge-warning">
                      <Clock size={10} aria-hidden="true" /> Rascunho
                    </span>
                  )}
                </div>
                {c.observacao && <p className="text-xs text-koma-secondary">{c.observacao}</p>}
                <button
                  type="button"
                  onClick={() => onOpenNovaContagemModal(c.id)}
                  className="koma-btn-secondary inline-flex min-h-11 w-full items-center justify-center gap-1.5 rounded-xl px-3 text-xs font-bold"
                >
                  {c.status === 'confirmada' ? <Eye size={13} aria-hidden="true" /> : <ClipboardCheck size={13} aria-hidden="true" />}
                  <span>{c.status === 'confirmada' ? 'Visualizar' : 'Editar / Confirmar'}</span>
                </button>
              </article>
            ))}
          </div>

          {/* Tabela desktop */}
          <div className="hidden overflow-x-auto rounded-2xl border border-koma-border bg-koma-panel md:block">
            <table className="koma-data-table min-w-[620px]">
              <thead>
                <tr className="bg-koma-raised border-b border-koma-border text-koma-subtle uppercase tracking-wider font-bold">
                  <th className="p-3">Data de Início</th>
                  <th className="p-3">Status</th>
                  <th className="p-3 font-mono">Itens Contados</th>
                  <th className="p-3">Observação</th>
                  <th className="p-3">Confirmação</th>
                  <th className="p-3 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-koma-border">
                {contagens.map((c) => (
                  <tr key={c.id} className="hover:bg-koma-raised/50 transition-colors">
                    <td className="p-3 text-koma-subtle whitespace-nowrap font-mono">
                      {formatBackendDateTime(c.created_at)}
                    </td>
                    <td className="p-3">
                      {c.status === 'confirmada' ? (
                        <span className="koma-status-badge koma-badge-success">
                          <CheckCircle2 size={10} aria-hidden="true" /> Confirmada
                        </span>
                      ) : (
                        <span className="koma-status-badge koma-badge-warning">
                          <Clock size={10} aria-hidden="true" /> Rascunho
                        </span>
                      )}
                    </td>
                    <td className="p-3 font-mono tabular-nums font-bold text-koma-foreground">{c.itens?.length || 0} ingredientes</td>
                    <td className="p-3 text-koma-secondary max-w-xs truncate">{c.observacao || '—'}</td>
                    <td className="p-3 text-koma-subtle font-mono text-[10px]">
                      {c.confirmada_em ? formatBackendDateTime(c.confirmada_em, { dateStyle: 'short' }) : '—'}
                    </td>
                    <td className="p-3 text-right">
                      <button
                        type="button"
                        onClick={() => onOpenNovaContagemModal(c.id)}
                        className="koma-btn-secondary inline-flex min-h-10 items-center gap-1.5 rounded-xl px-3 py-1.5 text-xs font-bold"
                      >
                        {c.status === 'confirmada' ? <Eye size={12} aria-hidden="true" /> : <ClipboardCheck size={12} aria-hidden="true" />}
                        <span>{c.status === 'confirmada' ? 'Visualizar' : 'Editar / Confirmar'}</span>
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
