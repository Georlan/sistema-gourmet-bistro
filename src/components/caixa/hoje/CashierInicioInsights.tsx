import React, { useEffect, useMemo, useState } from 'react';
import { ArrowRight, Circle, Package } from 'lucide-react';
import { fetchReportJson, useReportRealtimeRefresh } from '../../relatorios/useReportRealtimeRefresh';
import { persistSharedReportPeriod } from '../../relatorios/useSharedReportPeriod';
import type { Activation } from './CashierHojeAtivacao';
import { formatShortDate, type PanoramaPeriodQuery } from './inicioAnalyticsModel';

type Product = { id: string; name: string; quantity: number; costConfigured: boolean | null };
type Props = {
  apiBaseUrl: string;
  authorization: string;
  hasAdvancedReports: boolean;
  restaurantId?: number | null;
  query: PanoramaPeriodQuery;
  revision?: number;
  activation?: Activation | null;
  onlineMenu: boolean;
  canNavigate: (id: string) => boolean;
  onNavigate: (id: string) => void;
};

/** Same source as Reports: units consumed on commands with approved payments in the period. */
export function readInicioProducts(value: unknown): Product[] {
  if (!Array.isArray(value)) throw new Error('Invalid product report');
  return value.map((row) => {
    const quantity = Number(row?.quantidade_consumida ?? row?.quantidade_vendida);
    if (!row || row.produto_id == null || typeof row.produto_nome !== 'string'
      || !Number.isFinite(quantity) || quantity < 0) throw new Error('Invalid product');
    return { id: String(row.produto_id), name: row.produto_nome, quantity,
      costConfigured: typeof row.ficha_tecnica_configurada === 'boolean' ? row.ficha_tecnica_configurada : null };
  }).filter((row) => row.quantity > 0).sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name, 'pt-BR'));
}

export function CashierInicioInsights({ apiBaseUrl, authorization, hasAdvancedReports, restaurantId, query, revision, activation,
  onlineMenu, canNavigate, onNavigate }: Props) {
  const allowed = hasAdvancedReports && canNavigate('relatorios_produtos');
  const fullDay = query.horaInicio === '00:00' && query.horaFim === '23:59';
  const key = `${restaurantId ?? "unknown"}|${authorization}|${apiBaseUrl}|${query.inicio}|${query.fim}`;
  const [snapshot, setSnapshot] = useState<{ key: string; rows: Product[] } | null>(null);
  const [errorKey, setErrorKey] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [selected, setSelected] = useState<string | null>(null);
  useReportRealtimeRefresh(() => setNonce((n) => n + 1));

  useEffect(() => {
    if (!allowed || !fullDay || !apiBaseUrl || !authorization) return;
    const controller = new AbortController();
    setErrorKey(null);
    const params = new URLSearchParams({ data_inicio: query.inicio, data_fim: query.fim, ordenacao: 'mais_vendidos' });
    void fetchReportJson<unknown>(`${apiBaseUrl}/relatorios/produtos?${params}`, { Authorization: authorization }, controller.signal)
      .then(readInicioProducts)
      .then((rows) => { if (!controller.signal.aborted) setSnapshot({ key, rows }); })
      .catch(() => { if (!controller.signal.aborted) setErrorKey(key); });
    return () => controller.abort();
  }, [apiBaseUrl, authorization, allowed, fullDay, query.inicio, query.fim, key, nonce, revision]);

  const rows = snapshot?.key === key && allowed && fullDay ? snapshot.rows : null;
  const failed = errorKey === key;
  const top = rows?.slice(0, 3) ?? [];
  const chosen = top.find((row) => row.id === selected) ?? top[0];
  const steps = useMemo(() => [
    ...(activation?.catalogo === false ? [{ title: 'Cadastre seus produtos', meta: 'Prepare o cardápio', dest: 'cardapio_produtos' }] : []),
    ...(onlineMenu && activation?.horarios === false ? [{ title: 'Defina os horários', meta: 'Mostre quando a loja atende', dest: 'online_pedidos' }] : []),
    ...(onlineMenu && activation?.pagamento === false ? [{ title: 'Configure o recebimento', meta: 'Revise as formas de pagamento', dest: 'online_pagamentos' }] : []),
    ...(!failed && rows?.some((row) => row.costConfigured === false) ? [{ title: 'Complete os custos dos produtos', meta: 'Confira a ficha técnica', dest: 'cardapio_produtos' }] : []),
  ].filter((step) => canNavigate(step.dest)).slice(0, 2), [activation, onlineMenu, rows, failed, canNavigate]);

  const openProductReport = () => {
    persistSharedReportPeriod(query.inicio, query.fim, restaurantId);
    onNavigate('relatorios_produtos');
  };

  return <div className="koma-inicio__insights">
    {allowed && <section className="koma-inicio__insight" aria-label="Produtos mais vendidos" aria-description={`Unidades consumidas em contas com pagamento aprovado de ${formatShortDate(query.inicio)} a ${formatShortDate(query.fim)}`}>
      <div className="koma-inicio__insight-head">
        <div><h3 className="koma-inicio__insight-title">Mais vendidos</h3>
</div>
        <button type="button" className="koma-hoje__channel-btn" aria-label="Ver relatório de produtos" onClick={openProductReport}><ArrowRight size={17} aria-hidden="true" /></button>
      </div>
      {!fullDay ? <p className="koma-inicio__insight-note">O ranking está disponível para dias completos. Remova o filtro de horário para comparar.</p>
        : failed && !rows ? <div role="status"><p className="koma-inicio__insight-note">Não foi possível atualizar os produtos.</p><button type="button" className="koma-hoje__channel-btn" onClick={() => setNonce((n) => n + 1)}>Tentar novamente</button></div>
        : !rows ? <div className="koma-inicio__products" aria-busy="true" aria-label="Carregando produtos"><div className="koma-inicio__product-skeleton" /><div className="koma-inicio__product-skeleton" /><div className="koma-inicio__product-skeleton" /></div>
        : !top.length ? <div className="koma-inicio__empty"><Package size={26} aria-hidden="true" /><p>Ainda sem consumo neste período.</p></div>
        : <><ol className="koma-inicio__products">{top.map((row) => <li key={row.id}>
          <button type="button" className="koma-inicio__product" aria-pressed={chosen?.id === row.id} onClick={() => setSelected(row.id)}>
            <span className="koma-inicio__product-copy"><span className="koma-inicio__product-name">{row.name}</span>
              <span className="koma-inicio__product-track" aria-hidden="true"><span className="koma-inicio__product-fill" style={{ width: `${row.quantity / top[0].quantity * 100}%` }} /></span></span>
            <span className="koma-inicio__product-value">{new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 2 }).format(row.quantity)}<small>un.</small></span>
          </button></li>)}</ol>{failed && <div role="status" className="koma-inicio__stale"><span>Dados anteriores · falha ao atualizar</span><button type="button" className="koma-hoje__channel-btn" onClick={() => setNonce((n) => n + 1)}>Tentar novamente</button></div>}</>}
    </section>}
    {(steps.length > 0 || (chosen && !failed && canNavigate('cardapio_promocoes'))) && <section className="koma-inicio__insight koma-inicio__insight--help" aria-label="Próximos passos">
      <div className="koma-inicio__insight-head"><h3 className="koma-inicio__insight-title">{steps.length ? 'Ajustes pendentes' : 'Promoção sugerida'}</h3></div>
      {steps.length > 0 && <ul className="koma-inicio__setup-list">{steps.map((step) => <li key={step.dest}><button type="button" title={step.meta} className="koma-inicio__setup-item" onClick={() => onNavigate(step.dest)}><Circle size={16} aria-hidden="true" /><span className="koma-inicio__setup-copy"><span className="koma-inicio__setup-title">{step.title}</span></span><ArrowRight size={16} aria-hidden="true" /></button></li>)}</ul>}
      {chosen && !failed && canNavigate('cardapio_promocoes') && <div className="koma-inicio__opportunity">
        <p className="koma-inicio__opportunity-title"><strong>{chosen.name}</strong></p>
        <button type="button" className="koma-hoje__channel-btn" title="Entre os mais pedidos no período. Confira preço e custos ao planejar uma promoção; nenhuma alteração é aplicada aqui." onClick={() => onNavigate('cardapio_promocoes')}>Planejar promoção <ArrowRight size={14} aria-hidden="true" /></button>
      </div>}
    </section>}
  </div>;
}
