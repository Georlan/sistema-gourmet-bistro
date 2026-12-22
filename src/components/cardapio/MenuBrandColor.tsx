import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { RotateCcw, ShoppingBag } from 'lucide-react';
import { buildMenuThemeTokens, getContrastRatio } from '../../cardapio/theme/komaMenuTheme';
import {
  hexToHsl,
  hslToHex,
  hsToWheelPoint,
  normalizeHexStrict,
  wheelOffsetToHs,
  type HslColor,
} from './colorWheelUtils';
import styles from './CardapioAppearance.module.css';

const KOMA_DEFAULT_HEX = '#00b894';
const WHEEL_SIZE = 160;
const WHEEL_RADIUS = WHEEL_SIZE / 2;

function drawColorWheelCanvas(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const pixelSize = Math.round(WHEEL_SIZE * dpr);
  if (canvas.width !== pixelSize || canvas.height !== pixelSize) {
    canvas.width = pixelSize;
    canvas.height = pixelSize;
  }

  const image = ctx.createImageData(pixelSize, pixelSize);
  const data = image.data;
  const center = pixelSize / 2;
  const radius = center - 1;

  for (let y = 0; y < pixelSize; y++) {
    const dy = y - center;
    for (let x = 0; x < pixelSize; x++) {
      const dx = x - center;
      const dist = Math.hypot(dx, dy);
      const offset = (y * pixelSize + x) * 4;

      if (dist > radius + 1) {
        data[offset + 3] = 0;
        continue;
      }

      const angle = ((Math.atan2(dy, dx) * 180) / Math.PI + 360) % 360;
      const sat = Math.min(1, dist / radius);

      // HSL -> RGB at L = 0.5 for crisp full-spectrum hue/saturation wheel
      const c = sat;
      const xVal = c * (1 - Math.abs(((angle / 60) % 2) - 1));
      const m = 0.5 - c / 2;
      let r = 0;
      let g = 0;
      let b = 0;
      if (angle < 60) [r, g, b] = [c, xVal, 0];
      else if (angle < 120) [r, g, b] = [xVal, c, 0];
      else if (angle < 180) [r, g, b] = [0, c, xVal];
      else if (angle < 240) [r, g, b] = [0, xVal, c];
      else if (angle < 300) [r, g, b] = [xVal, 0, c];
      else [r, g, b] = [c, 0, xVal];

      const alpha = dist > radius ? Math.max(0, 1 - (dist - radius)) : 1;
      data[offset] = Math.round((r + m) * 255);
      data[offset + 1] = Math.round((g + m) * 255);
      data[offset + 2] = Math.round((b + m) * 255);
      data[offset + 3] = Math.round(alpha * 255);
    }
  }

  ctx.putImageData(image, 0, 0);
}

export function MenuBrandColor({
  value,
  onChange,
}: {
  value: string;
  onChange: (hex: string) => void;
}) {
  const id = useId();
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const wheelRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const normalizedValue = normalizeHexStrict(value) ?? KOMA_DEFAULT_HEX;
  const [hsl, setHsl] = useState<HslColor>(() => hexToHsl(normalizedValue));
  const lastEmittedRef = useRef<string>(normalizedValue);
  const [entry, setEntry] = useState<string | null>(null);
  const [error, setError] = useState(false);

  // Sync wheel position only when `value` changes externally (never mutating `value` silently).
  useEffect(() => {
    if (normalizedValue !== lastEmittedRef.current) {
      lastEmittedRef.current = normalizedValue;
      setHsl(hexToHsl(normalizedValue));
      setEntry(null);
      setError(false);
    }
  }, [normalizedValue]);

  useEffect(() => {
    if (canvasRef.current) {
      drawColorWheelCanvas(canvasRef.current);
    }
  }, []);

  const emitHsl = useCallback(
    (next: HslColor) => {
      const clamped: HslColor = {
        h: ((Math.round(next.h) % 360) + 360) % 360,
        s: Math.min(100, Math.max(0, Math.round(next.s))),
        l: Math.min(95, Math.max(5, Math.round(next.l))),
      };
      setHsl(clamped);
      setEntry(null);
      setError(false);
      const nextHex = hslToHex(clamped.h, clamped.s, clamped.l);
      lastEmittedRef.current = nextHex;
      if (nextHex !== normalizedValue) {
        onChange(nextHex);
      }
    },
    [normalizedValue, onChange],
  );

  const emitHex = useCallback(
    (hex: string) => {
      setEntry(null);
      setError(false);
      lastEmittedRef.current = hex;
      setHsl(hexToHsl(hex));
      if (hex !== normalizedValue) {
        onChange(hex);
      }
    },
    [normalizedValue, onChange],
  );

  const updateFromPointer = useCallback(
    (clientX: number, clientY: number) => {
      const el = wheelRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const radius = rect.width / 2;
      if (radius <= 0) return;
      const dx = clientX - (rect.left + radius);
      const dy = clientY - (rect.top + radius);
      const { h, s } = wheelOffsetToHs(dx, dy, radius);
      emitHsl({ h, s, l: hsl.l });
    },
    [emitHsl, hsl.l],
  );

  const handleWheelPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    event.preventDefault();
    draggingRef.current = true;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    event.currentTarget.focus({ preventScroll: true });
    updateFromPointer(event.clientX, event.clientY);
  };

  const handleWheelPointerMove = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    updateFromPointer(event.clientX, event.clientY);
  };

  const handleWheelPointerUp = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
  };

  const handleWheelKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const step = event.shiftKey ? 15 : 5;
    switch (event.key) {
      case 'ArrowRight':
        event.preventDefault();
        emitHsl({ ...hsl, h: hsl.h + step });
        break;
      case 'ArrowLeft':
        event.preventDefault();
        emitHsl({ ...hsl, h: hsl.h - step });
        break;
      case 'ArrowUp':
        event.preventDefault();
        emitHsl({ ...hsl, s: hsl.s + step });
        break;
      case 'ArrowDown':
        event.preventDefault();
        emitHsl({ ...hsl, s: hsl.s - step });
        break;
      case 'Home':
        event.preventDefault();
        emitHsl({ ...hsl, s: 0 });
        break;
      case 'End':
        event.preventDefault();
        emitHsl({ ...hsl, s: 100 });
        break;
      default:
        break;
    }
  };

  const handleHexChange = (raw: string) => {
    setEntry(raw);
    setError(false);
    const clean = raw.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(clean)) {
      const normalized = `#${clean.toLowerCase()}`;
      lastEmittedRef.current = normalized;
      setHsl(hexToHsl(normalized));
      if (normalized !== normalizedValue) {
        onChange(normalized);
      }
    }
  };

  const applyHex = () => {
    if (entry === null) return;
    const normalized = normalizeHexStrict(entry);
    if (!normalized) {
      setError(true);
      return;
    }
    emitHex(normalized);
  };

  const thumb = hsToWheelPoint(hsl.h, hsl.s, WHEEL_RADIUS);
  const thumbInk = getContrastRatio(normalizedValue, '#ffffff') >= 3 ? '#ffffff' : '#0b1612';
  const pureHueHex = hslToHex(hsl.h, hsl.s, 50);

  const lightTokens = useMemo(() => buildMenuThemeTokens(normalizedValue, 'light').vars, [normalizedValue]);
  const darkTokens = useMemo(() => buildMenuThemeTokens(normalizedValue, 'dark').vars, [normalizedValue]);

  return (
    <section
      aria-labelledby={id}
      className="rounded-xl border border-koma-border bg-koma-card p-4 text-koma-foreground"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h4 id={id} className="font-display text-sm font-semibold text-koma-foreground">
            Cor principal do cardápio
          </h4>
          <p className="mt-0.5 text-xs text-koma-muted">
            Usada nos botões e destaques, com contraste ajustado automaticamente no claro e no escuro.
          </p>
        </div>
        <output aria-label="Cor atual" className="inline-flex items-center gap-2 text-xs text-koma-muted">
          <span>Cor atual</span>
          <span
            className="size-5 rounded-full border border-koma-border-strong"
            style={{ backgroundColor: normalizedValue }}
          />
          <strong className="font-mono text-xs uppercase text-koma-foreground">{normalizedValue}</strong>
        </output>
      </div>

      <div className={styles.wheelLayout}>
        <div className={styles.wheelControls}>
          <div className={styles.wheelDiscColumn}>
            <div
              ref={wheelRef}
              role="application"
              aria-roledescription="círculo cromático"
              aria-label="Círculo cromático: matiz e saturação"
              aria-describedby={`${id}-wheel-help`}
              aria-valuetext={`Matiz ${hsl.h} graus, saturação ${hsl.s}%, luminosidade ${hsl.l}%, cor ${normalizedValue.toUpperCase()}`}
              tabIndex={0}
              onPointerDown={handleWheelPointerDown}
              onPointerMove={handleWheelPointerMove}
              onPointerUp={handleWheelPointerUp}
              onPointerCancel={handleWheelPointerUp}
              onKeyDown={handleWheelKeyDown}
              className={styles.wheelSurface}
              style={{ width: WHEEL_SIZE, height: WHEEL_SIZE }}
            >
              <canvas
                ref={canvasRef}
                width={WHEEL_SIZE}
                height={WHEEL_SIZE}
                aria-hidden="true"
                className={styles.wheelCanvas}
              />
              <span
                aria-hidden="true"
                className={styles.wheelThumb}
                style={{
                  left: `${(thumb.x / WHEEL_SIZE) * 100}%`,
                  top: `${(thumb.y / WHEEL_SIZE) * 100}%`,
                  backgroundColor: normalizedValue,
                  borderColor: thumbInk,
                }}
              />
            </div>
            <span id={`${id}-wheel-help`} className="sr-only">
              Use as setas esquerda e direita para alterar o matiz e as setas para cima e para baixo para alterar a saturação.
            </span>
          </div>

          <div className={styles.lightnessColumn}>
            <label htmlFor={`${id}-lightness`} className={styles.lightnessLabel}>
              Luz
              <span className="tabular-nums text-koma-foreground">{hsl.l}%</span>
            </label>
            <div className={styles.lightnessTrackWrap}>
              <input
                id={`${id}-lightness`}
                type="range"
                min={5}
                max={95}
                step={1}
                value={hsl.l}
                aria-label="Luminosidade da cor"
                aria-valuetext={`${hsl.l}%`}
                onChange={(event) => emitHsl({ ...hsl, l: Number(event.target.value) })}
                className={styles.lightnessSlider}
                style={{
                  background: `linear-gradient(to top, #0d0d0d 0%, ${pureHueHex} 50%, #f5f5f5 100%)`,
                }}
              />
            </div>
          </div>
        </div>

        <div className={styles.wheelMetaColumn}>
          <div>
            <label htmlFor={`${id}-hex`} className="mb-1.5 block text-xs font-semibold text-koma-secondary">
              Código HEX
            </label>
            <div className="flex items-center gap-2">
              <input
                id={`${id}-hex`}
                type="text"
                spellCheck={false}
                autoComplete="off"
                placeholder="#00B894"
                aria-label="Código HEX da cor principal"
                aria-invalid={error}
                aria-describedby={error ? `${id}-error` : undefined}
                className={styles.hexInput}
                value={entry ?? normalizedValue}
                onChange={(event) => handleHexChange(event.target.value)}
                onBlur={applyHex}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault();
                    applyHex();
                  }
                  if (event.key === 'Escape') {
                    setEntry(null);
                    setError(false);
                  }
                }}
              />
              {normalizedValue !== KOMA_DEFAULT_HEX && (
                <button
                  type="button"
                  onClick={() => emitHex(KOMA_DEFAULT_HEX)}
                  className={styles.brandResetCompact}
                  title="Restaurar padrão KÔMA (#00B894)"
                >
                  <RotateCcw size={14} aria-hidden="true" />
                  <span>Padrão</span>
                </button>
              )}
            </div>
            {error && (
              <p id={`${id}-error`} role="alert" className={styles.hexError}>
                HEX inválido. Use 3 ou 6 dígitos, como #00B894.
              </p>
            )}
          </div>

          <div className={styles.sampleSection} aria-label="Amostra de contraste no cardápio">
            <span className="block text-xs font-semibold text-koma-secondary">
              Amostra no cardápio
            </span>
            <div className={styles.samplePair}>
              {([
                { key: 'light', label: 'Claro', vars: lightTokens },
                { key: 'dark', label: 'Escuro', vars: darkTokens },
              ] as const).map((sample) => (
                <div
                  key={sample.key}
                  data-brand-sample={sample.key}
                  className={styles.sampleChip}
                  style={{
                    backgroundColor: sample.vars['--km-card'],
                    borderColor: sample.vars['--km-line-strong'],
                  }}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11px] font-medium" style={{ color: sample.vars['--km-muted'] }}>
                      {sample.label}
                    </span>
                    <span
                      data-sample-text={sample.key}
                      className="text-xs font-semibold tabular-nums"
                      style={{ color: sample.vars['--km-accent-text'] }}
                    >
                      R$ 28,90
                    </span>
                  </div>
                  <span
                    data-sample-button={sample.key}
                    className={styles.sampleButton}
                    style={{
                      backgroundColor: sample.vars['--km-accent'],
                      color: sample.vars['--km-on-accent'],
                    }}
                  >
                    <ShoppingBag size={13} aria-hidden="true" />
                    <span>Adicionar</span>
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}
