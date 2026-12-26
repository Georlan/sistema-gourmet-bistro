import { useCallback, useEffect, useState } from 'react';
import { reportShortcut, validReportPeriod, type ReportPeriod } from '../../domain/reportPeriod';
import { buildTenantScopedStorageKey, resolveActiveTenantId } from '../../utils/tenantStorageScope';
export type { ReportPeriod } from '../../domain/reportPeriod';

const STORAGE_KEY = 'koma_reports_period';

function defaultPeriod(): ReportPeriod { return reportShortcut(30); }

export function sharedReportPeriodStorageKey(tenantId?: number | null): string | null {
  return buildTenantScopedStorageKey(STORAGE_KEY, tenantId);
}

function initialPeriod(tenantId?: number | null): ReportPeriod {
  if (typeof window === 'undefined') return defaultPeriod();
  const scopedKey = sharedReportPeriodStorageKey(tenantId);
  if (!scopedKey) return defaultPeriod();
  try {
    const stored = JSON.parse(window.sessionStorage.getItem(scopedKey) || 'null');
    if (validReportPeriod(stored)) return stored;
  } catch {
    // A preferência é apenas um atalho; um valor inválido volta ao padrão.
  }
  return defaultPeriod();
}

export function readSharedReportPeriod(tenantId?: number | null): ReportPeriod {
  return initialPeriod(tenantId);
}

export function persistSharedReportPeriod(inicio: string, fim: string, tenantId?: number | null): void {
  const next = { inicio, fim };
  if (typeof window === 'undefined' || !validReportPeriod(next)) return;
  const scopedKey = sharedReportPeriodStorageKey(tenantId);
  if (!scopedKey) return;
  try { window.sessionStorage.setItem(scopedKey, JSON.stringify(next)); } catch { /* Preferência não bloqueia navegação. */ }
}

/** Mantém o mesmo período ao alternar entre as abas de Relatórios dentro do mesmo restaurante. */
export function useSharedReportPeriod(tenantId?: number | null) {
  const effectiveTenantId = resolveActiveTenantId(tenantId);
  const [period, setPeriod] = useState<ReportPeriod>(() => initialPeriod(effectiveTenantId));

  useEffect(() => {
    setPeriod(initialPeriod(effectiveTenantId));
  }, [effectiveTenantId]);

  const applyPeriod = useCallback((inicio: string, fim: string) => {
    const next = { inicio, fim };
    if (!validReportPeriod(next)) return;
    setPeriod(next);
    persistSharedReportPeriod(inicio, fim, effectiveTenantId);
  }, [effectiveTenantId]);

  return {
    dataInicio: period.inicio,
    dataFim: period.fim,
    applyPeriod,
  };
}

export type ReceiptFocus = { kind: 'origem' | 'pagamento'; id?: string };
const RECEIPT_FOCUS_KEY = 'koma_receipt_focus';

export function receiptFocusStorageKey(tenantId?: number | null): string | null {
  return buildTenantScopedStorageKey(RECEIPT_FOCUS_KEY, tenantId);
}

export function persistReceiptFocus(focus: ReceiptFocus, tenantId?: number | null) {
  const scopedKey = receiptFocusStorageKey(tenantId);
  if (!scopedKey || typeof window === 'undefined') return;
  try { window.sessionStorage.setItem(scopedKey, JSON.stringify(focus)); } catch { /* navigation remains available */ }
}
export function readReceiptFocus(tenantId?: number | null): ReceiptFocus | null {
  const scopedKey = receiptFocusStorageKey(tenantId);
  if (!scopedKey || typeof window === 'undefined') return null;
  try {
    const value = JSON.parse(window.sessionStorage.getItem(scopedKey) ?? 'null');
    return value && ['origem', 'pagamento'].includes(value.kind) && (value.id === undefined || typeof value.id === 'string') ? value : null;
  } catch { return null; }
}

export function clearReceiptFocus(tenantId?: number | null) {
  const scopedKey = receiptFocusStorageKey(tenantId);
  if (!scopedKey || typeof window === 'undefined') return;
  try { window.sessionStorage.removeItem(scopedKey); } catch { /* optional preference */ }
}
