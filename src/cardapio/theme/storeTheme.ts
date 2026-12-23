import { buildMenuThemeTokens, getContrastRatio, normalizeHexColor, type MenuThemeMode } from './komaMenuTheme';

export const titleFonts = {
  display: 'var(--koma-font-display, "Space Grotesk", sans-serif)',
  serif: 'Georgia, "Times New Roman", serif',
  inter: 'var(--koma-font-body, Inter, system-ui, sans-serif)',
};
export type StoreTheme = {
  fonte: keyof typeof titleFonts;
  raio: 8 | 16 | 24;
  capa: 'foto' | 'cor';
  entrega_minutos: number | null;
};

export function readStoreTheme(raw?: Partial<StoreTheme> | null): StoreTheme {
  const minutes = raw?.entrega_minutos;
  return {
    fonte: raw?.fonte === 'inter' || raw?.fonte === 'serif' ? raw.fonte : 'display',
    raio: raw?.raio === 8 || raw?.raio === 24 ? raw.raio : 16,
    capa: raw?.capa === 'cor' ? 'cor' : 'foto',
    entrega_minutos: minutes && Number.isInteger(minutes) && minutes >= 1 && minutes <= 720 ? minutes : null,
  };
}

export function storeTokens(primary: string, mode: MenuThemeMode, background?: string, theme?: StoreTheme) {
  const base = buildMenuThemeTokens(primary, mode);
  const style = readStoreTheme(theme);
  const vars = { ...base.vars };
  vars['--km-radius'] = style.raio + 'px';
  vars['--km-title-font'] = titleFonts[style.fonte];
  // Keep the cached palette immutable. Blend incompatible backgrounds toward the
  // current mode until both body and secondary text meet AA.
  if (background) {
    const requested = normalizeHexColor(background);
    const fallback = vars['--km-page'];
    for (let weight = 20; weight > 0; weight--) {
      const mixed = '#' + [1, 3, 5].map(start => {
        const from = parseInt(fallback.slice(start, start + 2), 16);
        const to = parseInt(requested.slice(start, start + 2), 16);
        return Math.round(from + (to - from) * weight / 20).toString(16).padStart(2, '0');
      }).join('');
      if (['ink', 'ink-2', 'muted', 'accent-text'].every(key => getContrastRatio(vars['--km-' + key], mixed) >= 4.5)) {
        vars['--km-page'] = mixed;
        break;
      }
    }
  }
  const accent = vars['--km-accent'];
  if (getContrastRatio(accent, vars['--km-on-accent']) < 4.5) {
    vars['--km-on-accent'] = getContrastRatio(accent, '#000000') >= 4.5 ? '#000000' : '#ffffff';
  }
  if (getContrastRatio(vars['--km-accent-hover'], vars['--km-on-accent']) < 4.5) vars['--km-accent-hover'] = accent;
  return { ...base, vars };
}
