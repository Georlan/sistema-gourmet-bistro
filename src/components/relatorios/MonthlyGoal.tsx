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
const signedMoney = (value: number) => {
  const cents = Math.sign(value) * Math.round(Math.abs(value) * 100);
  return (cents > 0 ? '+' : cents < 0 ? '-' : '') + todayMoney(Math.abs(cents) / 100);
};
const hatch = 'repeating-linear-gradient(115deg,currentColor 0 1px,transparent 1px 4px)';
const shortDate = (iso: string) => iso.slice(8, 10) + '/' + iso.slice(5, 7);
const impactColor = (impact: number) => impact < 0 ? 'text-koma-danger-text' : impact > 0 ? 'text-koma-success-text' : 'text-koma-foreground';

function GoalBullet({ actual, target, expected, dailyPace, projection }: {
  actual: number; target: number; expected: number; dailyPace: number; projection: number | null;
}) {
  const min = Math.min(actual, projection ?? 0, 0);
  const max = Math.max(target, actual, projection ?? 0);
  const range = max - min;
  const nearPace = Math.max(min, expected - dailyPace);
  const position = (value: number) => (value - min) / range * 100;
  const segment = (a: number, b: number) => ({
    left: position(Math.min(a, b)) + '%', width: Math.abs(a - b) / range * 100 + '%',
  });
  const projected = projection === null ? '' : ', projeção linear ' + todayMoney(projection);
  return (
    <div role="img" className="relative h-6 rounded-sm border border-koma-border"
      aria-label={`Realizado ${todayMoney(actual)}, ritmo esperado ${todayMoney(expected)}, meta ${todayMoney(target)}${projected}`}>
      <span className="absolute inset-y-0 bg-koma-foreground opacity-20" style={segment(min, nearPace)}/>
      <span data-layer="near-pace" className="absolute inset-y-0 bg-koma-foreground opacity-10" style={segment(nearPace, expected)}/>
      <span className="absolute inset-y-0 bg-koma-foreground opacity-5" style={segment(expected, max)}/>
      <span data-layer="actual" className="absolute inset-y-1.5 bg-koma-foreground" style={segment(0, actual)}/>
      {projection !== null && <span data-layer="projection" className="absolute inset-y-1.5 text-koma-secondary"
        style={{ ...segment(actual, projection), backgroundImage: hatch }}/>}
      {min < 0 && <span className="absolute inset-y-0 border-l border-koma-foreground" style={{left: position(0) + '%'}}/>}
      <span data-layer="pace" className="absolute -inset-y-px border-l-2 border-dashed border-koma-foreground bg-koma-raised outline outline-1 outline-koma-raised"
        style={{left: position(expected) + '%'}}/>
      <span data-layer="goal" className="absolute -inset-y-px w-1.5 -translate-x-full border-2 border-koma-foreground bg-koma-raised"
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
  return <dl className="space-y-1.5 tabular-nums">
    {rows.map(row => (
      <div key={row.label} className="grid grid-cols-2 items-center gap-x-2 gap-y-1 @xl:grid-cols-[minmax(0,1fr)_25%_minmax(0,1fr)]">
        <dt className="text-koma-secondary">{row.label} <span className="inline-block max-w-full font-medium text-koma-foreground">{todayMoney(row.value)}</span></dt>
        <dd className={`contents ${impactColor(row.impact)}`}>
          <span aria-hidden="true" className="relative col-span-full row-start-2 h-2 bg-koma-raised @xl:col-span-1 @xl:row-auto">
            <span className="absolute inset-y-0 left-1/2 border-l border-koma-secondary" />
            <span className="absolute inset-y-px bg-current" style={{
              left: (50 + 50 * Math.min(0, row.difference / max)) + '%',
              width: 50 * Math.abs(row.difference / max) + '%',
            }}/>
          </span>
          <span className="text-right font-semibold">{signedMoney(row.difference)} · {row.percent === null ? 'N/A' : signedPct.format(row.percent) + '%'}</span>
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
  const bases = [{ label: 'Ritmo esperado até ' + clock, value: expected }];
  if (previous && Number.isFinite(previous.recebido)) {
    bases.push({ label: 'Mês anterior até ' + shortDate(previous.fim) + ' às ' + clock, value: previous.recebido });
  }
  const ticket = pedidos > 0 ? actual / pedidos : 0;
  // Eliminate floating-point noise before rounding up (e.g. 10.000000000000004).
  const accounts = ticket > 0 && remaining > 0 ? Math.ceil(Number((neededDaily / ticket).toPrecision(15))) : null;

  return <section aria-label="Ritmo da meta mensal" className="@container space-y-2 border-t border-koma-border p-3 text-xs tabular-nums [overflow-wrap:anywhere] text-koma-foreground">
    <div className="flex flex-wrap items-baseline justify-between gap-x-2">
      <strong className="text-sm">Meta de recebimentos · {todayMoney(target)}</strong>
      <span className="text-koma-secondary">Recebido <strong className="text-koma-foreground">{todayMoney(actual)}</strong> ({pct.format(actual / target * 100)}%) até {shortDate(cutoff)} às {clock}</span>
    </div>
    <GoalBullet actual={actual} expected={expected} dailyPace={target / pace.days} target={target} projection={projection}/>
    <Variances actual={actual} bases={bases}/>
    <div className="grid grid-cols-2 gap-2 border-t border-koma-border pt-2 @xl:grid-cols-3">
      <div><p className="text-koma-secondary">
        {projection !== null && <span aria-hidden="true" className="mr-1 inline-block h-2.5 w-4" style={{backgroundImage: hatch}}/>}
        Projeção linear</p>
        <strong className="text-sm">{projection === null ? `${activeDays} de 7 dias ativos` : todayMoney(projection)}</strong>
      </div>
      <div><p className="text-koma-secondary">Necessário por dia</p>
        <strong className="text-sm">{remaining === 0 ? 'Meta atingida' : todayMoney(neededDaily)}</strong>
      </div>
      {accounts !== null && <div className="col-span-2 flex flex-wrap items-baseline justify-between gap-x-3 @xl:col-span-1 @xl:block">
        <p className="text-koma-secondary">Ticket do mês de {todayMoney(ticket)}</p>
        <strong className="text-sm">{accounts.toLocaleString('pt-BR')} {accounts === 1 ? 'conta' : 'contas'} por dia</strong>
      </div>}
    </div>
    {scenarios && remaining > 0 && <p>Com o ritmo típico de cada dia da semana, {scenarios.typical >= remaining
      ? 'a meta seria atingida' : `faltariam ${todayMoney(remaining - scenarios.typical)}`}. Cenários de fechamento de {todayMoney(actual + scenarios.low)} a {todayMoney(actual + scenarios.high)}.</p>}
    <details className="text-koma-secondary">
      <summary className="min-h-6 cursor-pointer py-1 focus-visible:outline-2 focus-visible:outline-[var(--koma-focus-ring)]">
        Como ler a meta{projection !== null ? ' e a estimativa hachurada' : ''}
      </summary>
      <p>A barra sólida mostra o recebido, a linha tracejada marca o ritmo pelo calendário e o contorno indica a meta. Um dia de ritmo equivale a {todayMoney(target / pace.days)}. Da esquerda para a direita, as faixas indicam atraso acima de um dia, atraso de até um dia e resultado no ritmo ou acima.</p>
      <p className="mt-1">Os desvios partem do centro, com a mesma escala em reais. N/A indica base nula ou negativa.</p>
      <p className="mt-1">{remaining > 0 && <>Faltam {todayMoney(remaining)}. A média necessária inclui a fração restante de hoje. </>}
        {accounts !== null && <>Dividimos o valor necessário por dia pelo ticket médio exato do mês. Arredondamos para cima o número de contas. </>}
        A projeção mantém o ritmo em dias corridos após sete dias completos com atividade no mês. Feriados, fechamentos e horários podem mudar o resultado.</p>
      {remaining > 0 && <p className="mt-1">{scenarios
        ? 'Os cenários somam os quartis e a mediana de cada dia da semana nas últimas oito semanas, com hoje proporcional ao tempo restante. A faixa é descritiva, sem probabilidade atribuída.'
        : 'Para comparar os dias da semana, precisamos de oito semanas com atividade comprovada nas datas comparáveis e sete dias ativos neste mês.'}</p>}
    </details>
  </section>;
}
