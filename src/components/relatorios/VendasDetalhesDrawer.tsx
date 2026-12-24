import React, { useEffect, useRef, useState } from 'react';

import { X, Search, Download, ShoppingBag } from 'lucide-react';
import { createPortal } from 'react-dom';
import { containModalFocus } from '../../utils/modalFocus';
import '../shared/komaOperationalOverlays.css';
import { formatBackendDateTime } from '../../utils/dateTime';

export interface VendaDetalheItem {
  id: number;
  data_hora: string;
  numero_pedido: number;
  valor_total: number;
  forma_pagamento: string;
  operador: string;
  status: string;
}

interface VendasDetalhesDrawerProps {
  onClose: () => void;
  vendas: VendaDetalheItem[];
  isLoading: boolean;
  hasError: boolean;
  onRetry: () => void;
  dataInicio: string;
  dataFim: string;
}

export const VendasDetalhesDrawer: React.FC<VendasDetalhesDrawerProps> = ({
  onClose,
  vendas,
  isLoading,
  hasError,
  onRetry,
  dataInicio,
  dataFim,
}) => {
  const [searchTerm, setSearchTerm] = useState('');

  const [showSkeleton, setShowSkeleton] = useState(false);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  useEffect(() => {
    if (dialogRef.current && closeRef.current) {
      return containModalFocus(dialogRef.current, () => onCloseRef.current(), closeRef.current);
    }
  }, []);
  useEffect(() => {
    if (!isLoading) {
      setShowSkeleton(false);
      return;
    }
    const timer = window.setTimeout(() => setShowSkeleton(true), 200);
    return () => window.clearTimeout(timer);
  }, [isLoading]);

  const filteredVendas = vendas.filter(v => {
    const search = searchTerm.toLowerCase();
    return (
      String(v.numero_pedido).includes(search) ||
      v.operador.toLowerCase().includes(search) ||
      v.forma_pagamento.toLowerCase().includes(search)
    );
  });

  const handleExportCsv = () => {
    if (isLoading || hasError || !filteredVendas.length) return;
    let csv = 'Data/Hora;Número Pedido;Valor Total (R$);Forma de Pagamento;Operador;Status\n';
    filteredVendas.forEach(v => {
      csv += `"${v.data_hora}";${v.numero_pedido};${v.valor_total.toFixed(2)};"${v.forma_pagamento}";"${v.operador}";"${v.status}"\n`;
    });
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.setAttribute('download', `vendas_detalhadas_${dataInicio}_a_${dataFim}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
  };

  return createPortal(
    <div
      className={"fixed inset-0 z-[100] bg-koma-overlay flex justify-end motion-safe:animate-[ko-overlay-fade_180ms_ease-out]"}
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div ref={dialogRef} tabIndex={-1} role="dialog" aria-modal="true" aria-labelledby="sales-detail-drawer-title" className={"bg-koma-panel border-l border-koma-border w-full max-w-2xl h-full min-w-0 flex flex-col p-3 sm:p-6 space-y-4 text-left motion-safe:animate-[ko-overlay-in_180ms_ease-out]"}>
        {/* Header */}
        <div className="flex justify-between items-center border-b border-koma-border pb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-xl bg-emerald-500/15 border border-emerald-500/30 flex items-center justify-center text-emerald-700 dark:text-emerald-400">
              <ShoppingBag size={18} />
            </div>
            <div>
              <h3 id="sales-detail-drawer-title" className="font-serif font-bold text-base text-koma-foreground">Detalhamento de Vendas</h3>
              <p className="text-[10px] text-koma-subtle">
                Período: {dataInicio} até {dataFim} {!isLoading && !hasError && `(${filteredVendas.length} ${filteredVendas.length === 1 ? "pedido" : "pedidos"})`}
              </p>
            </div>
          </div>
          <button
            type="button"
            ref={closeRef}
            onClick={onClose}
            aria-label="Fechar detalhamento de vendas"
            className="inline-flex min-h-11 min-w-11 items-center justify-center p-1.5 hover:bg-koma-raised rounded-full text-koma-subtle hover:text-koma-foreground transition-colors cursor-pointer"
          >
            <X size={18} />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex justify-between items-center gap-3">
          <div className="relative min-w-0 flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-koma-subtle" />
            <input
              type="text"
              aria-label="Buscar vendas"
              disabled={isLoading || hasError}
              placeholder="Pedido, operador ou pagamento"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              className="w-full min-h-11 pl-9 pr-3 py-1.5 bg-koma-input border border-koma-border rounded-xl text-koma-foreground text-[10px]"
            />
          </div>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={isLoading || hasError || !filteredVendas.length}
            className="min-h-11 shrink-0 px-3 py-1.5 bg-koma-raised hover:bg-koma-card border border-koma-border text-koma-foreground rounded-xl text-[10px] font-bold transition-all cursor-pointer flex items-center gap-1.5 disabled:opacity-50"
          >
            <Download size={12} className="text-emerald-700 dark:text-emerald-400" />
            Exportar CSV
          </button>
        </div>

        {/* Table */}
        <div role="region" aria-label="Lista de vendas" tabIndex={!isLoading && !hasError && filteredVendas.length ? 0 : undefined} className="flex-1 min-h-0 overflow-auto border border-koma-border rounded-2xl">
          {isLoading ? (
            <div role="status" aria-busy="true">
              <span className="sr-only">Carregando detalhamento de vendas...</span>
              {showSkeleton && <div data-sales-skeleton aria-hidden="true" className="min-w-[540px] motion-safe:animate-pulse">
                {Array.from({ length: 7 }, (_, index) => (
                  <div key={index} className="grid grid-cols-6 gap-3 border-b border-koma-border px-3 py-3">
                    {[0, 1, 2, 3, 4, 5].map(column => (
                      <div key={column} className={`h-3 rounded-sm bg-koma-raised ${column === 1 ? 'w-1/2' : 'w-3/4'}`} />
                    ))}
                  </div>
                ))}
              </div>}
            </div>
          ) : hasError ? (
            <div className="p-8 text-center text-koma-foreground text-sm space-y-3">
              <p>Não foi possível carregar as vendas.</p>
              <button type="button" onClick={() => { closeRef.current?.focus(); onRetry(); }}
                className="min-h-11 px-4 border border-koma-border rounded-md bg-koma-raised">Tentar novamente</button>
            </div>
          ) : filteredVendas.length === 0 ? (
            <div className="p-8 text-center text-koma-subtle text-xs">
              Nenhuma venda encontrada para o período selecionado.
            </div>
          ) : (
            <table className="w-full min-w-[540px] text-left text-[10px]">
              <thead className="bg-koma-raised border-b border-koma-border text-koma-subtle uppercase tracking-wider font-bold sticky top-0">
                <tr>
                  <th className="p-3">Data / Hora</th>
                  <th className="p-3 font-mono">Pedido</th>
                  <th className="p-3 font-mono">Valor Total</th>
                  <th className="p-3">Pagamento</th>
                  <th className="p-3">Operador</th>
                  <th className="p-3 text-right">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-koma-border">
                {filteredVendas.map((v) => (
                  <tr key={v.id} className="hover:bg-koma-raised/50 transition-colors">
                    <td className="p-3 font-mono text-koma-muted">
                      {formatBackendDateTime(v.data_hora)}
                    </td>
                    <td className="p-3 font-mono font-bold text-koma-foreground">#{v.numero_pedido}</td>
                    <td className="p-3 font-mono font-extrabold text-emerald-700 dark:text-emerald-400">
                      R$ {v.valor_total.toFixed(2)}
                    </td>
                    <td className="p-3 text-koma-muted">{v.forma_pagamento}</td>
                    <td className="p-3 text-koma-muted">{v.operador}</td>
                    <td className="p-3 text-right">
                      <span className="bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border border-emerald-500/20 text-[8px] font-bold px-2 py-0.5 rounded-full uppercase">
                        {v.status}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      </div>
    </div>,
    document.body,
  );
};
