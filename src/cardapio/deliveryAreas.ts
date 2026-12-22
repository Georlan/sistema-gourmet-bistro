import type { DeliveryAddressDraft, DeliveryAddressSnapshot } from '../domain/deliveryAddress';
import type { BairroTaxa } from './CardapioTypes';

const spelling = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase();
export const searchKey = (value = '') => spelling(value)
  .normalize('NFD').replace(/[\u0300-\u036f]/g, '');

export function areaLabel(area: BairroTaxa) {
  return area.cidade ? `${area.bairro} · ${area.cidade} – ${area.uf}` : area.bairro;
}

type Locality = Partial<Pick<DeliveryAddressDraft, 'cidade' | 'uf' | 'area_id'>>;

/** A taxa padrão só cabe se o nome não identifica uma área configurada. */
export function resolveDeliveryArea(rows: BairroTaxa[], bairro: string, locality: Locality = {}) {
  const name = searchKey(bairro);
  const cityRequired = rows.length > 0 && rows.every(row => row.cidade && row.uf);
  const localRows = cityRequired ? rows.filter(row => searchKey(row.cidade) === searchKey(locality.cidade)
    && searchKey(row.uf) === searchKey(locality.uf)) : rows;
  const candidates = name ? localRows.filter(row => searchKey(row.bairro) === name) : [];
  // Nas tabelas antigas, grafias que diferem apenas em acentos podem ter taxas diferentes.
  const matches = locality.area_id
    ? candidates.filter(row => row.areaId === locality.area_id)
    : candidates.length > 1 ? candidates.filter(row => spelling(row.bairro) === spelling(bairro)) : candidates;
  return {
    selected: matches.length === 1 ? matches[0] : null,
    needsConfirmation: (cityRequired && !localRows.length) || (matches.length !== 1 && (candidates.length > 0 || Boolean(locality.area_id))),
  };
}

export function withDeliveryArea(snapshot: DeliveryAddressSnapshot, area: BairroTaxa | null) {
  if (!area) return snapshot;
  return area.areaId
    ? { ...snapshot, bairro: area.bairro, area_id: area.areaId }
    : { ...snapshot, bairro: area.bairro };
}
