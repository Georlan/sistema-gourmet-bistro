import { useEffect, useRef, useState } from 'react';
import type { DeliveryAddressDraft } from '../../domain/deliveryAddress';
import { suggestFromPosition, type LocationSuggestion } from '../../integrations/postalCode/locationSuggestion';

type Props = {
  value: DeliveryAddressDraft;
  onChange: (next: DeliveryAddressDraft) => void;
};

const manual = 'Preencha o endereço manualmente.';
const button = 'min-h-11 rounded-xl border border-[var(--km-line)] px-3 text-sm font-semibold text-[var(--km-ink)] focus-visible:outline-2 focus-visible:outline-[var(--km-focus)]';

export default function LocationSuggestionButton({ value, onChange }: Props) {
  const [message, setMessage] = useState('');
  const [suggestion, setSuggestion] = useState<LocationSuggestion | null>(null);
  const [busy, setBusy] = useState(false);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => {
    setBusy(false);
    setMessage('');
    setSuggestion(null);
    return () => pending.current?.abort();
  }, [value]);

  const locate = () => {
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
      setMessage(text);
      setSuggestion(area);
    };
    const timer = window.setTimeout(() => finish(`A consulta demorou. ${manual}`), 10_000);
    signal.addEventListener('abort', () => window.clearTimeout(timer), { once: true });
    setSuggestion(null);
    setBusy(true);
    setMessage('Consultando localização…');
    try {
      navigator.geolocation.getCurrentPosition(async position => {
        try {
          const area = await suggestFromPosition(position, signal);
          if (area) finish('Confira a região e informe rua e número.', area);
          else finish(`Localização incerta. ${manual}`);
        } catch {
          finish(`Não foi possível consultar a região. ${manual}`);
        }
      }, error => finish(error.code === 1 ? `Permissão negada. ${manual}` : `Localização indisponível. ${manual}`),
      { maximumAge: 0, timeout: 6_000, enableHighAccuracy: true });
    } catch {
      finish(`Localização indisponível. ${manual}`);
    }
  };

  return (
    <div className="space-y-1.5 text-xs leading-relaxed text-[var(--km-muted)]">
      <button type="button" className={button} onClick={locate} disabled={busy} aria-describedby="location-sharing">
        Usar minha localização
      </button>
      <p id="location-sharing">
        Ao tocar, você compartilha sua posição aproximada e IP com a BigDataCloud para sugerir a região.
      </p>
      <p role="status">{message}</p>
      {suggestion && (
        <button type="button" className={button} onClick={() => onChange({
          ...value, ...suggestion, area_id: undefined, latitude: null, longitude: null,
        })}>
          Confirmar {[suggestion.bairro, suggestion.cidade, suggestion.uf].filter(Boolean).join(' · ')}
        </button>
      )}
    </div>
  );
}
