import { useEffect, useRef, useState } from 'react';
import { MapPin, X } from 'lucide-react';
import type { DeliveryAddressDraft } from '../../domain/deliveryAddress';
import { suggestFromPosition, type LocationSuggestion } from '../../integrations/postalCode/locationSuggestion';

type Props = {
  value: DeliveryAddressDraft;
  onChange: (next: DeliveryAddressDraft) => void;
};

const manual = 'Preencha o endereço manualmente.';

export default function LocationSuggestionButton({ value, onChange }: Props) {
  const [message, setMessage] = useState('');
  const [suggestion, setSuggestion] = useState<LocationSuggestion | null>(null);
  const [appliedLabel, setAppliedLabel] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);
  const lastAppliedKey = useRef('');

  useEffect(() => {
    const currentKey = `${value.bairro}|${value.cidade}|${value.uf}|${value.cep}`;
    if (currentKey !== lastAppliedKey.current) {
      pending.current?.abort();
      setBusy(false);
      setSuggestion(null);
      if (appliedLabel) setAppliedLabel('');
    }
    return () => pending.current?.abort();
  }, [value, appliedLabel]);

  const applySuggestion = (area: LocationSuggestion, forceReplace: boolean) => {
    const label = area.bairro || area.cidade;
    const nextBairro = forceReplace || !value.bairro.trim() ? (area.bairro || value.bairro) : value.bairro;
    const nextCidade = forceReplace || !value.cidade.trim() ? (area.cidade || value.cidade) : value.cidade;
    const nextUf = forceReplace || !value.uf.trim() ? (area.uf || value.uf) : value.uf;
    lastAppliedKey.current = `${nextBairro}|${nextCidade}|${nextUf}|${value.cep}`;
    onChange({
      ...value,
      bairro: nextBairro,
      logradouro: forceReplace || !value.logradouro.trim() ? (area.logradouro || value.logradouro) : value.logradouro,
      cidade: nextCidade,
      uf: nextUf,
      area_id: undefined,
      latitude: null,
      longitude: null,
    });
    setAppliedLabel(label);
    setSuggestion(null);
    setMessage(area.logradouro ? 'Sugestão aplicada. Confira o número antes de continuar.' : 'Região aplicada. Informe rua e número.');
  };

  const locate = () => {
    if (appliedLabel && !busy) {
      setAppliedLabel('');
      setSuggestion(null);
      setMessage('');
      return;
    }
    if (!window.isSecureContext || window.location.protocol !== 'https:' || !navigator.geolocation) {
      setMessage(`Localização indisponível. ${manual}`);
      return;
    }
    pending.current?.abort();
    const controller = new AbortController();
    pending.current = controller;
    const { signal } = controller;
    const finish = (text: string, area: LocationSuggestion | null = null) => {
      if (signal.aborted) return;
      controller.abort();
      setBusy(false);
      if (area) {
        setSuggestion(area);
        setMessage('Confira a região sugerida e toque para confirmar.');
      } else {
        setMessage(text);
        setSuggestion(null);
      }
    };
    const timer = window.setTimeout(() => finish(`A consulta demorou. ${manual}`), 10_000);
    signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    setSuggestion(null);
    setBusy(true);
    setMessage('Localizando…');
    try {
      navigator.geolocation.getCurrentPosition(async position => {
        try {
          const area = await suggestFromPosition(position, signal);
          if (area) finish('', area);
          else finish(`Localização incerta. ${manual}`);
        } catch {
          finish(`Não foi possível consultar a região. ${manual}`);
        }
      }, error => finish(error.code === 1 ? `Permissão negada. ${manual}` : `Localização indisponível. ${manual}`),
      { maximumAge: 30_000, timeout: 6_000, enableHighAccuracy: true });
    } catch {
      finish(`Localização indisponível. ${manual}`);
    }
  };

  const chipActive = Boolean(appliedLabel);

  return (
    <div className="space-y-1.5 text-xs text-[var(--km-muted)]">
      <div className="flex items-center justify-between gap-2">
        <span className="text-xs font-extrabold uppercase tracking-wider text-[var(--km-ink-2)]">
          Endereço de entrega
        </span>
        <button
          type="button"
          onClick={locate}
          disabled={busy}
          aria-pressed={chipActive}
          aria-label={chipActive ? `${appliedLabel} detectado, trocar para manual` : 'Usar minha localização'}
          className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-bold transition active:scale-[0.97] cursor-pointer focus-visible:outline-2 focus-visible:outline-[var(--km-focus)] ${
            chipActive
              ? 'border-[var(--km-accent)] bg-[var(--km-accent-soft)] text-[var(--km-accent-text)]'
              : 'border-[var(--km-line)] bg-[var(--km-raised)] text-[var(--km-ink)] hover:border-[var(--km-accent-border)]'
          }`}
        >
          <MapPin className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
          <span>{busy ? 'Localizando…' : chipActive ? `${appliedLabel} · trocar` : 'Usar localização'}</span>
          {chipActive && <X className="h-3 w-3 shrink-0 opacity-75" aria-hidden="true" />}
        </button>
      </div>
      <p className="text-[11px] leading-snug text-[var(--km-muted)]">
        Usa sua posição aproximada só para sugerir o endereço.
      </p>
      {message && <p role="status" className="text-[11px] font-medium text-[var(--km-ink-2)]">{message}</p>}
      {suggestion && (
        <button
          type="button"
          onClick={() => applySuggestion(suggestion, true)}
          className="min-h-11 w-full rounded-xl border border-[var(--km-accent-border)] bg-[var(--km-accent-soft)] px-3 py-2 text-left text-xs font-bold text-[var(--km-accent-text)] transition active:scale-[0.98] cursor-pointer"
        >
          Confirmar {[suggestion.logradouro, suggestion.bairro, suggestion.cidade, suggestion.uf].filter(Boolean).join(' · ')}
        </button>
      )}
    </div>
  );
}
