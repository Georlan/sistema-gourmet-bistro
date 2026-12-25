import React from 'react';
import type { TodaySummary } from './CashierHojeFinanceiro';

const moneyFmt = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 2,
  maximumFractionDigits: 2,
});
const moneyWholeFmt = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});
const intFmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0 });
const pctFmt = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 0, signDisplay: 'exceptZero' });

function fmtExactMoney(value: number): string {
  return Number.isInteger(value) ? moneyWholeFmt.format(value) : moneyFmt.format(value);
}

/** Daily operational numbers — exact currency (no misleading count-up) + explicit baseline value. */
export function CashierHojeNumbers({ data }: { data: TodaySummary }) {
  const hasOrders = data.hoje.pedidos > 0;
  const ritmo = data.ritmo;
  const hasBaseline = Boolean(
    ritmo && ritmo.amostras >= 4 && ritmo.mediana !== null && ritmo.mediana > 0,
  );
  const deltaPct = hasBaseline
    ? ((data.hoje.recebido - ritmo!.mediana!) / ritmo!.mediana!) * 100
    : null;

  return (
    <section
      aria-label="Hoje em números"
      className="koma-hoje__surface koma-hoje__numbers koma-hoje__stagger koma-hoje__stagger--2"
    >
      <div className="koma-hoje__number-cell">
        <span className="koma-hoje__number-label">Recebido hoje</span>
        <strong className="koma-hoje__number-value">{fmtExactMoney(data.hoje.recebido)}</strong>
        {deltaPct !== null && (
          <span
            className={`koma-hoje__number-delta${
              deltaPct > 0 ? ' is-up' : deltaPct < 0 ? ' is-down' : ''
            }`}
          >
            {pctFmt.format(deltaPct)}% vs. típico ({fmtExactMoney(ritmo!.mediana!)})
          </span>
        )}
      </div>

      <div className="koma-hoje__number-cell">
        <span className="koma-hoje__number-label">Contas pagas</span>
        <strong className="koma-hoje__number-value">{intFmt.format(data.hoje.pedidos)}</strong>
      </div>

      <div className="koma-hoje__number-cell">
        <span className="koma-hoje__number-label">Ticket</span>
        <strong className="koma-hoje__number-value">
          {hasOrders ? fmtExactMoney(data.hoje.ticket_medio) : '—'}
        </strong>
        {!hasOrders && <span className="koma-hoje__number-delta">Sem contas pagas</span>}
      </div>
    </section>
  );
}
