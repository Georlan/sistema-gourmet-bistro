import React, { useState } from 'react';
import { buildIfoodAssistedExistingPayload, formatCnpj, validateIfoodAssistedExistingForm,
  type IfoodAssistedExistingForm, type IfoodOnboardingOperatorItem } from '../domain/ifoodOnboarding';
import { superAdminErrorMessage, superAdminFetch } from './superAdminApi';
import type { Tenant } from './superAdminTypes';

const EMPTY_FORM: IfoodAssistedExistingForm = {
  restaurantId: '', cnpj: '', merchantId: '', merchantName: '', evidence: '', ownerAuthorized: false,
};
const inputClass = 'min-h-11 w-full rounded-lg border border-koma-border bg-koma-card px-3 py-2 text-sm text-koma-foreground';

export function SuperAdminIfoodPrepareExisting({ tenants, disabled, onCancel, onPrepared }: {
  tenants: Tenant[];
  disabled: boolean;
  onCancel: () => void;
  onPrepared: (row: IfoodOnboardingOperatorItem) => void;
}) {
  const [form, setForm] = useState(EMPTY_FORM);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const candidates = tenants.filter(t => !['1', '6'].includes(String(t.id)));
  const selected = candidates.some(t => String(t.id) === form.restaurantId);
  const canSubmit = !disabled && !busy && selected && !validateIfoodAssistedExistingForm(form);
  const change = (patch: Partial<IfoodAssistedExistingForm>) => {
    setError(null);
    setForm(previous => ({ ...previous, ...patch }));
  };
  const save = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!canSubmit) return;
    setBusy(true);
    setError(null);
    try {
      const response = await superAdminFetch('/api/super-admin/ifood-onboarding/existing', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(buildIfoodAssistedExistingPayload(form)),
      });
      const row = await response.json() as IfoodOnboardingOperatorItem;
      if (!row.id || String(row.restaurante_id) !== form.restaurantId || row.source !== 'existing') {
        throw new Error('Resposta não confere com o restaurante selecionado. Atualize a fila antes de repetir.');
      }
      onPrepared(row);
    } catch (failure) {
      setError(superAdminErrorMessage(failure));
    } finally {
      setBusy(false);
    }
  };
  return (
    <form aria-label="Preparar restaurante existente" onSubmit={save}
      onKeyDown={event => { if (!busy && event.key === 'Escape') onCancel(); }}
      className="space-y-4 rounded-lg border border-koma-border bg-koma-panel p-4">
      <div>
        <h3 className="font-semibold text-koma-foreground">Preparar restaurante existente</h3>
        <p className="mt-1 text-sm text-koma-secondary">Reutiliza a loja KÔMA. Não inicia trial, cobrança, vínculo ativo nem recebimento de pedidos.</p>
      </div>
      {error && <p role="alert" className="text-sm text-koma-foreground">{error}</p>}
      <div className="grid gap-3 sm:grid-cols-2">
        <label className="block space-y-1 text-sm font-medium text-koma-foreground">
          Restaurante KÔMA
          <select autoFocus className={inputClass} value={form.restaurantId} disabled={busy || disabled}
            onChange={event => change({ restaurantId: event.target.value, cnpj: '', merchantId: '', merchantName: '', evidence: '', ownerAuthorized: false })}>
            <option value="">Selecione a loja cadastrada</option>
            {candidates.map(tenant => <option key={tenant.id} value={tenant.id}>{tenant.name} · #{tenant.id}</option>)}
          </select>
        </label>
        <label className="block space-y-1 text-sm font-medium text-koma-foreground">
          CNPJ da unidade
          <input className={inputClass} inputMode="numeric" value={form.cnpj}
            disabled={busy} onChange={event => change({ cnpj: formatCnpj(event.target.value) })} />
        </label>
        <label className="block space-y-1 text-sm font-medium text-koma-foreground">
          ID da unidade iFood
          <input className={inputClass} maxLength={36} value={form.merchantId}
            disabled={busy} onChange={event => change({ merchantId: event.target.value })} />
        </label>
        <label className="block space-y-1 text-sm font-medium text-koma-foreground">
          Nome no iFood (opcional)
          <input className={inputClass} maxLength={160} value={form.merchantName}
            disabled={busy} onChange={event => change({ merchantName: event.target.value })} />
        </label>
      </div>
      <p className="text-xs text-koma-muted">Confira o CNPJ e o ID no Portal do Parceiro. A aprovação da unidade continua no iFood.</p>
      <label className="block space-y-1 text-sm font-medium text-koma-foreground">
        Evidência da autorização
        <textarea className={inputClass} rows={2} maxLength={2000} value={form.evidence}
          disabled={busy} placeholder="Quem autorizou, quando e o escopo (sem senhas ou tokens)"
          onChange={event => change({ evidence: event.target.value })} />
      </label>
      <label className="flex min-h-11 items-center gap-2 text-sm text-koma-foreground">
        <input type="checkbox" checked={form.ownerAuthorized} disabled={busy}
          onChange={event => change({ ownerAuthorized: event.target.checked })} />
        O responsável autorizou esta preparação.
      </label>
      <div className="flex flex-wrap gap-2">
        <button type="submit" disabled={!canSubmit}
          className="min-h-11 rounded-lg bg-[var(--koma-action-bg)] px-4 py-2 text-sm font-semibold text-[var(--koma-action-text)] disabled:opacity-50">
          {busy ? 'Salvando…' : 'Salvar preparação'}
        </button>
        <button type="button" disabled={busy} onClick={onCancel}
          className="min-h-11 rounded-lg border border-koma-border px-4 text-sm text-koma-secondary">Cancelar</button>
      </div>
    </form>
  );
}
