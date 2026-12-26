import { lazy, Suspense, useState, type ChangeEvent } from 'react';
import {
  type DeliveryAddressDraft,
  formatCepInput,
  updateDeliveryAddressGeographicField,
} from '../../domain/deliveryAddress';
import PostalCodeLookupStatus from './PostalCodeLookupStatus';

const LocationSuggestionButton = lazy(() => import('./LocationSuggestionButton')
  .catch(() => ({ default: () => <p role="status">Use o endereço manual. A localização está indisponível.</p> })));

type NeighborhoodOption = {
  value: string;
  label?: string;
};

type DeliveryAddressFieldsProps = {
  value: DeliveryAddressDraft;
  onChange: (value: DeliveryAddressDraft) => void;
  neighborhoodOptions?: NeighborhoodOption[];
  compact?: boolean;
  legacyHint?: string | null;
  idPrefix?: string;
  hideBairroField?: boolean;
  publicCheckout?: boolean;
  requireCity?: boolean;
};

const fold = (text: string) => text.trim().toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '');

const updateField = (
  current: DeliveryAddressDraft,
  field: keyof DeliveryAddressDraft,
  event: ChangeEvent<HTMLInputElement | HTMLSelectElement>,
): DeliveryAddressDraft => ({
  ...current,
  [field]: event.target.value,
});

export default function DeliveryAddressFields({
  value,
  onChange,
  neighborhoodOptions = [],
  compact = false,
  legacyHint,
  idPrefix = 'delivery-address',
  hideBairroField = false,
  publicCheckout = false,
  requireCity = false,
}: DeliveryAddressFieldsProps) {
  const [cepExpanded, setCepExpanded] = useState(() => !publicCheckout || Boolean(value.cep.trim()));
  const inputClass = compact
    ? 'w-full rounded-lg border border-koma-border bg-koma-input px-2 py-1.5 text-sm text-koma-foreground outline-none focus:border-emerald-500'
    : 'h-12 w-full rounded-xl border border-koma-border bg-koma-card px-3 text-base text-koma-foreground outline-none transition placeholder:text-koma-subtle focus:border-emerald-500';
  const labelClass = compact
    ? 'mb-1 block text-xs font-bold uppercase tracking-wider text-koma-subtle'
    : 'mb-1.5 block text-xs font-semibold text-koma-foreground';

  const bairroQuery = fold(value.bairro);
  const filteredNeighborhoods = bairroQuery
    ? neighborhoodOptions.filter((opt) => fold(opt.label || opt.value).includes(bairroQuery))
    : neighborhoodOptions;

  const cepBlock = (
    <label className="block">
      <span className={labelClass}>CEP <span className="font-normal opacity-70">(opcional)</span></span>
      <input
        id={`${idPrefix}-cep`}
        inputMode="numeric"
        autoComplete="postal-code"
        placeholder="00000-000"
        maxLength={9}
        value={formatCepInput(value.cep)}
        onChange={(event) => onChange(updateDeliveryAddressGeographicField(value, 'cep', event.target.value))}
        className={inputClass}
      />
      <PostalCodeLookupStatus value={value} onChange={onChange} compact={compact} />
    </label>
  );

  return (
    <div className={compact ? 'space-y-2' : 'space-y-3'} data-delivery-address-source="universal">
      {legacyHint && (
        <div className={compact
          ? 'rounded-lg border border-koma-warning-border bg-koma-warning-bg px-2 py-1.5 text-xs leading-relaxed text-koma-warning-text'
          : 'rounded-xl border border-koma-warning-border bg-koma-warning-bg px-3 py-2.5 text-[10px] leading-relaxed text-koma-warning-text'}>
          Endereço salvo anteriormente: {legacyHint}. Confirme os campos abaixo para este pedido.
        </div>
      )}

      {publicCheckout && (
        <Suspense fallback={<div className="min-h-14" aria-hidden="true" />}>
          <LocationSuggestionButton value={value} onChange={onChange} />
        </Suspense>
      )}

      {!publicCheckout && cepBlock}

      {!hideBairroField && (
        <div className="space-y-1.5">
          <label className="block">
            <span className={labelClass}>Bairro <span className="font-normal opacity-70">(opcional)</span></span>
            <input
              id={`${idPrefix}-bairro`}
              list={`${idPrefix}-bairro-options`}
              autoComplete="address-level3"
              placeholder={neighborhoodOptions.length > 0 ? 'Digite ou selecione o bairro' : 'Ex.: Centro'}
              value={value.bairro}
              onChange={(event) => onChange(updateDeliveryAddressGeographicField(value, 'bairro', event.target.value))}
              className={inputClass}
            />
            {neighborhoodOptions.length > 0 && (
              <datalist id={`${idPrefix}-bairro-options`}>
                {neighborhoodOptions.map((option) => (
                  <option key={option.value} value={option.value}>
                    {option.label || option.value}
                  </option>
                ))}
              </datalist>
            )}
          </label>
          {filteredNeighborhoods.length > 0 && (
            <div className={compact ? 'flex max-h-28 flex-wrap gap-1 overflow-y-auto pt-0.5' : 'flex max-h-32 flex-wrap gap-1.5 overflow-y-auto pt-0.5'}>
              {filteredNeighborhoods.map((option) => {
                const isSelected = fold(value.bairro) === fold(option.value);
                return (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => onChange(updateDeliveryAddressGeographicField(value, 'bairro', option.value))}
                    className={`inline-flex min-h-9 items-center rounded-xl border px-2.5 py-1 text-xs font-medium transition cursor-pointer ${
                      isSelected
                        ? 'border-koma-success-border bg-koma-success-bg text-koma-success-text font-bold'
                        : 'border-koma-border bg-koma-panel text-koma-muted hover:border-koma-border-strong hover:text-koma-foreground'
                    }`}
                  >
                    {option.label || option.value}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}

      <div className="grid grid-cols-[minmax(0,1fr)_92px] gap-2">
        <label>
          <span className={labelClass}>Logradouro</span>
          <input
            id={`${idPrefix}-logradouro`}
            autoComplete="address-line1"
            placeholder="Rua, avenida..."
            value={value.logradouro}
            onChange={(event) => onChange(updateDeliveryAddressGeographicField(value, 'logradouro', event.target.value))}
            className={inputClass}
            required
          />
        </label>
        <label>
          <span className={labelClass}>Número</span>
          <input
            id={`${idPrefix}-numero`}
            inputMode="numeric"
            autoComplete="address-line2"
            placeholder="123"
            value={value.numero}
            onChange={(event) => onChange(updateDeliveryAddressGeographicField(value, 'numero', event.target.value))}
            className={inputClass}
            required
          />
        </label>
      </div>

      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        <label className="block">
          <span className={labelClass}>Complemento <span className="font-normal opacity-70">(opcional)</span></span>
          <input
            id={`${idPrefix}-complemento`}
            placeholder="Apto, bloco, sala..."
            value={value.complemento}
            onChange={(event) => onChange(updateField(value, 'complemento', event))}
            className={inputClass}
          />
        </label>
        <label className="block">
          <span className={labelClass}>Referência <span className="font-normal opacity-70">(opcional)</span></span>
          <input
            id={`${idPrefix}-referencia`}
            placeholder="Perto da praça..."
            value={value.referencia}
            onChange={(event) => onChange(updateField(value, 'referencia', event))}
            className={inputClass}
          />
        </label>
      </div>

      {publicCheckout && requireCity && (
        <div className="grid grid-cols-[minmax(0,1fr)_100px] gap-2">
          <label>
            <span className={labelClass}>Cidade {!requireCity && <span className="font-normal opacity-70">(opcional)</span>}</span>
            <input id={`${idPrefix}-cidade`} autoComplete="address-level2" maxLength={100}
              value={value.cidade} required={requireCity} className={inputClass}
              onChange={event => onChange(updateDeliveryAddressGeographicField(value, 'cidade', event.target.value))}
            />
          </label>
          <label>
            <span className={labelClass}>UF {!requireCity && <span className="font-normal opacity-70">(opcional)</span>}</span>
            <input id={`${idPrefix}-uf`} autoComplete="address-level1" maxLength={2}
              value={value.uf} required={requireCity} className={inputClass} placeholder="CE"
              onChange={event => onChange(updateDeliveryAddressGeographicField(value, 'uf', event.target.value.toUpperCase()))}
            />
          </label>
        </div>
      )}

      {publicCheckout && (
        cepExpanded ? (
          cepBlock
        ) : (
          <button
            type="button"
            id={`${idPrefix}-toggle-cep`}
            onClick={() => setCepExpanded(true)}
            className="min-h-11 rounded-xl border border-dashed border-koma-border px-3 text-xs font-semibold text-koma-muted transition hover:text-koma-foreground cursor-pointer"
          >
            Tenho o CEP (preencher automaticamente)
          </button>
        )
      )}
    </div>
  );
}
