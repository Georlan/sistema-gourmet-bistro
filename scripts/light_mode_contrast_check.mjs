import { readFile, readdir } from 'node:fs/promises';
import { extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = new URL('../', import.meta.url);
const rootPath = fileURLToPath(root);

// CSS @import is not expanded by this Node audit: read all token owners explicitly.
const foundationCss = await readFile(new URL('src/styles/komaFoundation.css', root), 'utf8');
const indexCss = await readFile(new URL('src/index.css', root), 'utf8');
const operationalWorkspaceCss = await readFile(new URL('src/components/shared/operationalWorkspace.css', root), 'utf8');
const cashierChromeCss = await readFile(new URL('src/components/caixa/navigation/cashierChrome.css', root), 'utf8');
const cashierHojeCss = await readFile(new URL('src/components/caixa/hoje/cashierHoje.css', root), 'utf8');

const baseCss = `${foundationCss}\n${indexCss}\n${operationalWorkspaceCss}`;
const cashierCss = `${cashierChromeCss}\n${cashierHojeCss}`;

function stripComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

function extractCssBlocks(css) {
  // Imports are declarations, not part of the selector of the first rule.
  // Token owners are read explicitly above; keep all their assertions below.
  const clean = stripComments(css).replace(/@import\s+[^;]+;/g, '');
  const blocks = [];
  const pattern = /([^{}@]+)\{([^{}]+)\}/g;
  for (const match of clean.matchAll(pattern)) {
    const selector = match[1].trim().replace(/\s+/g, ' ');
    const body = match[2];
    const vars = {};
    for (const decl of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) {
      vars[decl[1]] = decl[2].trim();
    }
    if (Object.keys(vars).length > 0) {
      blocks.push({ selector, vars });
    }
  }
  return blocks;
}

function collectTokens(blocks, predicate) {
  const result = {};
  for (const block of blocks) {
    if (predicate(block.selector)) {
      Object.assign(result, block.vars);
    }
  }
  return result;
}

const baseBlocks = extractCssBlocks(baseCss);
const cashierBlocks = extractCssBlocks(cashierCss);

const rootTokens = collectTokens(baseBlocks, (s) => s === ':root');
const darkGlobalTokens = {
  ...rootTokens,
  ...collectTokens(baseBlocks, (s) => s.includes(':root') || s.includes('[data-koma-theme="dark"]')),
};
const lightGlobalTokens = {
  ...darkGlobalTokens,
  ...collectTokens(baseBlocks, (s) => s.includes('[data-koma-theme="light"]')),
};

const cashierDarkTokens = {
  ...darkGlobalTokens,
  ...collectTokens(cashierBlocks, (s) =>
    s === '.cashier-shell'
    || s === ':is(.cashier-shell, .cashier-checkout)'
    || s === '.koma-hoje'
    || (s.includes('[data-koma-theme="dark"]') && (s.includes('.cashier-shell') || s.includes('.cashier-checkout'))),
  ),
};

const cashierLightTokens = {
  ...lightGlobalTokens,
  ...collectTokens(cashierBlocks, (s) =>
    s === '.cashier-shell'
    || s === ':is(.cashier-shell, .cashier-checkout)'
    || s === '.koma-hoje'
    || (s.includes('[data-koma-theme="light"]') && (s.includes('.cashier-shell') || s.includes('.cashier-checkout')) && !s.includes('.cashier-sidebar')),
  ),
};

// Closed shift header keeps wine ink/surface in both themes
const cashierClosedHeaderTokens = {
  ...cashierLightTokens,
  ...collectTokens(cashierBlocks, (s) =>
    s === '.cashier-shell .cashier-sidebar__header[data-shift-state="closed"]'
    || s === '[data-koma-theme="light"] .cashier-shell .cashier-sidebar__header[data-shift-state="closed"]',
  ),
};

function resolveVar(rawValue, tokenMap, depth = 0) {
  if (!rawValue || depth > 12) return rawValue;
  const trimmed = rawValue.trim();
  const varMatch = trimmed.match(/^var\(\s*--([\w-]+)\s*(?:,\s*([^)]+))?\)$/);
  if (!varMatch) return trimmed;
  const [, name, fallback] = varMatch;
  if (tokenMap[name] !== undefined) {
    return resolveVar(tokenMap[name], tokenMap, depth + 1);
  }
  return fallback ? resolveVar(fallback, tokenMap, depth + 1) : undefined;
}

function parseColor(colorStr) {
  if (!colorStr) return null;
  const value = colorStr.trim().toLowerCase();

  // #rgb
  const hex3 = value.match(/^#([0-9a-f]{3})$/);
  if (hex3) {
    const [r, g, b] = hex3[1].split('').map((c) => Number.parseInt(c + c, 16));
    return { r, g, b, a: 1 };
  }

  // #rrggbb
  const hex6 = value.match(/^#([0-9a-f]{6})$/);
  if (hex6) {
    const n = Number.parseInt(hex6[1], 16);
    return { r: (n >> 16) & 255, g: (n >> 8) & 255, b: n & 255, a: 1 };
  }

  // #rrggbbaa
  const hex8 = value.match(/^#([0-9a-f]{8})$/);
  if (hex8) {
    const n = Number.parseInt(hex8[1], 16);
    return { r: (n >>> 24) & 255, g: (n >>> 16) & 255, b: (n >>> 8) & 255, a: (n & 255) / 255 };
  }

  // rgb(...) / rgba(...)
  const rgba = value.match(/^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)\s*(?:,\s*([\d.]+)\s*)?\)$/);
  if (rgba) {
    return {
      r: Number(rgba[1]),
      g: Number(rgba[2]),
      b: Number(rgba[3]),
      a: rgba[4] !== undefined ? Number(rgba[4]) : 1,
    };
  }

  return null;
}

function compositeOver(fg, bg) {
  const alpha = fg.a;
  if (alpha >= 1) return fg;
  return {
    r: Math.round(fg.r * alpha + bg.r * (1 - alpha)),
    g: Math.round(fg.g * alpha + bg.g * (1 - alpha)),
    b: Math.round(fg.b * alpha + bg.b * (1 - alpha)),
    a: 1,
  };
}

function luminance(color) {
  const channels = [color.r, color.g, color.b].map((channel) => {
    const normalized = channel / 255;
    return normalized <= 0.04045
      ? normalized / 12.92
      : ((normalized + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * channels[0] + 0.7152 * channels[1] + 0.0722 * channels[2];
}

function contrast(fgColor, bgColor) {
  const lighter = Math.max(luminance(fgColor), luminance(bgColor));
  const darker = Math.min(luminance(fgColor), luminance(bgColor));
  return (lighter + 0.05) / (darker + 0.05);
}

const failures = [];

function auditSuite(suiteName, tokenMap, checks, defaultBackdropToken = 'koma-surface-panel') {
  console.log(`\n=== ${suiteName} ===`);
  const backdropRaw = resolveVar(tokenMap[defaultBackdropToken], tokenMap);
  const backdropColor = parseColor(backdropRaw) ?? { r: 255, g: 255, b: 255, a: 1 };

  for (const check of checks) {
    const [fgName, bgName, minRatio = 4.5, customBackdrop] = check;
    const fgRaw = fgName.startsWith('#') ? fgName : resolveVar(tokenMap[fgName], tokenMap);
    const bgRaw = bgName.startsWith('#') ? bgName : resolveVar(tokenMap[bgName], tokenMap);

    if (!fgRaw || !bgRaw) {
      failures.push(`[${suiteName}] Token ausente: ${fgName} (${fgRaw}) ou ${bgName} (${bgRaw})`);
      continue;
    }

    const fgParsed = parseColor(fgRaw);
    const bgParsed = parseColor(bgRaw);
    if (!fgParsed || !bgParsed) {
      failures.push(`[${suiteName}] Cor não suportada: ${fgName}=${fgRaw} ou ${bgName}=${bgRaw}`);
      continue;
    }

    const underColor = customBackdrop
      ? (parseColor(resolveVar(tokenMap[customBackdrop], tokenMap)) ?? backdropColor)
      : backdropColor;
    const bgOpaque = compositeOver(bgParsed, underColor);
    const fgOpaque = compositeOver(fgParsed, bgOpaque);
    const ratio = contrast(fgOpaque, bgOpaque);

    console.log(`  ${fgName} (${fgRaw}) / ${bgName} (${bgRaw}): ${ratio.toFixed(2)}:1 [min ${minRatio}:1]`);
    if (ratio < minRatio) {
      failures.push(`[${suiteName}] ${fgName} em ${bgName}: ${ratio.toFixed(2)}:1 (< ${minRatio}:1)`);
    }
  }
}

// 1. Global Light Mode
auditSuite('Global Light', lightGlobalTokens, [
  ['koma-text-primary', 'koma-surface-panel'],
  ['koma-text-secondary', 'koma-surface-panel'],
  ['koma-text-muted', 'koma-surface-panel'],
  ['koma-text-subtle', 'koma-surface-panel'],
  ['koma-text-subtle', 'koma-surface-raised'],
  ['koma-accent', 'koma-surface-panel'],
  ['koma-action-text', 'koma-action-bg'],
  ['koma-accent-text', 'koma-accent-soft'],
  ['koma-success-text', 'koma-success-bg'],
  ['koma-danger-text', 'koma-danger-bg'],
  ['koma-warning-text', 'koma-warning-bg'],
  ['koma-info-text', 'koma-info-bg'],
  ['koma-table-free-action-text', 'koma-table-free-action-bg'],
  ['koma-table-occupied-action-text', 'koma-table-occupied-action-bg'],
  ['koma-stage-salon', 'koma-surface-raised'],
  ['koma-stage-digital', 'koma-surface-raised'],
  ['koma-stage-closing', 'koma-surface-raised'],
  ['koma-light-emerald-text', 'koma-surface-panel'],
  ['koma-light-blue-text', 'koma-surface-panel'],
  ['koma-light-sky-text', 'koma-surface-panel'],
  ['koma-light-cyan-text', 'koma-surface-panel'],
  ['koma-light-amber-text', 'koma-surface-panel'],
  ['koma-light-yellow-text', 'koma-surface-panel'],
  ['koma-light-orange-text', 'koma-surface-panel'],
  ['koma-light-red-text', 'koma-surface-panel'],
  ['koma-light-rose-text', 'koma-surface-panel'],
  ['koma-light-purple-text', 'koma-surface-panel'],
  ['koma-light-pink-text', 'koma-surface-panel'],
  ['koma-light-indigo-text', 'koma-surface-panel'],
  ['koma-light-neutral-text', 'koma-surface-panel'],
]);

// 2. Global Dark Mode
auditSuite('Global Dark', darkGlobalTokens, [
  ['koma-text-primary', 'koma-surface-panel'],
  ['koma-text-secondary', 'koma-surface-panel'],
  ['koma-text-muted', 'koma-surface-panel'],
  ['koma-text-subtle', 'koma-surface-panel'],
  ['koma-action-text', 'koma-action-bg'],
  ['koma-accent-text', 'koma-accent-soft'],
  ['koma-success-text', 'koma-success-bg'],
  ['koma-danger-text', 'koma-danger-bg'],
  ['koma-warning-text', 'koma-warning-bg'],
  ['koma-info-text', 'koma-info-bg'],
]);

// 3. Cashier Shell Light Mode (Sidebar + Workspace + Status)
auditSuite('Cashier Shell Light', cashierLightTokens, [
  ['koma-text-primary', 'koma-surface-canvas'],
  ['koma-text-primary', 'koma-surface-panel'],
  ['koma-text-primary', 'koma-surface-card'],
  ['koma-text-primary', 'koma-surface-raised'],
  ['koma-text-primary', 'koma-surface-input'],
  ['koma-text-primary', 'koma-surface-dialog'],
  ['koma-text-secondary', 'koma-surface-panel'],
  ['koma-text-muted', 'koma-surface-panel'],
  ['koma-text-subtle', 'koma-surface-panel'],
  ['koma-border-strong', 'koma-surface-panel', 3.0],
  ['koma-focus-ring', 'koma-surface-panel', 3.0],
  ['kc-chrome-ink', 'kc-chrome-brand'],
  ['kc-chrome-ink', 'kc-command-surface'],
  ['kc-chrome-on-selected', 'kc-chrome-selected'],
  ['kc-chrome-on-operator', 'kc-chrome-operator'],
  ['#b45309', 'koma-warning-bg', 3.0],
  ['hoje-wine-ink', 'hoje-wine-bg'],
]);

// 4. Cashier Shell Closed Shift Header (Wine KÔMA in both themes)
auditSuite('Cashier Closed Shift Header', cashierClosedHeaderTokens, [
  ['kc-closed-ink', 'kc-closed-header'],
]);

// 5. Cashier Shell Dark Mode
auditSuite('Cashier Shell Dark', cashierDarkTokens, [
  ['koma-text-primary', 'koma-surface-canvas'],
  ['koma-text-primary', 'koma-surface-panel'],
  ['koma-text-primary', 'koma-surface-card'],
  ['koma-text-primary', 'koma-surface-raised'],
  ['koma-text-secondary', 'koma-surface-card'],
  ['koma-text-muted', 'koma-surface-card'],
  ['koma-border-strong', 'koma-surface-panel', 3.0],
  ['kc-chrome-ink', 'kc-chrome-brand'],
  ['kc-chrome-on-selected', 'kc-chrome-selected'],
  ['koma-success-text', 'koma-success-bg'],
  ['koma-warning-text', 'koma-warning-bg'],
  ['koma-danger-text', 'koma-danger-bg'],
  ['koma-info-text', 'koma-info-bg'],
  ['hoje-wine-ink', 'hoje-wine-bg'],
]);

async function collectSourceFiles(directory) {
  const entries = await readdir(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...await collectSourceFiles(path));
    else if (['.css', '.ts', '.tsx'].includes(extname(entry.name))) files.push(path);
  }
  return files;
}

const cashierThemeGuardedFiles = [
  'src/components/caixa/navigation/CashierDesktopSidebar.tsx',
  'src/components/caixa/navigation/CashierMobileSidebar.tsx',
  'src/components/caixa/online-menu/OnlineOrderEmergencyControl.tsx',
];

for (const relPath of cashierThemeGuardedFiles) {
  const content = await readFile(new URL(relPath, root), 'utf8');
  if (/data-koma-theme="dark"/.test(content)) {
    failures.push(`Atributo data-koma-theme="dark" fixo encontrado em ${relPath}`);
  }
}

for (const path of await collectSourceFiles(join(rootPath, 'src'))) {
  if (path.endsWith('komaBrand.ts')) continue;
  const source = await readFile(path, 'utf8');
  const malformedOpacity = source.match(/[A-Za-z][A-Za-z0-9_\[\]#.-]*\/\d+\/\d+/g) ?? [];
  for (const value of malformedOpacity) failures.push(`Classe de opacidade inválida em ${path}: ${value}`);
  if (/transition\s*:[^;]*\b\d{3,}s\b/.test(source)) failures.push(`Transição excessiva em ${path}`);
}

if (failures.length) {
  console.error('\nAuditoria de contraste falhou:\n- ' + failures.join('\n- '));
  process.exit(1);
}

console.log('\nModo claro e escuro aprovados: contraste WCAG AA e integridade visual sem regressões conhecidas.');
