#!/usr/bin/env node
// Screenshot suite for rich blocks: drives headless Chrome over the DevTools
// protocol (no npm dependencies) through /render-preview.html in every theme,
// block palette and width that matters, plus the EXPAND modal and an answered
// choices block. Compares each shot with the saved baseline.
//
//   npm run dev                 # in another terminal
//   npm run shots               # take shots, compare with .screenshots/baseline
//   npm run shots -- --update   # accept the current shots as the new baseline
//
// Options: --url http://localhost:5173  --only dark  (substring filter on names)
// Shots go to .screenshots/current/<name>.png (gitignored). Baselines depend on
// the machine's fonts and Chrome version, so they stay local too.
// Animations are off (prefers-reduced-motion) and app-block iframes are blanked,
// so identical pages give identical bytes; a changed shot is reported by name,
// to look at by eye.
// CHROME=/path/to/chrome overrides the browser.

import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const flag = (name) => args.includes(`--${name}`);
const opt = (name, fallback) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const BASE = opt('url', 'http://localhost:5173');
const ONLY = opt('only', '');
const OUT = join(root, '.screenshots', 'current');
const BASELINE = join(root, '.screenshots', 'baseline');

// name, query string, viewport width
const PAGES = [
  ['light-soft', 'theme=light&blocks=soft&accent=soft', 1000],
  ['dark-rich', 'theme=dark&blocks=rich&accent=soft', 1000],
  ['light-mono', 'theme=light&blocks=mono&accent=mono', 1000],
  ['light-soft-400', 'theme=light&blocks=soft&accent=soft&width=400', 440],
  ['dark-soft-400', 'theme=dark&blocks=soft&accent=soft&width=400', 440]
];

// Extra states, each on the light-soft page. `run` is evaluated in the page and
// returns false when it found nothing to act on.
const STATES = [
  [
    'expand-modal',
    `(() => {
      const b = [...document.querySelectorAll('.ledger-block[data-kind="chart"] button')]
        .find((el) => (el.getAttribute('aria-label') || el.textContent || '').trim().toLowerCase() === 'expand');
      if (!b) return false;
      b.click();
      return true;
    })()`,
    { viewportOnly: true }
  ],
  [
    'choices-answered',
    `(() => {
      const opt = document.querySelector('.ledger-block[data-kind="choices"] button:not([data-testid])');
      if (!opt) return false;
      opt.click();
      return true;
    })()`,
    {}
  ]
];

const findChrome = () => {
  if (process.env.CHROME) return process.env.CHROME;
  const candidates = [
    '/usr/bin/google-chrome',
    '/usr/bin/chromium',
    '/usr/bin/chromium-browser',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
  ];
  return candidates.find((p) => existsSync(p));
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function launch(chromePath) {
  const profile = mkdtempSync(join(tmpdir(), 'render-shots-'));
  const proc = spawn(
    chromePath,
    [
      '--headless=new',
      '--remote-debugging-port=0',
      `--user-data-dir=${profile}`,
      '--hide-scrollbars',
      '--force-color-profile=srgb',
      '--disable-gpu',
      '--no-first-run',
      '--no-default-browser-check',
      'about:blank'
    ],
    { stdio: ['ignore', 'ignore', 'pipe'] }
  );
  const wsUrl = await new Promise((resolve, reject) => {
    let buf = '';
    const timer = setTimeout(() => reject(new Error('Chrome did not start in 15 s')), 15000);
    proc.stderr.on('data', (d) => {
      buf += d;
      const m = buf.match(/DevTools listening on (ws:\/\/\S+)/);
      if (m) {
        clearTimeout(timer);
        resolve(m[1]);
      }
    });
    proc.on('exit', (code) => reject(new Error(`Chrome exited (${code})`)));
  });
  const ws = new WebSocket(wsUrl);
  await new Promise((resolve, reject) => {
    ws.onopen = resolve;
    ws.onerror = reject;
  });
  let id = 0;
  const pending = new Map();
  const listeners = new Set();
  ws.onmessage = (event) => {
    const msg = JSON.parse(event.data);
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) reject(new Error(msg.error.message));
      else resolve(msg.result);
    } else if (msg.method) {
      listeners.forEach((fn) => fn(msg));
    }
  };
  const send = (method, params = {}, sessionId) =>
    new Promise((resolve, reject) => {
      id += 1;
      pending.set(id, { resolve, reject });
      ws.send(JSON.stringify({ id, method, params, sessionId }));
    });
  const close = () => {
    try {
      ws.close();
    } catch {
      /* already closed */
    }
    proc.kill();
    // Chrome may still hold files in the profile for a moment.
    setTimeout(() => rmSync(profile, { recursive: true, force: true }), 500);
  };
  return { send, listeners, close };
}

async function openPage(browser, url, width) {
  const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
  const { sessionId } = await browser.send('Target.attachToTarget', { targetId, flatten: true });
  const send = (method, params) => browser.send(method, params, sessionId);
  await send('Page.enable');
  await send('Runtime.enable');
  const errors = [];
  const onEvent = (msg) => {
    if (msg.sessionId !== sessionId) return;
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push(msg.params.exceptionDetails?.exception?.description || msg.params.exceptionDetails?.text);
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      errors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '));
    }
  };
  browser.listeners.add(onEvent);
  await send('Emulation.setDeviceMetricsOverride', {
    width,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false
  });
  await send('Emulation.setEmulatedMedia', {
    features: [{ name: 'prefers-reduced-motion', value: 'reduce' }]
  });
  const loaded = new Promise((resolve) => {
    const fn = (msg) => {
      if (msg.sessionId === sessionId && msg.method === 'Page.loadEventFired') {
        browser.listeners.delete(fn);
        resolve();
      }
    };
    browser.listeners.add(fn);
  });
  await send('Page.navigate', { url });
  await loaded;
  const evaluate = async (expression) =>
    (await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })).result
      ?.value;
  await evaluate('document.fonts.ready.then(() => true)');
  // App blocks run live, model-written code (the preview's bouncing ball), which
  // never gives the same pixels twice: keep their frame, blank the iframe.
  await evaluate(`(() => {
    const st = document.createElement('style');
    st.textContent = '.ledger-block[data-kind="app"] iframe { visibility: hidden !important; height: 240px !important; }';
    document.head.appendChild(st);
    return true;
  })()`);
  await sleep(1200); // lazy renderers (mermaid, KaTeX, code highlighting) settle
  // Wait until the page height holds still (sandboxed app iframes size themselves late).
  const settle = async () => {
    let last = -1;
    for (let i = 0; i < 20; i++) {
      const h = await evaluate('document.documentElement.scrollHeight');
      if (h === last) return;
      last = h;
      await sleep(400);
    }
  };
  const shoot = async ({ viewportOnly = false } = {}) => {
    await settle();
    let clip;
    if (!viewportOnly) {
      const h = await evaluate('Math.ceil(document.documentElement.scrollHeight)');
      clip = { x: 0, y: 0, width, height: h, scale: 1 };
    }
    const { data } = await send('Page.captureScreenshot', {
      format: 'png',
      captureBeyondViewport: !viewportOnly,
      ...(clip ? { clip } : {})
    });
    return Buffer.from(data, 'base64');
  };
  const close = async () => {
    browser.listeners.delete(onEvent);
    await browser.send('Target.closeTarget', { targetId });
  };
  return { evaluate, shoot, close, errors };
}

async function main() {
  try {
    const res = await fetch(`${BASE}/render-preview.html`);
    if (!res.ok) throw new Error(String(res.status));
  } catch {
    console.error(`No preview at ${BASE}/render-preview.html. Start it with: npm run dev`);
    process.exit(2);
  }
  const chrome = findChrome();
  if (!chrome) {
    console.error('Chrome not found. Set CHROME=/path/to/chrome.');
    process.exit(2);
  }
  mkdirSync(OUT, { recursive: true });
  if (flag('update')) mkdirSync(BASELINE, { recursive: true });

  const browser = await launch(chrome);
  const results = [];
  const record = (name, png, errors) => {
    writeFileSync(join(OUT, `${name}.png`), png);
    const basePath = join(BASELINE, `${name}.png`);
    let status;
    if (flag('update')) {
      writeFileSync(basePath, png);
      status = 'saved';
    } else if (!existsSync(basePath)) {
      status = 'new';
    } else {
      status = readFileSync(basePath).equals(png) ? 'same' : 'CHANGED';
    }
    results.push({ name, status, errors });
  };

  try {
    for (const [name, query, width] of PAGES) {
      if (ONLY && !name.includes(ONLY)) continue;
      const page = await openPage(browser, `${BASE}/render-preview.html?${query}`, width);
      record(name, await page.shoot(), page.errors);
      await page.close();
    }
    for (const [name, script, shotOpts] of STATES) {
      if (ONLY && !name.includes(ONLY)) continue;
      const page = await openPage(browser, `${BASE}/render-preview.html?${PAGES[0][1]}`, 1000);
      const acted = await page.evaluate(script);
      if (!acted) {
        results.push({ name, status: 'SKIPPED (nothing to act on)', errors: page.errors });
      } else {
        await sleep(400);
        record(name, await page.shoot(shotOpts), page.errors);
      }
      await page.close();
    }
  } finally {
    browser.close();
  }

  let failed = false;
  for (const { name, status, errors } of results) {
    console.log(`${status.padEnd(8)} ${name}`);
    for (const e of errors) {
      failed = true;
      console.log(`         console error: ${String(e).split('\n')[0]}`);
    }
    if (status === 'CHANGED' || status.startsWith('SKIPPED')) failed = true;
  }
  console.log(`\nShots in ${OUT}`);
  process.exit(failed ? 1 : 0);
}

main().catch((err) => {
  console.error(err);
  process.exit(2);
});
