import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyWhatsAppBackspaceAt,
  applyWhatsAppInputChange,
  extractBrazilWhatsAppDigits,
  formatBrazilWhatsAppMask,
  formatInstagramForDisplay,
  formatWhatsAppForDisplay,
  getValidInstagramProfileUrl,
  normalizeWhatsAppForSave,
  parseInstagramInput,
} from '../src/components/cardapio/storeContactUtils';
import {
  hexToHsl,
  hslToHex,
  hsToWheelPoint,
  normalizeHexStrict,
  wheelOffsetToHs,
} from '../src/components/cardapio/colorWheelUtils';
import { buildMenuThemeTokens, getContrastRatio } from '../src/cardapio/theme/komaMenuTheme';

test('WhatsApp mask formats 10-digit and 11-digit Brazilian numbers and strips +55 paste', () => {
  assert.equal(formatBrazilWhatsAppMask(''), '');
  assert.equal(formatBrazilWhatsAppMask('85'), '(85');
  assert.equal(formatBrazilWhatsAppMask('859999'), '(85) 9999');
  assert.equal(formatBrazilWhatsAppMask('8533333333'), '(85) 3333-3333');
  assert.equal(formatBrazilWhatsAppMask('85999999999'), '(85) 99999-9999');

  // Paste with +55
  assert.equal(extractBrazilWhatsAppDigits('+55 (85) 99999-8888'), '85999998888');
  assert.equal(extractBrazilWhatsAppDigits('+55 85 3333-4444'), '8533334444');
  assert.equal(extractBrazilWhatsAppDigits('5585999998888'), '85999998888');
  assert.equal(extractBrazilWhatsAppDigits('https://wa.me/5585999998888'), '85999998888');

  // DDD 55 (Rio Grande do Sul) with 11 digits must NOT be stripped
  assert.equal(extractBrazilWhatsAppDigits('55999998888'), '55999998888');
});

test('WhatsApp caret preservation keeps logical cursor position on middle edits, +55 paste, and backspace', () => {
  // Paste +55 at end
  const pasted = applyWhatsAppInputChange('+55 85 99999-8888', 17);
  assert.equal(pasted.formatted, '(85) 99999-8888');
  assert.equal(pasted.caret, '(85) 99999-8888'.length);

  // Edit in the middle: "(85) 99999-8888" -> user inserts '1' after '99' => "(85) 99199-9888"
  const middleInsert = applyWhatsAppInputChange('(85) 991999-8888', 8);
  assert.equal(middleInsert.formatted, '(85) 99199-9888');
  assert.equal(middleInsert.caret, 8);

  // Backspace right after ") " in "(85) 99999-8888" (caret at 5) deletes '5' -> "(89) 9999-8888"
  const afterCloseParen = applyWhatsAppBackspaceAt('(85) 99999-8888', 5, 5);
  assert.ok(afterCloseParen);
  assert.equal(afterCloseParen.formatted, '(89) 9999-8888');
  assert.equal(afterCloseParen.caret, 2);

  // Backspace right after "-" in "(85) 99999-8888" (caret at 11) deletes the 5th subscriber digit
  const afterHyphen = applyWhatsAppBackspaceAt('(85) 99999-8888', 11, 11);
  assert.ok(afterHyphen);
  assert.equal(afterHyphen.formatted, '(85) 9999-8888');
  assert.equal(afterHyphen.caret, 9);
});

test('WhatsApp preserves valid legacy numbers when untouched and validates edited numbers', () => {
  assert.equal(formatWhatsAppForDisplay('85999998888'), '(85) 99999-8888');
  assert.equal(formatWhatsAppForDisplay('5585999998888'), '(85) 99999-8888');
  assert.equal(formatWhatsAppForDisplay('+14155550100'), '+14155550100');

  // Untouched legacy value is never overwritten
  const untouched = normalizeWhatsAppForSave('+14155550100', {
    originalSaved: '+14155550100',
    touched: false,
  });
  assert.deepEqual(untouched, { value: '+14155550100', error: null });

  // Edited valid value normalizes to clean API digits
  const editedValid = normalizeWhatsAppForSave('(85) 99876-5432', { touched: true });
  assert.deepEqual(editedValid, { value: '85998765432', error: null });

  // Incomplete edited value produces clear error
  const editedShort = normalizeWhatsAppForSave('(85) 9987', { touched: true });
  assert.ok(editedShort.error);

  // Explicit non-Brazil international number (e.g. Portugal +351912345678) preserves '+' and is not BR-truncated
  const intlInput = applyWhatsAppInputChange('+351912345678', 13);
  assert.equal(intlInput.formatted, '+351912345678');
  assert.equal(intlInput.digits, '+351912345678');
  assert.equal(intlInput.caret, 13);
  const intlSaved = normalizeWhatsAppForSave(intlInput.formatted, { touched: true });
  assert.deepEqual(intlSaved, { value: '+351912345678', error: null });
});

test('Instagram parser accepts handle, @handle, and valid profile URLs while normalizing to profile URL', () => {
  for (const input of [
    'bistro_solar',
    '@bistro_solar',
    'instagram.com/bistro_solar',
    'www.instagram.com/bistro_solar/',
    'https://instagram.com/bistro_solar',
    'https://www.instagram.com/bistro_solar/?igsh=abc123',
  ]) {
    const result = parseInstagramInput(input);
    assert.equal(result.error, null, `expected valid for ${input}`);
    assert.equal(result.handle, 'bistro_solar');
    assert.equal(result.display, '@bistro_solar');
    assert.equal(result.url, 'https://instagram.com/bistro_solar');
  }

  assert.equal(formatInstagramForDisplay('https://instagram.com/bistro.solar/'), '@bistro.solar');
  assert.equal(getValidInstagramProfileUrl('https://instagram.com/bistro.solar'), 'https://instagram.com/bistro.solar');

  // Dotted handle without leading '@' must be accepted as a valid profile handle (not misclassified as URL)
  const dotted = parseInstagramInput('bistro.solar');
  assert.equal(dotted.error, null);
  assert.equal(dotted.handle, 'bistro.solar');
  assert.equal(dotted.display, '@bistro.solar');
  assert.equal(dotted.url, 'https://instagram.com/bistro.solar');
});

test('Instagram parser rejects posts, Reels, stories, explore, and lookalike domains', () => {
  const invalidCases = [
    'https://instagram.com/p/C9abc123/',
    'https://www.instagram.com/reel/C9xyz456/',
    'https://instagram.com/reels/C9xyz456/',
    'https://instagram.com/stories/bistro_solar/12345/',
    'https://instagram.com/explore/',
    'https://instagram.com.evil.com/bistro_solar',
    'https://fakeinstagram.com/bistro_solar',
    'instagram.com.evil.com',
    'fakeinstagram.com',
    'https://facebook.com/bistro_solar',
    'https://instagram.com/bistro_solar/followers',
    '@bistro..solar',
    '@.bistro',
  ];

  for (const input of invalidCases) {
    const result = parseInstagramInput(input);
    assert.ok(result.error, `expected rejection for ${input}`);
    assert.equal(result.url, null);
    assert.equal(getValidInstagramProfileUrl(input), null);
  }
});

test('Color wheel math round-trips HSL/HEX and wheel coordinates accurately', () => {
  assert.equal(normalizeHexStrict('#00B894'), '#00b894');
  assert.equal(normalizeHexStrict('123'), '#112233');
  assert.equal(normalizeHexStrict('#zzz'), null);

  const hsl = hexToHsl('#2563eb');
  assert.ok(hsl.h >= 215 && hsl.h <= 225);
  assert.ok(hsl.s >= 80);
  assert.ok(hsl.l >= 50 && hsl.l <= 56);

  const back = hslToHex(hsl.h, hsl.s, hsl.l);
  assert.match(back, /^#[0-9a-f]{6}$/);

  const pt = hsToWheelPoint(90, 100, 80);
  const hs = wheelOffsetToHs(pt.x - 80, pt.y - 80, 80);
  assert.equal(hs.h, 90);
  assert.equal(hs.s, 100);
});

test('Menu theme tokens maintain WCAG AA (>= 4.5:1) contrast for light and dark samples across colors', () => {
  const testHexes = ['#00b894', '#2563eb', '#eab308', '#f4a7c1', '#111827', '#ffffff', '#e11d48'];
  for (const hex of testHexes) {
    for (const mode of ['light', 'dark'] as const) {
      const { vars } = buildMenuThemeTokens(hex, mode);
      const btnContrast = getContrastRatio(vars['--km-accent'], vars['--km-on-accent']);
      const textContrast = getContrastRatio(vars['--km-accent-text'], vars['--km-card']);
      assert.ok(
        btnContrast >= 4.5,
        `Button contrast ${btnContrast.toFixed(2)} < 4.5 for ${hex} (${mode})`,
      );
      assert.ok(
        textContrast >= 4.5,
        `Text contrast ${textContrast.toFixed(2)} < 4.5 for ${hex} (${mode})`,
      );
    }
  }
});
