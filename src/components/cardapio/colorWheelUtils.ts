export interface HslColor {
  /** Hue in degrees [0, 360) */
  h: number;
  /** Saturation in percent [0, 100] */
  s: number;
  /** Lightness in percent [0, 100] */
  l: number;
}

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

export function normalizeHexStrict(input: string): string | null {
  const clean = String(input || '').trim().replace(/^#/, '');
  if (/^[0-9a-f]{3}$/i.test(clean)) {
    return `#${clean[0]}${clean[0]}${clean[1]}${clean[1]}${clean[2]}${clean[2]}`.toLowerCase();
  }
  if (/^[0-9a-f]{6}$/i.test(clean)) {
    return `#${clean.toLowerCase()}`;
  }
  return null;
}

export function hexToHsl(hex: string): HslColor {
  const normalized = normalizeHexStrict(hex) ?? '#00b894';
  const r = parseInt(normalized.slice(1, 3), 16) / 255;
  const g = parseInt(normalized.slice(3, 5), 16) / 255;
  const b = parseInt(normalized.slice(5, 7), 16) / 255;

  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const delta = max - min;

  if (delta === 0) {
    return { h: 0, s: 0, l: Math.round(l * 100) };
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;
  if (max === r) h = ((g - b) / delta + (g < b ? 6 : 0)) * 60;
  else if (max === g) h = ((b - r) / delta + 2) * 60;
  else h = ((r - g) / delta + 4) * 60;

  return {
    h: Math.round(h) % 360,
    s: Math.round(s * 100),
    l: Math.round(l * 100),
  };
}

export function hslToHex(h: number, s: number, l: number): string {
  const hue = ((h % 360) + 360) % 360;
  const sat = clamp(s, 0, 100) / 100;
  const lig = clamp(l, 0, 100) / 100;

  const c = (1 - Math.abs(2 * lig - 1)) * sat;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = lig - c / 2;

  let r = 0;
  let g = 0;
  let b = 0;

  if (hue < 60) [r, g, b] = [c, x, 0];
  else if (hue < 120) [r, g, b] = [x, c, 0];
  else if (hue < 180) [r, g, b] = [0, c, x];
  else if (hue < 240) [r, g, b] = [0, x, c];
  else if (hue < 300) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];

  const toHex = (channel: number) =>
    Math.round(clamp(channel + m, 0, 1) * 255)
      .toString(16)
      .padStart(2, '0');

  return `#${toHex(r)}${toHex(g)}${toHex(b)}`;
}

/**
 * Converts a point (dx, dy) relative to the disc center into Hue [0, 360) and Saturation [0, 100].
 */
export function wheelOffsetToHs(dx: number, dy: number, radius: number): { h: number; s: number } {
  const dist = Math.hypot(dx, dy);
  const clampedDist = Math.min(dist, radius);
  const angleRad = Math.atan2(dy, dx);
  const angleDeg = ((angleRad * 180) / Math.PI + 360) % 360;
  return {
    h: Math.round(angleDeg) % 360,
    s: Math.round((clampedDist / radius) * 100),
  };
}

/**
 * Converts Hue [0, 360) and Saturation [0, 100] into (x, y) coordinates inside a disc of size 2*radius.
 */
export function hsToWheelPoint(h: number, s: number, radius: number): { x: number; y: number } {
  const rad = (h * Math.PI) / 180;
  const dist = (clamp(s, 0, 100) / 100) * radius;
  return {
    x: radius + Math.cos(rad) * dist,
    y: radius + Math.sin(rad) * dist,
  };
}
