import React from 'react';
import type { TodaySummary } from './CashierHojeFinanceiro';
import { useAnimatedNumber } from './useAnimatedNumber';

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

function fmtMoney(value: number, target: number): string {
  return Number.isInteger(target) && Math.abs(value - target) < 0.01
    ? moneyWholeFmt.format(target)
    : moneyFmt.format(value);
}

/** Daily operational numbers with honest comparison only when real baseline exists. */
export function CashierHojeNumbers({ data }: { data: TodaySummary }) {
  const rec = useAnimatedNumber(data.hoje.recebido, 240);
  const ped = useAnimatedNumber(data.hoje.pedidos, 240);
  const hasOrders = data.hoje.pedidos > 0;
  const ticketTarget = hasOrders ? data.hoje.ticket_medio : 0;
  const tick = useAnimatedNumber(ticketTarget, 240);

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
        <strong className="koma-hoje__number-value">{fmtMoney(rec, data.hoje.recebido)}</strong>
        {deltaPct !== null && (
          <span
            className={`koma-hoje__number-delta${
              deltaPct > 0 ? ' is-up' : deltaPct < 0 ? ' is-down' : ''
            }`}
          >
            {pctFmt.format(deltaPct)}% vs. típico
          </span>
        )}
      </div>

      <div className="koma-hoje__number-cell">
        <span className="koma-hoje__number-label">Pedidos</span>
        <strong className="koma-hoje__number-value">{intFmt.format(Math.round(ped))}</strong>
      </div>

      <div className="koma-hoje__number-cell">
        <span className="koma-hoje__number-label">Ticket</span>
        <strong className="koma-hoje__number-value">
          {hasOrders ? fmtMoney(tick, ticketTarget) : '—'}
        </strong>
      </div>
    </section>
  );
}
