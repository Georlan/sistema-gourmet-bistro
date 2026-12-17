import { useId, useState } from 'react';
import { Check, ChevronDown, Palette, ShoppingBag } from 'lucide-react';
import { buildMenuThemeTokens, getContrastRatio } from '../../cardapio/theme/komaMenuTheme';

export const BRAND_COLOR_PRESETS = [
  { label: 'Verde KÔMA', hex: '#00b894' },
  { label: 'Menta', hex: '#34d399' },
  { label: 'Verde-sálvia', hex: '#6b9080' },
  { label: 'Verde-escuro', hex: '#15803d' },
  { label: 'Rosa-bebê', hex: '#f4a7c1' },
  { label: 'Rosa antigo', hex: '#c47c8e' },
  { label: 'Rosa vibrante', hex: '#ec4899' },
  { label: 'Lavanda', hex: '#c4b5fd' },
  { label: 'Lilás', hex: '#a855f7' },
  { label: 'Roxo', hex: '#7c3aed' },
  { label: 'Azul-claro', hex: '#38bdf8' },
  { label: 'Azul', hex: '#2563eb' },
  { label: 'Azul-petróleo', hex: '#0f766e' },
  { label: 'Coral', hex: '#fb7185' },
  { label: 'Terracota', hex: '#c26d4a' },
  { label: 'Laranja', hex: '#ea580c' },
  { label: 'Vermelho', hex: '#e11d48' },
  { label: 'Amarelo suave', hex: '#eab308' },
  { label: 'Grafite neutro', hex: '#475569' },
] as const;

export function normalizeConfigBrandColor(value: unknown, fallback = '#00b894'): string {
  const raw = String(value || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(raw)) {
    return `#${raw[0]}${raw[0]}${raw[1]}${raw[1]}${raw[2]}${raw[2]}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(raw)) {
    return `#${raw.toLowerCase()}`;
  }
  return fallback;
}

const [green, mint, sage, forest, blush, rose, pink, lavender, lilac, purple,
  sky, blue, teal, coral, clay, orange, red, yellow, slate] = BRAND_COLOR_PRESETS;
const families = [
  { name: 'Verdes', swatch: green.hex, tones: ['#a7f3d0', mint.hex, green.hex, forest.hex, '#064e3b'] },
  { name: 'Azuis', swatch: blue.hex, tones: ['#bae6fd', sky.hex, blue.hex, '#1e40af', '#172554'] },
  { name: 'Roxos', swatch: purple.hex, tones: ['#ede9fe', lavender.hex, lilac.hex, purple.hex, '#4c1d95'] },
  { name: 'Rosas', swatch: pink.hex, tones: ['#fce7f3', blush.hex, pink.hex, rose.hex, '#831843'] },
  { name: 'Vermelhos', swatch: red.hex, tones: ['#fecaca', coral.hex, red.hex, '#be123c', '#881337'] },
  { name: 'Laranjas', swatch: orange.hex, tones: ['#fed7aa', '#fb923c', orange.hex, clay.hex, '#7c2d12'] },
  { name: 'Amarelos', swatch: yellow.hex, tones: ['#fef3c7', '#fde047', yellow.hex, '#ca8a04', '#854d0e'] },
  { name: 'Verdes azulados', swatch: teal.hex, tones: ['#99f6e4', '#2dd4bf', sage.hex, teal.hex, '#134e4a'] },
  { name: 'Neutros', swatch: slate.hex, tones: ['#ffffff', '#cbd5e1', '#94a3b8', slate.hex, '#111827'] },
];

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--koma-focus-ring)]';
const control = 'min-h-11 rounded-xl border border-koma-border bg-koma-input px-3 text-sm text-koma-foreground ' + focus;

function mark(hex: string) {
  const ink = getContrastRatio(hex, '#ffffff') >= 4.5 ? '#ffffff' : '#000000';
  return <Check aria-hidden="true" size={20} strokeWidth={3} color={ink} />;
}

export function MenuBrandColor({ value, onChange }: { value: string; onChange: (hex: string) => void }) {
  const id = useId();
  const [expanded, setExpanded] = useState(false);
  const [family, setFamily] = useState(() => families.find(item => item.tones.includes(value)) ?? families[0]);
  const [entry, setEntry] = useState<string | null>(null);
  const [error, setError] = useState(false);
  const preview = buildMenuThemeTokens(value, 'light').vars;

  function choose(hex: string) {
    setEntry(null);
    setError(false);
    const match = families.find(item => item.tones.includes(hex));
    if (match) setFamily(match);
    if (hex !== value) onChange(hex);
  }

  function applyHex() {
    if (entry === null) return;
    const hex = normalizeConfigBrandColor(entry, '');
    if (!hex) {
      setError(true);
      return;
    }
    choose(hex);
  }

  return (
    <section aria-labelledby={id} className="rounded-xl border border-koma-border bg-koma-card p-4 text-koma-foreground sm:p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h4 id={id} className="font-display text-base font-semibold">Cor principal do cardápio</h4>
        <output aria-label="Cor atual" className="inline-flex items-center gap-2 text-xs text-koma-muted">
          Cor atual
          <span className="size-5 rounded-full border border-koma-border-strong" style={{ backgroundColor: value }} />
          <strong className="font-mono text-sm uppercase text-koma-foreground">{value}</strong>
        </output>
      </div>
      <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
        <div role="group" aria-label="Famílias de cores" className="grid w-full grid-cols-5 justify-items-center gap-2 sm:flex sm:w-auto sm:flex-wrap sm:gap-1.5">
          {families.map(item => (
            <button key={item.name} type="button" title={item.name} aria-label={item.name}
              aria-controls={id+'-options'} aria-pressed={family === item}
              onClick={() => { setFamily(item); setExpanded(true); }}
              className={'grid size-11 shrink-0 place-items-center rounded-full border-2 border-transparent aria-pressed:border-koma-foreground hover:border-koma-border-strong ' + focus}>
              <span aria-hidden="true" className="grid size-9 place-items-center rounded-full border border-koma-border"
                style={{ backgroundColor: item.swatch }}>{family === item && mark(item.swatch)}</span>
            </button>
          ))}
        </div>
        <button type="button" aria-controls={id+'-options'} aria-expanded={expanded}
          onClick={() => setExpanded(!expanded)}
          className={'inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-koma-border bg-koma-panel px-4 text-sm font-semibold hover:bg-koma-raised sm:w-auto ' + focus}>
          <Palette size={17} aria-hidden="true" /> Personalizar cor
          <ChevronDown size={16} aria-hidden="true" className={expanded ? 'rotate-180' : ''} />
        </button>
      </div>
      <div id={id+'-options'} hidden={!expanded}>
        <div className="mt-4 grid gap-4 border-t border-koma-border pt-4 md:grid-cols-[minmax(0,2fr)_minmax(264px,3fr)] md:gap-x-6">
          <fieldset className="min-w-0 md:col-span-2">
            <legend className="mb-2 text-xs font-semibold text-koma-secondary">Tons · {family.name}</legend>
            <div className="grid grid-cols-5 gap-2">
              {family.tones.map((hex, index) => (
                <label key={hex} className="relative min-h-11 cursor-pointer" title={hex.toUpperCase()}>
                  <input type="radio" className="peer sr-only" name={id+'-tone'} checked={value === hex}
                    aria-label={family.name+', tom '+(index+1)+', '+hex} onChange={() => choose(hex)} />
                  <span className="grid h-11 place-items-center rounded-xl border-2 border-transparent p-0.5 peer-checked:border-koma-foreground peer-focus-visible:outline-2 peer-focus-visible:outline-offset-2 peer-focus-visible:outline-[var(--koma-focus-ring)]">
                    <span className="grid size-full place-items-center rounded-lg border border-koma-border"
                      style={{ backgroundColor: hex }}>{hex === value && mark(hex)}</span>
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <div>
            <label htmlFor={id+'-hex'} className="mb-2 block text-xs font-semibold text-koma-secondary">Código HEX</label>
            <input id={id+'-hex'} type="text" spellCheck={false} autoComplete="off" placeholder="#00B894"
              aria-label="Código HEX — Escolher cor personalizada do cardápio" aria-invalid={error}
              aria-describedby={error ? id+'-error' : undefined}
              className={control+' w-full font-mono uppercase aria-invalid:border-koma-danger-text'}
              value={entry ?? value} onChange={event => { setEntry(event.target.value); setError(false); }}
              onBlur={applyHex} onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); applyHex(); }
                if (event.key === 'Escape') { setEntry(null); setError(false); }
              }} />
            {error && <p id={id+'-error'} role="alert" className="mt-2 text-xs text-koma-danger-text">HEX inválido. Use 3 ou 6 dígitos, como #00B894.</p>}
          </div>
          <div>
            <p className="mb-2 text-xs font-semibold text-koma-secondary">Prévia do botão</p>
            <button type="button" disabled className="inline-flex min-h-11 w-full items-center justify-center gap-2 rounded-xl border border-koma-border px-3 text-sm font-semibold"
              style={{ backgroundColor: preview['--km-accent'], color: preview['--km-on-accent'] }}>
              <ShoppingBag size={16} aria-hidden="true" /> Adicionar à sacola
            </button>
          </div>
        </div>
      </div>
      <button type="button" onClick={() => choose(green.hex)}
        className={'mt-2 min-h-11 rounded-lg text-xs font-semibold text-koma-secondary underline underline-offset-4 ' + focus}>
        Restaurar padrão KÔMA
      </button>
    </section>
  );
}
