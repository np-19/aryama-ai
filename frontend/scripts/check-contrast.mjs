#!/usr/bin/env node
/**
 * Guards the text-token contrast budget. Run with `npm run check:contrast`.
 * Fails if any text token drops below its WCAG AA target on any surface.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const here = dirname(fileURLToPath(import.meta.url));
const css = readFileSync(join(here, '..', 'src', 'index.css'), 'utf8');

const block = (selector) => {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = css.match(new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`));
  if (!match) throw new Error(`Missing CSS block: ${selector}`);
  const tokens = {};
  for (const line of match[1].split('\n')) {
    const decl = line.match(/--([\w-]+)\s*:\s*(#[0-9a-fA-F]{6})\s*;/);
    if (decl) tokens[decl[1]] = decl[2].toLowerCase();
  }
  return tokens;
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
  { name: 'light', tokens: block(':root') },
  { name: 'dark', tokens: block('[data-theme="dark"]') }
];

const SURFACES = ['canvas', 'panel', 'raised'];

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
    const foreground = theme.tokens[token];
    if (!foreground) {
      console.error(`✗ ${theme.name}: missing --${token}`);
      failures += 1;
      continue;
    }
    for (const surface of SURFACES) {
      const background = theme.tokens[surface];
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

if (failures > 0) {
  console.error(`\n${failures} contrast check(s) failed.`);
  process.exit(1);
}

console.log('\nAll text tokens meet their contrast budget.');
