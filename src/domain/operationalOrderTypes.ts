/** Persisted global modalities. Legacy null means the old unrestricted model. */
export type OperationalOrderType = 'delivery' | 'retirada' | 'consumo_local';
export const OPERATIONAL_ORDER_TYPES: readonly OperationalOrderType[] = ['delivery', 'retirada', 'consumo_local'];
export function sanitizeOperationalOrderTypes(value: readonly string[]): OperationalOrderType[] {
  return OPERATIONAL_ORDER_TYPES.filter(type => value.includes(type));
}
export function isPresencialEnabled(value: unknown): boolean {
  return !Array.isArray(value) || value.includes('consumo_local');
}
export function chooseOperationalModel(value: readonly OperationalOrderType[], presencial: boolean): OperationalOrderType[] {
  const next = value.filter(type => type !== 'consumo_local');
  if (presencial) return [...next, 'consumo_local'];
  return next.length ? next : ['delivery', 'retirada'];
}
export function allowedPdvTypesFromGlobal(value: unknown): ('delivery'|'pickup'|'dine_in')[] {
  const types = Array.isArray(value) ? sanitizeOperationalOrderTypes(value) : OPERATIONAL_ORDER_TYPES;
  return types.map(type=>type==='retirada'?'pickup':type==='consumo_local'?'dine_in':'delivery');
}
