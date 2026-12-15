#!/usr/bin/env node
/**
 * Guards the text-token contrast budget. Run with `npm run check:contrast`.
 * Fails if any text token, or the app accent in any palette (as text on every
 * surface, and under --accent-ink), drops below its WCAG AA target in any theme.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', 'src', 'index.css'), 'utf8');

// Every rule, keyed by each selector in its list, so `:root, [data-x="mono"]` is found by either.
const RULES = new Map();
for (const [, selectorList, body] of css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
  const tokens = {};
  for (const decl of body.matchAll(/--([\w-]+)\s*:\s*([^;]+);/g)) tokens[decl[1]] = decl[2].trim();
  for (const selector of selectorList.split(',')) {
    const key = selector.trim();
    RULES.set(key, { ...(RULES.get(key) || {}), ...tokens });
  }
}

const block = (selector) => {
  const tokens = RULES.get(selector);
  if (!tokens) throw new Error(`Missing CSS block: ${selector}`);
  return tokens;
};

// Resolve `var(--x)` chains against a token set; only #rrggbb values are checkable.
const resolve = (tokens, name) => {
  let value = tokens[name];
  for (let depth = 0; value && depth < 8; depth += 1) {
    const ref = value.match(/^var\(--([\w-]+)\)$/);
    if (!ref) break;
    value = tokens[ref[1]];
  }
  return /^#[0-9a-fA-F]{6}$/.test(value || '') ? value.toLowerCase() : null;
};

const luminance = (hex) => {
  const channels = [1, 3, 5].map((index) => parseInt(hex.slice(index, index + 2), 16) / 255);
  const linear = channels.map((value) =>
    value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
};

const ratio = (foreground, background) => {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
};

const THEMES = [
  { name: 'light', tokens: block(':root'), paletteScope: '' },
  { name: 'dark', tokens: { ...block(':root'), ...block('[data-theme="dark"]') }, paletteScope: '[data-theme="dark"] ' }
];

const SURFACES = ['canvas', 'panel', 'raised', 'featured'];

// token -> minimum ratio on every surface
const BUDGET = {
  ink: 7,
  'ink-soft': 4.5,
  muted: 4.5,
  note: 4.5
};

let failures = 0;

for (const theme of THEMES) {
  for (const [token, minimum] of Object.entries(BUDGET)) {
    const foreground = resolve(theme.tokens, token);
    if (!foreground) {
      console.error(`✗ ${theme.name}: missing --${token}`);
      failures += 1;
      continue;
    }
    for (const surface of SURFACES) {
      const background = resolve(theme.tokens, surface);
      const value = ratio(foreground, background);
      const ok = value >= minimum;
      if (!ok) failures += 1;
      console.log(
        `${ok ? '✓' : '✗'} ${theme.name.padEnd(5)} --${token.padEnd(8)} on ${surface.padEnd(6)} ` +
          `${value.toFixed(2)} (min ${minimum})`
      );
    }
  }
}

// Code surfaces (code blocks, raw output) carry their own text and background tokens.
for (const theme of THEMES) {
  for (const [token, minimum] of [['code-ink', 7], ['code-muted', 4.5]]) {
    for (const surface of ['code-bg', 'code-panel']) {
      const foreground = resolve(theme.tokens, token);
      const background = resolve(theme.tokens, surface);
      const value = foreground && background ? ratio(foreground, background) : 0;
      const ok = value >= minimum;
      if (!ok) failures += 1;
      console.log(`${ok ? '✓' : '✗'} ${theme.name.padEnd(5)} --${token} on ${surface.padEnd(10)} ${value.toFixed(2)} (min ${minimum})`);
    }
  }
}

// App accent: used as link text on every surface, and as a fill under --accent-ink.
const APP_PALETTES = ['bw', 'mono', 'soft', 'rich'];
const check = (label, foreground, background, minimum) => {
  if (!foreground || !background) {
    console.error(`✗ ${label}: unresolved colour`);
    failures += 1;
    return;
  }
  const value = ratio(foreground, background);
  const ok = value >= minimum;
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} ${label.padEnd(42)} ${value.toFixed(2)} (min ${minimum})`);
};

const ACCENTS = ['blue', 'teal', 'green', 'amber', 'orange', 'rose', 'purple'];

for (const theme of THEMES) {
  for (const palette of APP_PALETTES) {
    const selector = `[data-app-palette="${palette}"]`;
    // Dark palettes inherit light values unless the dark rule overrides them (mono uses var() refs).
    const darkRule = theme.paletteScope ? RULES.get(`${theme.paletteScope}${selector}`) || {} : {};
    // B&W and Mono ignore the hue; soft and rich are checked for every hue.
    const isNeutral = palette === 'bw' || palette === 'mono';
    for (const hue of isNeutral ? ['blue'] : ACCENTS) {
      const hueSelector = `[data-accent="${hue}"]`;
      const darkHue = theme.paletteScope ? RULES.get(`${theme.paletteScope}${hueSelector}`) || {} : {};
      const tokens = { ...theme.tokens, ...block(hueSelector), ...darkHue, ...block(selector), ...darkRule };
      const accent = resolve(tokens, 'accent');
      const accentInk = resolve(tokens, 'accent-ink');
      const name = isNeutral ? `${theme.name} ${palette}` : `${theme.name} ${palette} ${hue}`;
      for (const surface of SURFACES) {
        check(`${name} --accent on ${surface}`, accent, resolve(tokens, surface), 4.5);
      }
      check(`${name} --accent-ink on --accent`, accentInk, accent, 4.5);
    }
  }
}

// Code colours, on the code sheet and on every surface a code block can sit on.
for (const theme of THEMES) {
  for (const kind of ['keyword', 'string', 'number', 'function', 'type', 'tag']) {
    for (const surface of ['code-bg', ...SURFACES]) {
      check(`${theme.name} --syn-${kind} on ${surface}`, resolve(theme.tokens, `syn-${kind}`), resolve(theme.tokens, surface), 4.5);
    }
  }
}

if (failures > 0) {
  console.error(`\n${failures} contrast check(s) failed.`);
  process.exit(1);
}

console.log('\nAll text and accent tokens meet their contrast budget.');
