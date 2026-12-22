export type LocationSuggestion = {
  cidade: string;
  uf: string;
  bairro: string;
};

export function usablePosition(position: GeolocationPosition, now: number) {
  const { latitude, longitude, accuracy } = position.coords;
  const age = now - position.timestamp;
  return age >= 0 && age <= 30_000 && accuracy > 0 && accuracy <= 80
    && Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180
    && !(latitude === 0 && longitude === 0);
}

/** Somente o navegador, após autorização. Nunca consultar por IP ou enviar o endereço à API. */
export async function suggestFromPosition(
  position: GeolocationPosition, signal: AbortSignal, request = fetch,
): Promise<LocationSuggestion | null> {
  if (signal.aborted || !usablePosition(position, Date.now())) return null;
  const url = new URL('https://api.bigdatacloud.net/data/reverse-geocode-client');
  url.searchParams.set('latitude', position.coords.latitude.toFixed(3));
  url.searchParams.set('longitude', position.coords.longitude.toFixed(3));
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
