/**
 * @license
 * SPDX-License-Identifier: Apache-2.0
 */

import React from 'react';
import { Move, GitMerge, AlertTriangle, Ban } from 'lucide-react';
import type { Order, Table } from '../../types';
import { getTableTotal } from '../../domain/tableConsumption';
import { isActiveOperationalOrder } from '../../domain/operationalState';
import { projectWaiterSalonTables } from '../../domain/waiterSalonProjection';

const transferCurrency = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' });
const destinationName = (table: Table) => table.nome?.trim() || `Mesa ${table.id}`;

interface MesaTransferMergePanelProps {
  compact?: boolean;
  activeTab: 'consumo' | 'lancamento' | 'transferir' | 'mesclar';
  table: Table;
  orders: Order[];
  allOrders: Order[];
  salonTables?: Table[];
  originIds: number[];
  canTransferTables: boolean;
  canTransferItems: boolean;
  transferType: 'total' | 'parcial' | 'mesclar';
  selectedItemsForTransfer: string[];
  confirmTransferTo: number | null;
  isMoving?: boolean;
  setTransferType: React.Dispatch<React.SetStateAction<'total' | 'parcial' | 'mesclar'>>;
  setSelectedItemsForTransfer: React.Dispatch<React.SetStateAction<string[]>>;
  setConfirmTransferTo: React.Dispatch<React.SetStateAction<number | null>>;
  setIsMoving: React.Dispatch<React.SetStateAction<boolean>>;
  onTransferTable: (targetTableId: number) => Promise<void>;
  onTransferItems: (itemIds: string[], targetTableId: number) => boolean | void | Promise<boolean | void>;
  onMergeTables?: (sourceTableId: number, targetTableId: number) => Promise<void>;
}

/** Both movement tabs share selection and confirmation state held by the modal. */
export function MesaTransferMergePanel({
  compact = false, activeTab, table, orders, allOrders, salonTables, originIds, canTransferTables, canTransferItems,
  transferType, selectedItemsForTransfer, confirmTransferTo, isMoving = false,
  setTransferType, setSelectedItemsForTransfer, setConfirmTransferTo, setIsMoving,
  onTransferTable, onTransferItems, onMergeTables,
}: MesaTransferMergePanelProps) {
  const tablesList = salonTables || [];
  const availableTablesForTransfer = tablesList.filter(t => t.id !== table.id);
  const consumptionOrders = allOrders.filter(order =>
    order.tipo === 'Consumo no Local' && isActiveOperationalOrder(order),
  );
  const destinations = new Map(projectWaiterSalonTables(tablesList, consumptionOrders, [], Date.now())
    .map(row => [row.table.id, row]));
  const isOccupied = (id: number) => destinations.get(id)?.operationalState.occupancy === 'IN_SERVICE';
  const tablesWithOrders = availableTablesForTransfer.filter(t => isOccupied(t.id));
  const tablesWithoutOrders = availableTablesForTransfer.filter(t => !isOccupied(t.id));

  const destinationDetails = (id: number) => {
    const destination = destinations.get(id);
    if (!destination || !isOccupied(id)) return null;
    const count = destination.operationalState.production.activeItemCount;
    const total = getTableTotal(destination.tableOrders);
    return (
      <span className="text-xs text-koma-muted">
        {count === 0 ? 'Sem itens' : `${count} ${count === 1 ? 'item' : 'itens'}`}
        {total > 0 && <span className="block whitespace-nowrap">{transferCurrency.format(total)} em itens</span>}
      </span>
    );
  };

  const move = async (targetId: number, action: () => boolean | void | Promise<boolean | void>, clearItems = false) => {
    if (isMoving) return;
    if (confirmTransferTo !== targetId) {
      setConfirmTransferTo(targetId);
      return;
    }
    setIsMoving(true);
    try {
      if (await action() !== false && clearItems) setSelectedItemsForTransfer([]);
    } finally {
      setIsMoving(false);
      setConfirmTransferTo(null);
    }
  };

  return (
    <>
      {/* TAB 3: TRANSFERIR MESA */}
      {activeTab === 'transferir' && (
        <div className={compact ? "kw-movement max-w-2xl mx-auto" : "space-y-6 max-w-2xl mx-auto py-4"}>
          {compact ? <h3 className="kw-movement-title">Transferir para</h3> : (
          <div className="text-center space-y-2">
            <div className="p-3 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 rounded-full inline-block border border-emerald-500/30">
              <Move size={24} />
            </div>
            <h3 className="font-serif text-xl font-bold text-koma-foreground">Transferência de Mesa</h3>
            <p className="text-xs text-koma-subtle font-sans">
              Selecione o tipo de transferência e a mesa de destino abaixo.
            </p>
          </div>
          )}

          {/* Selector for transfer type */}
          <div className="flex bg-koma-panel p-1 border border-koma-border rounded-xl font-sans text-xs">
            {canTransferTables && (
            <button
              type="button"
              disabled={isMoving}
              onClick={() => {
                if (isMoving) return;
                setTransferType('total');
                setSelectedItemsForTransfer([]);
              }}
              className={`flex-1 py-2 rounded-lg font-bold transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                transferType === 'total' ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 shadow-sm' : 'text-koma-subtle hover:text-koma-foreground'
              }`}
            >
              Mesa Inteira
            </button>
            )}
            {canTransferItems && (
            <button
              type="button"
              disabled={isMoving}
              onClick={() => {
                if (isMoving) return;
                setTransferType('parcial');
              }}
              className={`flex-1 py-2 rounded-lg font-bold transition-all cursor-pointer disabled:opacity-50 disabled:cursor-not-allowed ${
                transferType === 'parcial' ? 'bg-emerald-500/15 border border-emerald-500/35 text-emerald-700 dark:text-emerald-300 shadow-sm' : 'text-koma-subtle hover:text-koma-foreground'
              }`}
            >
              Selecionar Itens
            </button>
            )}
          </div>

          {/* If partial, show items checklist */}
          {transferType === 'parcial' && (
            <div className="space-y-2 bg-koma-panel/50 border border-koma-border rounded-2xl p-4 max-h-48 overflow-y-auto">
              <span className="text-[10px] text-koma-subtle block font-bold uppercase tracking-wider mb-2">Selecione os itens para transferir:</span>
              {orders.flatMap(o => o.itens).length === 0 ? (
                <span className="text-xs text-koma-subtle italic">Não há itens lançados para transferir.</span>
              ) : (
                orders.flatMap(o => o.itens).map(item => {
                  const isChecked = selectedItemsForTransfer.includes(item.id);
                  return (
                    <label
                      key={item.id}
                      className={`flex items-center justify-between min-h-11 p-2.5 rounded-lg border border-koma-border hover:bg-koma-raised/50 transition-all text-xs ${
                        isMoving ? 'opacity-60 cursor-not-allowed' : 'cursor-pointer'
                      }`}
                    >
                      <div className="flex items-center gap-2.5 text-koma-foreground">
                        <input
                          type="checkbox"
                          disabled={isMoving}
                          checked={isChecked}
                          onChange={() => {
                            if (isMoving) return;
                            setConfirmTransferTo(null);
                            if (isChecked) {
                              setSelectedItemsForTransfer(prev => prev.filter(id => id !== item.id));
                            } else {
                              setSelectedItemsForTransfer(prev => [...prev, item.id]);
                            }
                          }}
                          className="rounded border-koma-border text-emerald-500 focus:ring-emerald-500 h-4 w-4 bg-koma-input disabled:cursor-not-allowed"
                        />
                        <span>{item.nome}</span>
                        {item.clienteNome && <span className="text-[9px] text-emerald-700 dark:text-emerald-400 bg-emerald-500/15 border border-emerald-500/30 px-1.5 py-0.5 rounded">Para: {item.clienteNome}</span>}
                      </div>
                      <span className="font-mono text-koma-subtle">R$ {(item.preco ?? 0).toFixed(2)}</span>
                    </label>
                  );
                })
              )}
            </div>
          )}

          {/* Target tables grid */}
          <div className="space-y-2">
            <span className={compact ? "sr-only" : "text-[10px] text-koma-subtle block font-bold uppercase tracking-wider text-center"}>{compact ? 'Destino' : 'Mesa de Destino:'}</span>
            <div className={`${compact ? 'kw-movement-grid ' : ''}grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 pt-1`}>
              {availableTablesForTransfer.length === 0 ? (
                <div className="col-span-full py-8 text-center text-koma-subtle text-sm italic font-sans">
                  Nenhuma mesa disponível no momento.
                </div>
              ) : (
                availableTablesForTransfer.map((t) => {
                  const isConfirming = confirmTransferTo === t.id;
                  const isTransferringToThis = isMoving && isConfirming;
                  const occupied = isOccupied(t.id);
                  const hasSelected = transferType === 'total' || selectedItemsForTransfer.length > 0;
                  const isDisabled = !hasSelected || isMoving;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      disabled={isDisabled}
                      id={`transfer-target-mesa-${t.id}`}
                      data-table-status={occupied ? 'occupied' : 'free'}
                      onClick={() => !isDisabled && move(t.id, () => transferType === 'total'
                        ? onTransferTable(t.id)
                        : onTransferItems(selectedItemsForTransfer, t.id), transferType === 'parcial')}
                      onMouseLeave={() => {
                        if (!compact && isConfirming && !isMoving) setConfirmTransferTo(null);
                      }}
                      className={`p-4 border rounded-2xl text-center transition-all flex flex-col items-center justify-center gap-1 group ${
                        isDisabled
                          ? 'bg-koma-panel/40 border-koma-border/40 text-koma-muted opacity-55 cursor-not-allowed'
                          : isConfirming
                            ? 'bg-sky-500/15 border-2 border-sky-500/60 text-sky-900 dark:text-sky-200 cursor-pointer font-bold'
                            : 'bg-koma-panel hover:bg-emerald-500/15 border border-koma-border hover:border-emerald-500/40 text-koma-foreground cursor-pointer'
                      }`}
                    >
                      <span className={`text-base font-bold ${!isDisabled ? 'text-koma-foreground group-hover:text-emerald-700 dark:group-hover:text-emerald-400' : 'text-koma-muted'}`}>
                        {destinationName(t)}
                        {isTransferringToThis ? ' · Transferindo...' : isConfirming ? ' · Confirmar?' : ''}
                      </span>
                      <span className={`text-[10px] font-bold ${occupied ? 'text-rose-700 dark:text-rose-300' : 'text-emerald-700 dark:text-emerald-300'}`}>
                        {occupied ? '● Ocupada' : '○ Livre'}
                      </span>
                      {destinationDetails(t.id)}
                      {isConfirming && (
                        <span className="text-[10px] text-koma-muted font-sans">
                          {isTransferringToThis ? 'Aguardando confirmação...' : 'Toque novamente para confirmar'}
                        </span>
                      )}
                    </button>
                  );
                })
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: MESCLAR MESA */}
      {activeTab === 'mesclar' && (
        <div className={compact ? "kw-movement max-w-2xl mx-auto" : "space-y-6 max-w-2xl mx-auto py-4"}>
          {compact ? <div className="kw-movement-heading"><h3 className="kw-movement-title">Juntar com outra mesa</h3><p>Une os pedidos e libera esta mesa.</p></div> : (
          <div className="text-center space-y-2">
            <div className="p-3 bg-emerald-500/15 text-emerald-700 dark:text-emerald-400 rounded-full inline-block border border-emerald-500/30">
              <GitMerge size={24} />
            </div>
            <h3 className="font-serif text-xl font-bold text-koma-foreground">Mesclar Mesa {table.id} com outra</h3>
            <p className="text-xs text-koma-subtle font-sans">
              Todo o consumo desta mesa será incorporado à mesa de destino. A mesa origem ficará livre.
            </p>
          </div>
          )}

          {/* Info banner ou bloqueio por limite de mesclagem */}
          {originIds.length > 0 ? (
            <div className="bg-rose-500/10 border border-rose-500/30 rounded-2xl p-4 text-xs text-rose-800 dark:text-rose-300 font-sans flex items-start gap-2.5 max-w-md mx-auto">
              <Ban size={16} className="shrink-0 mt-0.5 text-rose-700 dark:text-rose-300" aria-hidden="true" />
              <div>
                <strong className="block text-rose-800 dark:text-rose-300 font-bold mb-0.5">{compact ? 'Mesclagem indisponível' : 'Limite de Mesclagem Excedido'}</strong>
                <span>{compact ? `Já está unida à mesa ${originIds.join(', ')}. Limite de 2 mesas.` : <>Esta mesa já possui consumo mesclado da <strong>Mesa {originIds.join(', ')}</strong>. O limite máximo é de 2 mesas mescladas juntas.</>}</span>
              </div>
            </div>
          ) : !compact && (
            <div className="bg-sky-500/10 border border-sky-500/25 rounded-2xl p-3.5 text-xs text-sky-900 dark:text-sky-200 font-sans flex items-start gap-2">
              <AlertTriangle size={15} className="shrink-0 mt-0.5 text-sky-700 dark:text-sky-300" />
              <span>A mesclagem une as comandas. Use a aba <strong>Transferência → Selecionar Itens</strong> se quiser mover itens específicos sem mesclar a conta.</span>
            </div>
          )}

          {originIds.length === 0 && (
            <>
              {compact && availableTablesForTransfer.length === 0 && <p className="text-sm text-koma-muted">Nenhuma mesa disponível.</p>}
              {/* Occupied tables (recommended for merge) */}
              {(!compact || tablesWithOrders.length > 0) && <div className="space-y-2">
                <span className="text-[10px] text-koma-subtle block font-bold uppercase tracking-wider text-center">{compact ? 'Em atendimento' : 'Mesa Destino — Mesas Ocupadas:'}</span>
                {tablesWithOrders.length === 0 ? (
                  <div className="py-6 text-center text-koma-subtle text-sm italic font-sans bg-koma-panel/40 rounded-2xl border border-koma-border/40">
                    Nenhuma outra mesa está ocupada no momento.
                  </div>
                ) : (
                  <div className={`${compact ? 'kw-movement-grid ' : ''}grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 pt-1`}>
                    {tablesWithOrders.map((t) => {
                      const isConfirming = confirmTransferTo === t.id;
                      const isTargetAlreadyMerged = consumptionOrders.some(o => o.mesaId === t.id && o.mesaOrigemId != null && o.mesaOrigemId !== t.id);

                      return (
                        <button
                          key={t.id}
                          type="button"
                          id={`merge-target-mesa-${t.id}`}
                          disabled={isMoving || isTargetAlreadyMerged}
                          onClick={() => !isTargetAlreadyMerged && move(t.id, () => onMergeTables?.(table.id, t.id))}
                          onMouseLeave={() => { if (!compact && isConfirming && !isMoving) setConfirmTransferTo(null); }}
                          className={`p-4 border rounded-2xl text-center transition-all flex flex-col items-center justify-center gap-1 group ${
                            isTargetAlreadyMerged
                              ? 'bg-koma-panel border-koma-border text-koma-muted cursor-not-allowed opacity-40'
                              : isConfirming
                                ? 'bg-rose-500/15 border-2 border-rose-500/60 text-rose-900 dark:text-rose-200 cursor-pointer font-bold'
                                : 'bg-koma-raised hover:bg-emerald-500/10 border border-rose-500/30 hover:border-emerald-500 text-koma-foreground cursor-pointer'
                          }`}
                        >
                          <span className={`text-base font-bold text-koma-foreground ${!isTargetAlreadyMerged && 'group-hover:text-emerald-700 dark:group-hover:text-emerald-400'}`}>
                            {destinationName(t)}{isConfirming && (isMoving ? ' · Mesclando...' : ' · Confirmar?')}
                          </span>
                          <span className="text-[10px] font-bold text-rose-700 dark:text-rose-300">● Ocupada</span>
                          {destinationDetails(t.id)}
                          {isTargetAlreadyMerged ? (
                            <span className="text-[8px] text-koma-muted font-bold uppercase tracking-wider">Limite Atingido</span>
                          ) : isConfirming ? (
                            <span className="text-[10px] text-koma-muted font-sans">Toque novamente para confirmar</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>}

              {/* Empty tables (less common for merge, but allowed) */}
              {tablesWithoutOrders.length > 0 && (
                <div className="space-y-2">
                  <span className="text-[10px] text-koma-subtle block font-bold uppercase tracking-wider text-center">{compact ? 'Livres' : 'Mesas Livres (mesclar criará consumo nelas):'}</span>
                  <div className={`${compact ? 'kw-movement-grid ' : ''}grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3 pt-1`}>
                    {tablesWithoutOrders.map((t) => {
                      const isConfirming = confirmTransferTo === t.id;
                      const isTargetAlreadyMerged = consumptionOrders.some(o => o.mesaId === t.id && o.mesaOrigemId != null && o.mesaOrigemId !== t.id);

                      return (
                        <button
                          key={t.id}
                          type="button"
                          id={`merge-target-mesa-free-${t.id}`}
                          disabled={isMoving || isTargetAlreadyMerged}
                          onClick={() => !isTargetAlreadyMerged && move(t.id, () => onMergeTables?.(table.id, t.id))}
                          onMouseLeave={() => { if (!compact && isConfirming && !isMoving) setConfirmTransferTo(null); }}
                          className={`p-4 border rounded-2xl text-center transition-all flex flex-col items-center justify-center gap-1 group opacity-75 ${
                            isTargetAlreadyMerged
                              ? 'bg-koma-panel border-koma-border text-koma-muted cursor-not-allowed opacity-40'
                              : isConfirming
                                ? 'bg-rose-500/15 border-2 border-rose-500/60 text-rose-900 dark:text-rose-200 opacity-100 cursor-pointer font-bold'
                                : 'bg-koma-raised hover:bg-emerald-500/10 border border-koma-border hover:border-emerald-500 text-koma-foreground hover:opacity-100 cursor-pointer'
                          }`}
                        >
                          <span className="text-base font-bold text-koma-foreground group-hover:text-emerald-700 dark:group-hover:text-emerald-400">
                            {destinationName(t)}{isConfirming && (isMoving ? ' · Mesclando...' : ' · Confirmar?')}
                          </span>
                          <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300">○ Livre</span>
                          {isTargetAlreadyMerged ? (
                            <span className="text-[8px] text-koma-muted font-bold uppercase tracking-wider">Limite Atingido</span>
                          ) : isConfirming ? (
                            <span className="text-[10px] text-koma-muted font-sans">Toque novamente para confirmar</span>
                          ) : null}
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      )}
    </>
  );
}
