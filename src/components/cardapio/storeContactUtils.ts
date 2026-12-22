import { buildWhatsAppContactUrl } from '../../config/whatsappUtils';

/**
 * Extracts up to 11 Brazilian local digits (DDD + number) from user input or pasted text.
 * Strips leading Brazil country code (+55 / 55) only when the input explicitly starts with +55
 * or has 12+ digits starting with 55 (preserving DDD 55 on 10/11-digit numbers).
 */
export function extractBrazilWhatsAppDigits(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';

  // Handle pasted wa.me / api.whatsapp.com links
  if (/^https?:\/\//i.test(trimmed)) {
    try {
      const url = new URL(trimmed);
      if (url.hostname === 'wa.me') {
        return extractBrazilWhatsAppDigits(`+${url.pathname.replace(/^\/+/, '')}`);
      }
      if (url.hostname === 'api.whatsapp.com' && url.pathname === '/send') {
        return extractBrazilWhatsAppDigits(`+${url.searchParams.get('phone') || ''}`);
      }
    } catch {
      // fall through to digit extraction
    }
  }

  let digits = trimmed.replace(/\D/g, '');
  if (!digits) return '';

  const hasPlus55 = /^\+\s*55(?=\D|\d)/.test(trimmed);
  if (hasPlus55) {
    digits = digits.slice(2);
  } else if (digits.startsWith('55') && digits.length >= 12) {
    digits = digits.slice(2);
  }

  return digits.slice(0, 11);
}

/**
 * Formats Brazilian phone digits progressively:
 * - 1-2 digits: (85
 * - 3-6 digits: (85) 9999
 * - 7-10 digits: (85) 3333-3333
 * - 11 digits: (85) 99999-9999
 */
export function formatBrazilWhatsAppMask(digitsInput: string): string {
  const digits = digitsInput.replace(/\D/g, '').slice(0, 11);
  if (digits.length === 0) return '';
  if (digits.length <= 2) return `(${digits}`;
  if (digits.length <= 6) return `(${digits.slice(0, 2)}) ${digits.slice(2)}`;
  if (digits.length <= 10) {
    return `(${digits.slice(0, 2)}) ${digits.slice(2, 6)}-${digits.slice(6)}`;
  }
  return `(${digits.slice(0, 2)}) ${digits.slice(2, 7)}-${digits.slice(7)}`;
}

/**
 * Maps a logical digit count (0..digits.length) back to its caret index in a formatted phone string.
 */
export function caretIndexForDigitCount(formatted: string, digitCount: number): number {
  if (digitCount <= 0) return 0;
  let seen = 0;
  for (let i = 0; i < formatted.length; i++) {
    if (/\d/.test(formatted[i])) {
      seen++;
      if (seen === digitCount) return i + 1;
    }
  }
  return formatted.length;
}

/**
 * Returns true when the user explicitly entered a non-Brazil international prefix
 * (starts with '+' and is not '+55 <digits/separator>').
 */
export function isExplicitNonBrazilInternational(raw: string): boolean {
  const trimmed = String(raw || '').trim();
  if (!trimmed.startsWith('+')) return false;
  // Treat '+55' followed by a digit or separator (e.g. '+55 85...', '+5585...') as Brazil paste/input.
  if (/^\+\s*55(?=\D|\d)/.test(trimmed)) return false;
  return true;
}

/**
 * Formats a WhatsApp input change while preserving logical caret position across edits,
 * deletions in the middle, +55 pastes, and explicit non-Brazil international numbers.
 */
export function applyWhatsAppInputChange(
  rawValue: string,
  selectionStart: number | null,
): { formatted: string; caret: number; digits: string } {
  const safeCursor = selectionStart ?? rawValue.length;

  // Preserve explicit non-Brazil international numbers (e.g. +351912345678) without BR masking/truncation.
  if (isExplicitNonBrazilInternational(rawValue)) {
    const digitsOnly = rawValue.replace(/\D/g, '').slice(0, 15);
    const formatted = `+${digitsOnly}`;
    const digitsBeforeCaret = rawValue.slice(0, safeCursor).replace(/\D/g, '').length;
    const caret = Math.min(formatted.length, 1 + digitsBeforeCaret);
    return { formatted, caret, digits: formatted };
  }

  const trimmed = rawValue.trim();
  const hasPlus55 = /^\+\s*55(?=\D|\d)/.test(trimmed);
  const allDigits = rawValue.replace(/\D/g, '');
  const stripsCountryPrefix = hasPlus55 || (allDigits.startsWith('55') && allDigits.length >= 12);

  let digitsBeforeCaret = rawValue.slice(0, safeCursor).replace(/\D/g, '').length;
  if (stripsCountryPrefix) {
    digitsBeforeCaret = Math.max(0, digitsBeforeCaret - 2);
  }

  const digits = extractBrazilWhatsAppDigits(rawValue);
  const formatted = formatBrazilWhatsAppMask(digits);
  const clampedDigitsBeforeCaret = Math.min(digitsBeforeCaret, digits.length);
  const caret = caretIndexForDigitCount(formatted, clampedDigitsBeforeCaret);

  return { formatted, caret, digits };
}

/**
 * Handles Backspace when the caret is right after mask punctuation (e.g. ')', ' ', '-'),
 * deleting the preceding digit so backspace never gets stuck on mask characters.
 */
export function applyWhatsAppBackspaceAt(
  value: string,
  selectionStart: number,
  selectionEnd: number,
): { formatted: string; caret: number; digits: string } | null {
  if (isExplicitNonBrazilInternational(value)) return null;
  if (selectionStart !== selectionEnd || selectionStart <= 0) return null;
  const charBefore = value[selectionStart - 1];
  if (/\d/.test(charBefore)) return null;

  const digitsBefore = value.slice(0, selectionStart).replace(/\D/g, '').length;
  if (digitsBefore === 0) return null;

  const allDigits = extractBrazilWhatsAppDigits(value);
  const nextDigits = allDigits.slice(0, digitsBefore - 1) + allDigits.slice(digitsBefore);
  const formatted = formatBrazilWhatsAppMask(nextDigits);
  const caret = caretIndexForDigitCount(formatted, digitsBefore - 1);
  return { formatted, caret, digits: nextDigits };
}

/**
 * Formats a saved WhatsApp value for display in the form input.
 * Standard Brazilian numbers (10-11 digits, or +55/55 + 10-11 digits) are masked as (DD) 99999-9999.
 * Other legacy valid values (e.g. non-BR international numbers) are preserved as-is.
 */
export function formatWhatsAppForDisplay(savedRaw: unknown): string {
  const raw = String(savedRaw || '').trim();
  if (!raw) return '';

  // Check if it's a standard Brazilian number (10-11 digits or 55 + 10-11 digits or wa.me/55...)
  const cleaned = raw.replace(/\D/g, '');
  const isBrazilDigits =
    (cleaned.length === 10 || cleaned.length === 11) && !raw.startsWith('+')
    || (cleaned.startsWith('55') && (cleaned.length === 12 || cleaned.length === 13));

  if (isBrazilDigits) {
    return formatBrazilWhatsAppMask(extractBrazilWhatsAppDigits(raw));
  }

  return raw;
}

/**
 * Validates and normalizes an edited WhatsApp value for API persistence.
 * Returns clean 10/11-digit string (what the API and buildWhatsAppContactUrl already accept),
 * or an error message if incomplete/invalid.
 */
export function normalizeWhatsAppForSave(
  displayValue: string,
  options?: { originalSaved?: string; touched?: boolean },
): { value: string; error: string | null } {
  const trimmed = String(displayValue || '').trim();
  if (!trimmed) {
    return { value: '', error: null };
  }

  // Never overwrite a valid legacy value if the user did not touch the field.
  if (options?.touched === false && options.originalSaved !== undefined) {
    return { value: options.originalSaved, error: null };
  }

  // Allow valid international numbers when explicitly entered with '+' (non-Brazil DDI)
  if (isExplicitNonBrazilInternational(trimmed)) {
    const intlNormalized = `+${trimmed.replace(/\D/g, '').slice(0, 15)}`;
    if (buildWhatsAppContactUrl(intlNormalized) || /^\+\d{11,15}$/.test(intlNormalized)) {
      return { value: intlNormalized, error: null };
    }
    return {
      value: trimmed,
      error: 'Informe um WhatsApp internacional válido com DDI, ex.: +351912345678.',
    };
  }

  const digits = extractBrazilWhatsAppDigits(trimmed);
  if (digits.length === 10 || digits.length === 11) {
    return { value: digits, error: null };
  }

  return {
    value: trimmed,
    error: 'Informe um WhatsApp válido com DDD (10 ou 11 dígitos), ex.: (85) 99999-9999.',
  };
}

const ALLOWED_INSTAGRAM_HOSTS = new Set([
  'instagram.com',
  'www.instagram.com',
  'm.instagram.com',
]);

const RESERVED_INSTAGRAM_SEGMENTS = new Set([
  'p',
  'reel',
  'reels',
  'stories',
  's',
  'explore',
  'tv',
  'accounts',
  'direct',
  'channel',
  'ar',
  'audio',
  'tags',
  'locations',
  'about',
  'legal',
  'developer',
  'developers',
  'directory',
  'web',
]);

const INSTAGRAM_HANDLE_RE = /^[a-zA-Z0-9._]{1,30}$/;

function isValidInstagramHandle(handle: string): boolean {
  if (!INSTAGRAM_HANDLE_RE.test(handle)) return false;
  if (handle.startsWith('.') || handle.endsWith('.')) return false;
  if (handle.includes('..')) return false;
  if (RESERVED_INSTAGRAM_SEGMENTS.has(handle.toLowerCase())) return false;
  return true;
}

export interface InstagramParseResult {
  handle: string | null;
  url: string | null;
  display: string;
  error: string | null;
}

/**
 * Parses and validates an Instagram profile input.
 * Accepts: `perfil`, `@perfil`, `instagram.com/perfil`, `https://www.instagram.com/perfil/`
 * Rejects: posts (/p/...), Reels (/reel/..., /reels/...), stories, explore, lookalike domains, etc.
 */
export function parseInstagramInput(rawInput: unknown): InstagramParseResult {
  const raw = String(rawInput || '').trim();
  if (!raw) {
    return { handle: null, url: null, display: '', error: null };
  }

  // Detect explicit URL/domain input without misclassifying dotted handles like `bistro.solar`.
  const looksLikeUrl =
    /^https?:\/\//i.test(raw)
    || /^www\./i.test(raw)
    || raw.includes('/')
    || (!raw.startsWith('@') && /(?:^|\.)instagram\./i.test(raw))
    || (!raw.startsWith('@') && /\.(?:com|net|org|br|io|co|app|dev|xyz|site|online|info|biz|gov|edu)(?:\.[a-z]{2,})?$/i.test(raw));

  if (looksLikeUrl && !raw.startsWith('@')) {
    const candidate = /^https?:\/\//i.test(raw) ? raw : `https://${raw}`;
    let parsed: URL;
    try {
      parsed = new URL(candidate);
    } catch {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Link do Instagram inválido. Informe @perfil ou https://instagram.com/perfil.',
      };
    }

    const host = parsed.hostname.toLowerCase();
    if (!ALLOWED_INSTAGRAM_HOSTS.has(host)) {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Use apenas o domínio oficial instagram.com ou informe @perfil.',
      };
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (segments.length === 0) {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Informe o nome do perfil no link, ex.: https://instagram.com/seurestaurante.',
      };
    }

    const first = segments[0].toLowerCase();
    if (first === 'p') {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Use o link do perfil, não de um post (/p/...).',
      };
    }
    if (first === 'reel' || first === 'reels') {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Use o link do perfil, não de um Reel (/reel/...).',
      };
    }
    if (first === 'stories' || first === 's') {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Use o link do perfil, não de um story.',
      };
    }
    if (RESERVED_INSTAGRAM_SEGMENTS.has(first)) {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Informe o endereço do perfil do restaurante no Instagram.',
      };
    }
    if (segments.length > 1) {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Informe apenas o perfil do Instagram, sem links de postagem ou abas internas.',
      };
    }

    const handle = segments[0].replace(/^@/, '');
    if (!isValidInstagramHandle(handle)) {
      return {
        handle: null,
        url: null,
        display: raw,
        error: 'Nome de perfil do Instagram inválido. Use letras, números, ponto ou sublinhado.',
      };
    }

    return {
      handle,
      url: `https://instagram.com/${handle}`,
      display: `@${handle}`,
      error: null,
    };
  }

  // Plain handle or @handle
  if (raw.includes('/')) {
    return {
      handle: null,
      url: null,
      display: raw,
      error: 'Informe apenas @perfil ou https://instagram.com/perfil.',
    };
  }

  const handle = raw.replace(/^@+/, '');
  if (!isValidInstagramHandle(handle)) {
    return {
      handle: null,
      url: null,
      display: raw,
      error: 'Perfil do Instagram inválido. Use apenas letras, números, ponto ou sublinhado (ex.: @seurestaurante).',
    };
  }

  return {
    handle,
    url: `https://instagram.com/${handle}`,
    display: `@${handle}`,
    error: null,
  };
}

export function formatInstagramForDisplay(savedRaw: unknown): string {
  const raw = String(savedRaw || '').trim();
  if (!raw) return '';
  const parsed = parseInstagramInput(raw);
  return parsed.handle ? parsed.display : raw;
}

export function getValidInstagramProfileUrl(raw: unknown): string | null {
  const parsed = parseInstagramInput(raw);
  return parsed.error ? null : parsed.url;
}
