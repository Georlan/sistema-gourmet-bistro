import React from 'react';
import { reportPeriodLabel } from '../../domain/reportPeriod';
import { economicVariance } from './monthlyGoalPace';
import { todayMoney } from '../caixa/hoje/todayPresentation';

const DAY = 86_400_000;
const pct = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });

// Both financial_read_routes comparisons use the immediately preceding
// interval of equal civil length, not the previous month up to the same time.
export function priorReportPeriod(start: string, end: string) {
  const from = Date.parse(start);
  const to = Date.parse(end);
  if (!Number.isFinite(from) || !Number.isFinite(to) || from > to) return 'período anterior';
  const date = (n: number) => new Date(n).toISOString().slice(0, 10);
  return reportPeriodLabel(date(from - (to - from + DAY)), date(from - DAY));
}

export function PriorReceipts({ start, end, current, base }: {
  start: string; end: string; current: number; base: number;
}) {
  if (!Number.isFinite(base) || !Number.isFinite(current)) return null;
  const { percent, impact } = economicVariance(current, base);
  return <span className="tabular-nums">
    Recebido <strong className={impact < 0 ? 'text-koma-danger-text' : impact > 0 ? 'text-koma-success-text' : 'text-koma-foreground'}>
      {percent === null ? 'N/A' : pct.format(percent) + '%'}
    </strong> vs. {todayMoney(base)} de {priorReportPeriod(start, end)}
  </span>;
}

type ReceiptRow = { data: string; bruto: number; estornos: number; total: number };
const series = [['bruto', 'Bruto'], ['estornos', 'Estornos'], ['total', 'Líquido']] as const;

export function ReportSparklines({ days, cutoff }: { days: ReceiptRow[]; cutoff?: string }) {
  // Exclude today's incomplete row. Do not bridge holes, add days or draw
  // separate scales that would exaggerate the magnitude of refunds.
  if (!cutoff) return null;
  const rows = days.filter(row => row.data < cutoff.slice(0, 10)).slice(-14);
  if (rows.length < 14 || rows.some((row, i) =>
    Date.parse(row.data) !== Date.parse(rows[0].data) + i * DAY ||
    series.some(([key]) => !Number.isFinite(row[key]))
  )) return null;
  const values = rows.flatMap(row => series.map(([key]) => row[key]));
  const low = Math.min(0, ...values);
  const high = Math.max(0, ...values);
  if (low === high) return null;
  const y = (n: number) => 30 - (n - low) / (high - low) * 28;
  return <figure className="space-y-1.5 text-xs text-koma-secondary tabular-nums">
    <figcaption>14 dias completos · {reportPeriodLabel(rows[0].data, rows[13].data)} · Escala diária de {todayMoney(low)} a {todayMoney(high)} · Totais à direita</figcaption>
    <div className="grid grid-cols-[4rem_1fr_auto] items-center gap-2">
    {series.map(([key, name]) => (
      <div key={key} className="contents">
        <span>{name}</span>
        <svg className="h-8 w-full text-koma-foreground" viewBox="0 0 156 32" preserveAspectRatio="none"
          role="img" aria-label={name + ' por dia, em reais. ' + rows.map(row => todayMoney(row[key])).join(', ')}>
          <path d={`M0 ${y(0)}H156`} stroke="currentColor" opacity=".45" vectorEffect="non-scaling-stroke"/>
          <polyline fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke"
            points={rows.map((row, i) => i * 12 + ',' + y(row[key])).join(' ')} />
        </svg>
        <strong className="text-right text-koma-foreground">{todayMoney(rows.reduce((sum, row) => sum + row[key], 0))}</strong>
      </div>
    ))}
    </div>
  </figure>;
}
