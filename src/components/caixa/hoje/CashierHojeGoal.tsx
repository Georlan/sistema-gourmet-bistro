import React from 'react';
import { calendarGoalPace } from '../../relatorios/monthlyGoalPace';
import type { TodaySummary } from './CashierHojeFinanceiro';

const moneyWhole = new Intl.NumberFormat('pt-BR', {
  style: 'currency',
  currency: 'BRL',
  minimumFractionDigits: 0,
  maximumFractionDigits: 0,
});

interface Props {
  month: NonNullable<TodaySummary['mes']>;
  cutoff: string;
}

/** Monthly goal and honest weekday pacing. Renders zero pixels when no goal is configured. */
export function CashierHojeGoal({ month, cutoff }: Props) {
  const target = month.meta?.valor ?? 0;
  if (!Number.isFinite(target) || target <= 0) return null;

  const pct = Math.max(0, Math.min(100, (month.recebido / target) * 100));
  const pace = calendarGoalPace(cutoff, month.recebido, target, month.historico ?? month.dias);
  const onTrack = pace ? pace.deviation >= -0.005 : true;

  return (
    <section
      aria-label="Meta do mês"
      className="koma-hoje__surface koma-hoje__goal koma-hoje__stagger koma-hoje__stagger--4"
    >
      <div className="koma-hoje__goal-head">
        <span className="koma-hoje__section-title">Meta do mês</span>
        <span className="koma-hoje__goal-pct">{Math.round(pct)}%</span>
      </div>

      <div className="koma-hoje__goal-track" aria-hidden="true">
        <span className="koma-hoje__goal-fill" style={{ width: `${pct}%` }} />
        {pace && pace.days > 0 && (
          <span
            className="koma-hoje__goal-marker"
            style={{ left: `${Math.max(0, Math.min(100, (pace.elapsed / pace.days) * 100))}%` }}
          />
        )}
      </div>

      <div className="koma-hoje__goal-meta">
        <span>
          {moneyWhole.format(month.recebido)} de {moneyWhole.format(target)}
        </span>
        {pace && (
          <span className={onTrack ? 'koma-hoje__status-text--open' : 'koma-hoje__goal-behind'}>
            {onTrack
              ? `No ritmo · falta ${moneyWhole.format(pace.remaining)}`
              : `${moneyWhole.format(Math.abs(pace.deviation))} abaixo do ritmo`}
          </span>
        )}
      </div>
    </section>
  );
}
