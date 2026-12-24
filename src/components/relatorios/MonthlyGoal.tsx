import React from 'react';
import { todayMoney } from '../caixa/hoje/todayPresentation';
import { calendarGoalPace, economicVariance, type GoalDay } from './monthlyGoalPace';

type Month = {
  recebido: number;
  meta: { valor: number } | null;
  pedidos?: number;
  dias?: GoalDay[];
  historico?: GoalDay[];
};
type Previous = { recebido: number; fim: string };
const pct = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1 });
const signedPct = new Intl.NumberFormat('pt-BR', { maximumFractionDigits: 1, signDisplay: 'exceptZero' });
const amount = new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL', signDisplay: 'exceptZero' });
const shortDate = (iso: string) => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const impactColor = (impact: number) => impact < 0 ? 'text-koma-danger-text' : impact > 0 ? 'text-koma-success-text' : 'text-koma-foreground';

function GoalBullet({ actual, target, expected, projection }: {
  actual: number; target: number; expected: number; projection: number | null;
}) {
  const min = Math.min(actual, projection ?? 0, 0);
  const range = Math.max(target, actual, projection ?? 0) - min;
  const position = (value: number) => (value - min) / range * 100;
  const segment = (a: number, b: number) => ({
    left: position(Math.min(a, b)) + '%', width: Math.abs(a - b) / range * 100 + '%',
  });
  const projected = projection === null ? '' : ', projeção linear ' + todayMoney(projection);
  return (
    <div role="img" className="relative h-5 rounded-sm border border-koma-border bg-koma-raised"
      aria-label={`Realizado ${todayMoney(actual)}, ritmo esperado ${todayMoney(expected)}, meta ${todayMoney(target)}${projected}`}>
      {projection !== null && <span className="absolute inset-y-1 text-koma-secondary"
        style={{ ...segment(actual, projection), backgroundImage: 'repeating-linear-gradient(115deg,currentColor 0 1px,transparent 1px 4px)' }}/>}
      <span className={`absolute inset-y-1 bg-current ${impactColor(economicVariance(actual, expected).impact)}`} style={segment(0, actual)}/>
      {min < 0 && <span className="absolute inset-y-0 border-l border-koma-foreground" style={{left: position(0) + '%'}}/>}
      <span className="absolute -inset-y-px border-l-2 border-dashed border-koma-foreground outline outline-1 outline-koma-raised"
        style={{left: position(expected) + '%'}}/>
      <span className="absolute -inset-y-px -translate-x-full border-l-[3px] border-koma-foreground outline outline-1 outline-koma-raised"
        style={{left: position(target) + '%'}}/>
    </div>
  );
}

export function Variances({ actual, bases, kind = 'income' }: {
  actual: number;
  bases: { label: string; value: number }[];
  kind?: 'income' | 'cost';
}) {
  const rows = bases.map(base => ({ ...base, ...economicVariance(actual, base.value, kind) }));
  const max = Math.max(0.01, ...rows.map(row => Math.abs(row.difference)));
  return <dl className="space-y-1.5">
    {rows.map(row => (
      <div key={row.label} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-x-2 @xl:grid-cols-[1fr_25%_1fr]">
        <dt className="text-koma-secondary">{row.label} <span className="whitespace-nowrap">{todayMoney(row.value)}</span></dt>
        <dd className={`contents ${impactColor(row.impact)}`}>
          <span aria-hidden="true" className="relative col-span-full row-start-2 h-2 bg-koma-raised @xl:col-span-1 @xl:row-auto">
            <span className="absolute inset-y-0 left-1/2 border-l border-koma-secondary" />
            <span className="absolute inset-y-px bg-current" style={{
              left: (50 + 50 * Math.min(0, row.difference / max)) + '%',
              width: 50 * Math.abs(row.difference / max) + '%',
            }}/>
          </span>
          <span className="text-right font-semibold">{amount.format(row.difference)} · {row.percent === null ? 'N/A' : signedPct.format(row.percent) + '%'}</span>
        </dd>
      </div>
    ))}
  </dl>;
}

export function MonthlyGoal({ month, cutoff, previous }: {
  month: Month; cutoff?: string; previous?: Previous;
}) {
  const { recebido: actual, pedidos, meta } = month;
  const target = meta?.valor;
  if (!Number.isFinite(target) || target <= 0 || !Number.isFinite(actual)) return null;
  const pace = calendarGoalPace(cutoff, actual, target, month.historico ?? month.dias);
  // An older API may expose a daily average using whole days, without a cutoff.
  // Keep the trusted amounts, but never fall back to those incompatible rates.
  if (!pace) return <p className="text-sm text-koma-secondary">Recebido {todayMoney(actual)} de {todayMoney(target)}. Ritmo sem horário de referência.</p>;
  const { expected, activeDays, projection, neededDaily, remaining, scenarios } = pace;
  const clock = cutoff.slice(11, 16);
  const bases = [{ label: 'Ritmo até ' + clock, value: expected }];
  if (previous && Number.isFinite(previous.recebido)) {
    bases.push({ label: 'Até ' + shortDate(previous.fim) + ' às ' + clock, value: previous.recebido });
  }
  const ticket = pedidos > 0 ? actual / pedidos : 0;
  const accounts = ticket > 0 && remaining > 0 ? Math.ceil(neededDaily / ticket) : null;

  return <section aria-label="Ritmo da meta mensal" className="@container space-y-2 border-t border-koma-border px-3 py-3 text-xs tabular-nums text-koma-foreground">
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <strong>Meta de recebimentos · {todayMoney(target)}</strong>
      <span className="text-koma-secondary">{todayMoney(actual)} ({pct.format(actual / target * 100)}%) até {shortDate(cutoff)} às {clock}</span>
    </div>
    <GoalBullet actual={actual} expected={expected} target={target} projection={projection}/>
    <Variances actual={actual} bases={bases}/>
    <div className="grid grid-cols-2 gap-2 border-t border-koma-border pt-2 @xl:grid-cols-3">
      <div><p className="text-koma-secondary">Projeção linear</p>
        <strong>{projection === null ? `${activeDays} de 7 dias ativos` : todayMoney(projection)}</strong>
      </div>
      <div><p className="text-koma-secondary">Necessário por dia</p>
        <strong>{remaining === 0 ? 'Meta atingida' : todayMoney(neededDaily)}</strong>
      </div>
      {accounts !== null && <div className="col-span-2 flex flex-wrap gap-x-1 @xl:col-span-1 @xl:block">
        <p className="text-koma-secondary">Com ticket de {todayMoney(ticket)}</p>
        <strong>{accounts.toLocaleString('pt-BR')} {accounts === 1 ? 'conta' : 'contas'} por dia</strong>
      </div>}
    </div>
    {scenarios && remaining > 0 && <p>Com o ritmo típico de cada dia da semana, {scenarios.typical >= remaining
      ? 'a meta seria atingida' : `faltariam ${todayMoney(remaining - scenarios.typical)}`}. Cenários de fechamento de {todayMoney(actual + scenarios.low)} a {todayMoney(actual + scenarios.high)}.</p>}
    <details className="text-koma-secondary">
      <summary className="min-h-6 cursor-pointer py-1 focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">
        Como ler a meta{projection !== null ? ' e a estimativa hachurada' : ''}
      </summary>
      <p>O traço pontilhado marca o ritmo pelo calendário e o contínuo, a meta. Os desvios partem do centro, com a mesma escala em reais. N/A indica base nula ou negativa.</p>
      <p className="mt-1">Faltam {todayMoney(remaining)}. A média necessária inclui a fração restante de hoje. A projeção mantém o ritmo em dias corridos após sete dias completos com atividade no mês. Feriados, fechamentos e horários podem mudar o resultado.</p>
      {remaining > 0 && <p className="mt-1">{scenarios
        ? 'Os cenários somam os quartis e a mediana de cada dia da semana nas últimas oito semanas, com hoje proporcional ao tempo restante. A faixa é descritiva, sem probabilidade atribuída.'
        : 'Para comparar os dias da semana, precisamos de oito semanas com atividade comprovada nas datas comparáveis e sete dias ativos neste mês.'}</p>}
    </details>
  </section>;
}
