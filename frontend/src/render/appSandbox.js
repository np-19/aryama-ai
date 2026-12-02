import { isDarkTheme, resolveColor } from './theme';

// The page a ```app block runs in: an iframe with sandbox="allow-scripts" and no
// allow-same-origin, so it has an opaque origin and can't reach the app, its
// cookies, storage or the user's data. A CSP in the page allows inline code and
// scripts/styles from three public CDNs only: no fetch/XHR, no other hosts.
//
// A small bridge script, injected first, talks to the block over postMessage
// (every message carries a per-block token):
//   page → app  {type:'ready'} {type:'height', h} {type:'reply', text} {type:'error', message}
//   app → page  {type:'theme', vars, dark} {type:'fonts', fonts:[{family, data, desc}]}
// localStorage/sessionStorage are replaced by in-memory stand-ins (the opaque
// origin would throw), and `aryama.reply(text)` sends the user's next message.

export const APP_CDNS = ['https://cdn.jsdelivr.net', 'https://unpkg.com', 'https://cdnjs.cloudflare.com'];

const CSP = [
  "default-src 'none'",
  `script-src 'unsafe-inline' 'unsafe-eval' ${APP_CDNS.join(' ')}`,
  `style-src 'unsafe-inline' ${APP_CDNS.join(' ')}`,
  "img-src data: blob:",
  `font-src data: ${APP_CDNS.join(' ')}`,
  "media-src data: blob:",
  "connect-src 'none'",
  "worker-src blob:",
  "frame-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
].join('; ');

const THEME_VARS = [
  'canvas', 'panel', 'raised', 'ink', 'ink-soft', 'muted', 'note', 'faint', 'line', 'line-strong',
  'hover', 'accent', 'accent-ink', 'accent-tint', 'c1', 'c2', 'c3', 'c4', 'c5', 'ok', 'now',
  'warning', 'danger', 'success',
];

// The app's theme colours, resolved (the page can't see the app's variables).
export function readThemeVars() {
  return Object.fromEntries(THEME_VARS.map((v) => [`--${v}`, resolveColor(`var(--${v})`)]));
}

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html{background:var(--canvas);color-scheme:light}
html[data-theme="dark"]{color-scheme:dark}
body{margin:0;padding:6px 2px 10px;font:14.5px/1.6 "IBM Plex Sans",ui-sans-serif,system-ui,-apple-system,"Segoe UI",sans-serif;color:var(--ink);background:var(--canvas)}
h1,h2,h3,h4{font-weight:500;line-height:1.3;margin:0 0 .5em}
h1{font-size:20px}h2{font-size:17px}h3,h4{font-size:15px}
p{margin:0 0 .75em}
a{color:var(--accent)}
code,pre,kbd{font-family:"IBM Plex Mono",ui-monospace,Menlo,monospace;font-size:.92em}
button{font:500 11px/1 "IBM Plex Mono",ui-monospace,Menlo,monospace;letter-spacing:.1em;text-transform:uppercase;padding:8px 12px;border:1px solid var(--line-strong);border-radius:2px;background:var(--raised);color:var(--ink);cursor:pointer;transition:border-color .15s}
button:hover{border-color:var(--accent)}
button.primary,button[type=submit]{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
button:disabled{opacity:.45;cursor:not-allowed}
input,select,textarea{font:14px/1.4 "IBM Plex Sans",ui-sans-serif,system-ui,sans-serif;padding:6px 10px;border:1px solid var(--line);border-radius:2px;background:var(--raised);color:var(--ink)}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--accent)}
input[type=range],input[type=checkbox],input[type=radio],progress{accent-color:var(--accent)}
input[type=range]{padding:0;border:0;background:none}
label{color:var(--muted);font-size:13px}
canvas,svg,img,video{max-width:100%}
table{border-collapse:collapse;width:100%;font-size:13px}
th{font:500 11px/1.4 "IBM Plex Mono",ui-monospace,monospace;letter-spacing:.1em;text-transform:uppercase;color:var(--muted);text-align:left;padding:6px 8px;border-bottom:1px solid var(--line-strong)}
td{padding:6px 8px;border-bottom:1px solid var(--line)}
hr{border:0;border-top:1px solid var(--line)}
`;

const bridge = (token) => `(function(){
var T=${JSON.stringify(token)},fontsIn=false;
function send(m){m.__aryama=T;try{parent.postMessage(m,'*')}catch(e){}}
function mem(){var d=Object.create(null);return{getItem:function(k){k=String(k);return k in d?d[k]:null},setItem:function(k,v){d[String(k)]=String(v)},removeItem:function(k){delete d[String(k)]},clear:function(){d=Object.create(null)},key:function(i){var k=Object.keys(d);return i<k.length?k[i]:null},get length(){return Object.keys(d).length}}}
['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(_){}}});
window.aryama={reply:function(t){send({type:'reply',text:String(t==null?'':t).slice(0,4000)})}};
addEventListener('error',function(e){send({type:'error',message:String(e.message||'Script error')})});
addEventListener('unhandledrejection',function(e){var r=e.reason;send({type:'error',message:String(r&&r.message||r)})});
addEventListener('message',function(e){if(e.source!==parent)return;var d=e.data||{};if(d.__aryama!==T)return;
if(d.type==='theme'){var r=document.documentElement;r.setAttribute('data-theme',d.dark?'dark':'light');for(var k in d.vars)r.style.setProperty(k,d.vars[k])}
if(d.type==='fonts'&&window.FontFace&&!fontsIn){fontsIn=true;(d.fonts||[]).forEach(function(f){try{new FontFace(f.family,f.data,f.desc).load().then(function(x){document.fonts.add(x)})}catch(_){}})}});
var last=0;function h(){var b=document.body;if(!b)return;var r=b.getBoundingClientRect(),cs=getComputedStyle(b);var v=Math.ceil(r.bottom+window.scrollY+parseFloat(cs.marginBottom||0));if(v!==last){last=v;send({type:'height',h:v})}}
function watch(){if(!document.body)return;if(window.ResizeObserver)new ResizeObserver(h).observe(document.body);h()}
if(document.body)watch();else addEventListener('DOMContentLoaded',watch);
addEventListener('load',h);setTimeout(h,50);
send({type:'ready'});
})();`;

const rootStyle = (vars) =>
  `:root{${Object.entries(vars || {})
    .map(([k, v]) => `${k}:${String(v).replace(/[;{}<>]/g, '')}`)
    .join(';')}}`;

// The full srcdoc for one block. The model's code may be a fragment or a whole document.
export function buildAppDocument(code, { token, vars = {}, dark = false } = {}) {
  const head = `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${CSP}">` +
    `<meta name="viewport" content="width=device-width,initial-scale=1">` +
    `<style>${rootStyle(vars)}${BASE_CSS}</style><script>${bridge(token)}</script>`;
  const src = String(code || '');
  const theme = dark ? 'dark' : 'light';
  if (/<head[\s>]/i.test(src)) {
    return src.replace(/<html\b([^>]*)>/i, `<html$1 data-theme="${theme}">`).replace(/<head\b[^>]*>/i, (m) => `${m}${head}`);
  }
  if (/<html[\s>]/i.test(src)) {
    return src.replace(/<html\b([^>]*)>/i, (m, attrs) => `<html${attrs} data-theme="${theme}"><head>${head}</head>`);
  }
  return `<!DOCTYPE html><html data-theme="${theme}"><head>${head}</head><body>${src}</body></html>`;
}

export const currentTheme = () => ({ vars: readThemeVars(), dark: isDarkTheme() });

// IBM Plex for the page, sent as bytes: the opaque origin can't load the app's font files.
const FONT_FILES = [
  { family: 'IBM Plex Sans', url: '/fonts/ibm-plex-sans-latin.woff2', desc: { weight: '400 600' } },
  { family: 'IBM Plex Mono', url: '/fonts/ibm-plex-mono-400-latin.woff2', desc: { weight: '400' } },
  { family: 'IBM Plex Mono', url: '/fonts/ibm-plex-mono-500-latin.woff2', desc: { weight: '500' } },
];
let fontsPromise = null;
export function loadAppFonts() {
  if (typeof fetch === 'undefined') return Promise.resolve([]);
  fontsPromise ||= Promise.all(
    FONT_FILES.map((f) =>
      fetch(f.url)
        .then((r) => (r.ok ? r.arrayBuffer() : null))
        .then((data) => (data ? { family: f.family, desc: f.desc, data } : null))
        .catch(() => null)
    )
  ).then((list) => list.filter(Boolean));
  return fontsPromise;
}

export const newToken = () =>
  typeof crypto !== 'undefined' && crypto.randomUUID
    ? crypto.randomUUID()
    : `${Date.now().toString(36)}${Math.random().toString(36).slice(2)}`;
