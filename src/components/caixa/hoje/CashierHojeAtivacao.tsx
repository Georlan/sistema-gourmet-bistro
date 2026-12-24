import React from 'react';
import { ArrowRight, CheckCircle2, Circle } from 'lucide-react';
export type Activation = { catalogo: boolean; horarios: boolean; pagamento: boolean };

export function CashierHojeAtivacao({ data, onlineMenu, onNavigate }: { data: Activation; onlineMenu: boolean; onNavigate: (id: string) => void }) {
  const steps = [
    { label: 'Cadastrar os produtos', done: data.catalogo, action: 'cardapio_produtos' },
    ...(onlineMenu ? [
      { label: 'Configurar os horários', done: data.horarios, action: 'online_pedidos' },
      { label: 'Configurar recebimento', done: data.pagamento, action: 'online_pagamentos' },
      { label: 'Divulgar o link do cardápio', done: false, action: 'online_divulgacao' },
    ] : []),
  ];
  return <section aria-labelledby="hoje-activation-title" className="min-w-0 space-y-2">
    <h3 id="hoje-activation-title" className="text-lg font-bold text-koma-foreground">Prepare seu primeiro pedido</h3>
    <div className="rounded-lg border border-dashed border-koma-border bg-koma-panel">
      <p className="px-3 py-3 text-sm text-koma-secondary">Nenhum pedido real registrado ainda. Confira os próximos passos.</p>
      <ul className="divide-y divide-koma-border border-t border-koma-border">
        {steps.map(step => <li key={step.action}>
          <button type="button" onClick={() => onNavigate(step.action)} className="flex min-h-11 w-full items-center gap-2 px-3 py-2 text-left text-sm font-semibold text-koma-foreground hover:bg-koma-raised focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--koma-focus-ring)]">
            {step.done ? <CheckCircle2 size={18} className="shrink-0 text-emerald-700 dark:text-emerald-300" aria-label="Configurado" /> : <Circle size={18} className="shrink-0 text-koma-muted" aria-label="A conferir" />}
            <span className="min-w-0 flex-1">{step.label}</span><ArrowRight size={15} aria-hidden="true" />
          </button>
        </li>)}
      </ul>
    </div>
  </section>;
}
