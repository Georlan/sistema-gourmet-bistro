import React, { useEffect, useRef, useState } from 'react';
import { Calendar as CalendarIcon, Clock, X } from 'lucide-react';
import {
  PERIOD_PRESETS,
  computeClientComparisonRange,
  formatFullDate,
  resolvePresetPeriod,
  type PanoramaPeriodQuery,
  type PeriodPresetId,
} from './inicioAnalyticsModel';

interface Props {
  open: boolean;
  todayIso: string;
  historyStart?: string;
  current: PanoramaPeriodQuery;
  onCancel: () => void;
  onApply: (next: PanoramaPeriodQuery) => void;
}

/** Modal de período governando toda a tela Início: atalhos nomeados, calendário, hora início/fim, resumo antes de aplicar e Cancelar seguro. */
export function CashierHojePeriodModal({ open, todayIso, historyStart, current, onCancel, onApply }: Props) {
  const [draft, setDraft] = useState<PanoramaPeriodQuery>(current);
  const dialogRef = useRef<HTMLDivElement>(null);
  const cancelRef = useRef(onCancel);
  cancelRef.current = onCancel;

  useEffect(() => {
    if (open) setDraft(current);
  }, [open, current]);

  useEffect(() => {
    if (!open) return;
    const trigger = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialogRef.current?.querySelector<HTMLButtonElement>('button')?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') cancelRef.current();
      if (e.key === 'Tab') {
        const targets = dialogRef.current?.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]');
        const first = targets?.[0], last = targets?.[targets.length - 1];
        if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last?.focus(); }
        else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first?.focus(); }
      }
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); trigger?.focus(); };
  }, [open]);

  if (!open) return null;

  const isFuture = draft.fim > todayIso || draft.inicio > todayIso;
  const isInvertedDate = Boolean(draft.inicio && draft.fim && draft.inicio > draft.fim);
  const isInvertedTime = draft.horaInicio > draft.horaFim;
  const isValid = Boolean(draft.inicio && draft.fim && !isFuture && !isInvertedDate && !isInvertedTime);
  const compPreview = isValid ? computeClientComparisonRange(draft.inicio, draft.fim, todayIso) : null;

  const pickPreset = (presetId: Exclude<PeriodPresetId, 'personalizado'>) => {
    const resolved = resolvePresetPeriod(presetId, todayIso, historyStart);
    setDraft({ ...resolved, horaInicio: draft.horaInicio, horaFim: draft.horaFim });
  };

  return (
    <div
      className="koma-hoje__modal-backdrop"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel();
      }}
    >
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby="inicio-period-modal-title"
        className="koma-hoje__modal"
      >
        <div className="koma-hoje__modal-head">
          <div className="koma-hoje__modal-title-wrap">
            <CalendarIcon size={16} aria-hidden="true" />
            <h3 id="inicio-period-modal-title" className="koma-hoje__modal-title">
              Período da Início
            </h3>
          </div>
          <button
            type="button"
            className="koma-hoje__modal-close"
            aria-label="Fechar seleção de período"
            onClick={onCancel}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>

        <div className="koma-hoje__modal-presets" role="group" aria-label="Atalhos de período">
          {PERIOD_PRESETS.map((p) => {
            const active = draft.preset === p.id;
            return (
              <button
                key={p.id}
                type="button"
                aria-pressed={active}
                disabled={p.id === 'todo_periodo' && !historyStart}
                className={`koma-hoje__preset-btn${active ? ' is-active' : ''}`}
                onClick={() => pickPreset(p.id)}
              >
                {p.label}
              </button>
            );
          })}
        </div>

        <div className="koma-hoje__modal-fields">
          <label className="koma-hoje__field">
            <span>Data início</span>
            <input
              type="date"
              max={todayIso}
              value={draft.inicio}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, preset: 'personalizado', inicio: e.target.value }))
              }
            />
          </label>
          <label className="koma-hoje__field">
            <span>Data fim</span>
            <input
              type="date"
              min={draft.inicio || undefined}
              max={todayIso}
              value={draft.fim}
              onChange={(e) =>
                setDraft((prev) => ({ ...prev, preset: 'personalizado', fim: e.target.value }))
              }
            />
          </label>
          <label className="koma-hoje__field">
            <span>
              <Clock size={12} aria-hidden="true" /> Hora início
            </span>
            <input
              type="time"
              value={draft.horaInicio}
              onChange={(e) => setDraft((prev) => ({ ...prev, horaInicio: e.target.value || '00:00' }))}
            />
          </label>
          <label className="koma-hoje__field">
            <span>
              <Clock size={12} aria-hidden="true" /> Hora fim
            </span>
            <input
              type="time"
              value={draft.horaFim}
              onChange={(e) => setDraft((prev) => ({ ...prev, horaFim: e.target.value || '23:59' }))}
            />
          </label>
        </div>

        {isFuture && (
          <p role="alert" className="koma-hoje__modal-error">
            Períodos futuros não podem ser selecionados. O limite é hoje ({formatFullDate(todayIso)}).
          </p>
        )}
        {isInvertedDate && (
          <p role="alert" className="koma-hoje__modal-error">
            A data inicial deve ser anterior ou igual à data final.
          </p>
        )}
        {isInvertedTime && (
          <p role="alert" className="koma-hoje__modal-error">
            A hora inicial deve ser anterior ou igual à hora final.
          </p>
        )}

        {isValid && compPreview && (
          <div className="koma-hoje__modal-summary" aria-live="polite">
            <div>
              <strong>Intervalo:</strong> {formatFullDate(draft.inicio)}
              {draft.inicio !== draft.fim ? ` — ${formatFullDate(draft.fim)}` : ''} ({draft.horaInicio}–{draft.horaFim})
            </div>
            <div>
              <strong>Comparação justa:</strong> {compPreview.rotulo}
              {draft.fim === todayIso ? ' · Hoje parcial até agora' : ''}
            </div>
          </div>
        )}

        <div className="koma-hoje__modal-actions">
          <button type="button" className="koma-hoje__channel-btn" onClick={onCancel}>
            Cancelar
          </button>
          <button
            type="button"
            className="koma-hoje__primary koma-hoje__modal-apply"
            disabled={!isValid}
            onClick={() => isValid && onApply(draft)}
          >
            Aplicar período
          </button>
        </div>
      </div>
    </div>
  );
}
