import { API_BASE_URL } from '../../config/api';

export type LocationSuggestion = {
  logradouro?: string;
  cidade: string;
  uf: string;
  bairro: string;
};

export function usablePosition(position: GeolocationPosition, now: number) {
  const { latitude, longitude, accuracy } = position.coords;
  const age = now - position.timestamp;
  // Precisão <= 500 m e idade <= 60 s cobrem GPS indoor/Wi-Fi sem aceitar posições obsoletas.
  return age >= 0 && age <= 60_000 && accuracy > 0 && accuracy <= 500
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    && !(latitude === 0 && longitude === 0);
}

async function fetchBackendGeo(lat: string, lon: string, signal: AbortSignal, request = fetch): Promise<LocationSuggestion | null> {
  if (!API_BASE_URL) return null;
  try {
    const url = new URL(`${API_BASE_URL}/api/cardapio-digital/localizacao`);
    url.searchParams.set('lat', lat);
    url.searchParams.set('lon', lon);
    const response = await request(url, { signal, credentials: 'omit', cache: 'no-store' });
    if (!response.ok || signal.aborted) return null;
    const data = await response.json();
    const cidade = typeof data?.cidade === 'string' ? data.cidade.trim() : '';
    const uf = typeof data?.uf === 'string' ? data.uf.trim().toUpperCase() : '';
    if (!cidade || cidade.length > 100 || uf.length !== 2) return null;
    const bairro = typeof data?.bairro === 'string' && data.bairro.trim() !== cidade ? data.bairro.trim().slice(0, 100) : '';
    const logradouro = typeof data?.logradouro === 'string' ? data.logradouro.trim().slice(0, 160) : '';
    return { ...(logradouro ? { logradouro } : {}), cidade, uf, bairro };
  } catch {
    return null;
  }
}

/** Somente após toque explícito do cliente. Usa backend KÔMA (evita bloqueio por adblocker) com fallback. */
export async function suggestFromPosition(
  position: GeolocationPosition, signal: AbortSignal, request = fetch,
): Promise<LocationSuggestion | null> {
  if (signal.aborted || !usablePosition(position, Date.now())) return null;
  const lat = position.coords.latitude.toFixed(3);
  const lon = position.coords.longitude.toFixed(3);

  const backendResult = await fetchBackendGeo(lat, lon, signal, request);
  if (backendResult || signal.aborted) return backendResult;

  const url = new URL('https://api.bigdatacloud.net/data/reverse-geocode-client');
  url.searchParams.set('latitude', lat);
  url.searchParams.set('longitude', lon);
  url.searchParams.set('localityLanguage', 'pt');
  const response = await request(url, {
    signal, credentials: 'omit', cache: 'no-store', referrerPolicy: 'no-referrer', redirect: 'error',
  });
  if (!response.ok || signal.aborted) return null;
  const data = await response.json();
  if (!data || data.countryCode !== 'BR' || /ip/i.test(data.lookupSource ?? '')) return null;
  const cidade = typeof data.city === 'string' ? data.city.trim() : '';
  const uf = /^BR-([A-Z]{2})$/.exec(data.principalSubdivisionCode)?.[1];
  if (!cidade || cidade.length > 100 || !uf) return null;
  const locality = typeof data.locality === 'string' ? data.locality.trim() : '';
  const bairro = locality !== cidade && locality.length <= 100 ? locality : '';
  return { cidade, uf, bairro };
}
