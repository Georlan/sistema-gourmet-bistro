// The marker changes which login UI is offered, never account eligibility.
const PILOT_BROWSER = '@koma:operator-browser-pilot-v1';
const PILOT_QUERY = 'koma_piloto_caixa';

type PilotStorage = Pick<Storage, 'getItem' | 'setItem'>;

export function isEnrolledOperatorBrowser(search: string, storage: PilotStorage): boolean {
  try {
    const entry = new URLSearchParams(search).getAll(PILOT_QUERY);
    if (entry.length === 1 && entry[0] === '1') {
      storage.setItem(PILOT_BROWSER, '1');
    }
    return storage.getItem(PILOT_BROWSER) === '1';
  } catch {
    return false;
  }
}
