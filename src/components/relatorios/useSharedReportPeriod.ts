import { useCallback, useState } from 'react';
import { reportShortcut, validReportPeriod, type ReportPeriod } from '../../domain/reportPeriod';
export type { ReportPeriod } from '../../domain/reportPeriod';

const STORAGE_KEY = 'koma_reports_period';

function defaultPeriod(): ReportPeriod { return reportShortcut(30); }

function initialPeriod(): ReportPeriod {
  if (typeof window === 'undefined') return defaultPeriod();
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(STORAGE_KEY) || 'null');
    if (validReportPeriod(stored)) return stored;
  } catch {
    // A preferência é apenas um atalho; um valor inválido volta ao padrão.
  }
  return defaultPeriod();
}

export function persistSharedReportPeriod(inicio: string, fim: string): void {
  const next = { inicio, fim };
  if (typeof window === 'undefined' || !validReportPeriod(next)) return;
  try { window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(next)); } catch { /* Preferência não bloqueia navegação. */ }
}

/** Mantém o mesmo período ao alternar entre as abas de Relatórios. */
export function useSharedReportPeriod() {
  const [period, setPeriod] = useState<ReportPeriod>(initialPeriod);

  const applyPeriod = useCallback((inicio: string, fim: string) => {
    const next = { inicio, fim };
    if (!validReportPeriod(next)) return;
    setPeriod(next);
    persistSharedReportPeriod(inicio, fim);
  }, []);

  return {
    dataInicio: period.inicio,
    dataFim: period.fim,
    applyPeriod,
  };
}

export type ReceiptFocus = { kind: 'origem' | 'pagamento'; id?: string };
const RECEIPT_FOCUS_KEY = 'koma_receipt_focus';
export function persistReceiptFocus(focus: ReceiptFocus) {
  try { window.sessionStorage.setItem(RECEIPT_FOCUS_KEY, JSON.stringify(focus)); } catch { /* navigation remains available */ }
}
export function readReceiptFocus(): ReceiptFocus | null {
  try {
    const value = JSON.parse(window.sessionStorage.getItem(RECEIPT_FOCUS_KEY) ?? 'null');
    return value && ['origem', 'pagamento'].includes(value.kind) && (value.id === undefined || typeof value.id === 'string') ? value : null;
  } catch { return null; }
}

export function clearReceiptFocus() {
  try { window.sessionStorage.removeItem(RECEIPT_FOCUS_KEY); } catch { /* optional preference */ }
}
