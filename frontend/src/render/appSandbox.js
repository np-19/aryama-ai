import { isDarkTheme, readFontScale, resolveColor } from './theme';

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
  const dark = isDarkTheme();
  return {
    ...Object.fromEntries(THEME_VARS.map((v) => [`--${v}`, resolveColor(`var(--${v})`)])),
    '--surface': dark ? '#262626' : resolveColor('var(--raised)'),
    '--app-surface-2': dark ? '#2f2f2f' : resolveColor('var(--panel)'),
    '--app-border': dark ? 'rgb(255 255 255 / 0.12)' : resolveColor('var(--line)'),
    '--fs': String(readFontScale()),
  };
}

const BASE_CSS = `
*,*::before,*::after{box-sizing:border-box}
html{background:var(--surface,var(--raised));color-scheme:light;height:auto}
html[data-theme="dark"]{color-scheme:dark}
@supports not selector(::-webkit-scrollbar){*{scrollbar-width:thin;scrollbar-color:color-mix(in srgb,var(--ink) 22%,transparent) transparent}}
::-webkit-scrollbar{width:10px;height:10px}
::-webkit-scrollbar-track,::-webkit-scrollbar-corner{background:transparent}
::-webkit-scrollbar-button{display:none;width:0;height:0}
::-webkit-scrollbar-thumb{min-height:32px;min-width:32px;border:3px solid transparent;border-radius:5px;background-clip:padding-box;background-color:color-mix(in srgb,var(--ink) 14%,transparent)}
:hover::-webkit-scrollbar-thumb{background-color:color-mix(in srgb,var(--ink) 26%,transparent)}
::-webkit-scrollbar-thumb:hover,::-webkit-scrollbar-thumb:active{border-width:2px;background-color:color-mix(in srgb,var(--ink) 42%,transparent)}
body{height:auto;margin:0;padding:4px 2px 12px;font:calc(14.5px * var(--fs, 1))/1.6 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Roboto,sans-serif;color:var(--ink);background:var(--surface,var(--raised));-webkit-font-smoothing:antialiased}
h1,h2,h3,h4{font-weight:600;letter-spacing:-0.015em;line-height:1.3;margin:0 0 .5em}
h1{font-size:calc(20px * var(--fs, 1))}h2{font-size:calc(17px * var(--fs, 1))}h3,h4{font-size:calc(15px * var(--fs, 1))}
p{margin:0 0 .75em}
a{color:var(--accent)}
code,pre,kbd{font-family:ui-monospace,"SFMono-Regular",Menlo,Consolas,monospace;font-size:.9em}
button{font:500 calc(13px * var(--fs, 1))/1.2 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Roboto,sans-serif;padding:7px 14px;border:1px solid var(--app-border,var(--line));border-radius:2px;background:var(--app-surface-2,var(--panel));color:var(--ink);cursor:pointer;transition:background-color .15s,border-color .15s,opacity .15s}
button:hover{background:var(--hover);border-color:var(--line-strong)}
button.primary,button[type=submit]{background:var(--accent);border-color:var(--accent);color:var(--accent-ink)}
button.primary:hover,button[type=submit]:hover{opacity:.9}
button:disabled{opacity:.45;cursor:not-allowed}
input,select,textarea{font:calc(14px * var(--fs, 1))/1.4 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Roboto,sans-serif;padding:8px 12px;border:1px solid var(--app-border,var(--line));border-radius:2px;background:var(--surface,var(--raised));color:var(--ink);transition:border-color .15s,box-shadow .15s}
input:focus,select:focus,textarea:focus{outline:none;border-color:var(--accent);box-shadow:0 0 0 2px color-mix(in srgb,var(--accent) 18%,transparent)}
input[type=range],input[type=checkbox],input[type=radio],progress{accent-color:var(--accent)}
input[type=range]{padding:0;border:0;background:none}
label{color:var(--ink-soft);font-size:calc(12.5px * var(--fs, 1));font-weight:500}
canvas,svg,img,video{max-width:100%}
table{border-collapse:collapse;width:100%;font-size:calc(13.5px * var(--fs, 1))}
th{font:500 calc(12px * var(--fs, 1))/1.4 ui-sans-serif,-apple-system,BlinkMacSystemFont,"Inter","Segoe UI",Roboto,sans-serif;color:var(--muted);text-align:left;padding:8px 10px;border-bottom:1px solid var(--app-border,var(--line))}
td{padding:9px 10px;border-bottom:1px solid color-mix(in srgb,var(--line) 60%,transparent)}
hr{border:0;border-top:1px solid var(--app-border,var(--line))}
`;

const bridge = (token) => `(function(){
var T=${JSON.stringify(token)},fontsIn=false;
function send(m){m.__aryama=T;try{parent.postMessage(m,'*')}catch(e){}}
function mem(){var d=Object.create(null);return{getItem:function(k){k=String(k);return k in d?d[k]:null},setItem:function(k,v){d[String(k)]=String(v)},removeItem:function(k){delete d[String(k)]},clear:function(){d=Object.create(null)},key:function(i){var k=Object.keys(d);return i<k.length?k[i]:null},get length(){return Object.keys(d).length}}}
['localStorage','sessionStorage'].forEach(function(n){try{window[n].length}catch(e){try{Object.defineProperty(window,n,{value:mem(),configurable:true})}catch(_){}}});
window.aryama={canReply:true,mode:'open',reply:function(t){send({type:'reply',text:String(t==null?'':t).slice(0,4000)})}};
addEventListener('error',function(e){send({type:'error',message:String(e.message||'Script error')})});
addEventListener('unhandledrejection',function(e){var r=e.reason;send({type:'error',message:String(r&&r.message||r)})});
addEventListener('message',function(e){if(e.source!==parent)return;var d=e.data||{};if(d.__aryama!==T)return;
if(d.type==='theme'){var r=document.documentElement;r.setAttribute('data-theme',d.dark?'dark':'light');for(var k in d.vars)r.style.setProperty(k,d.vars[k])}
if(d.type==='interaction'){window.aryama.canReply=Boolean(d.canReply);window.aryama.mode=d.mode||'open';try{dispatchEvent(new CustomEvent('aryama:interaction',{detail:{canReply:window.aryama.canReply,mode:window.aryama.mode}}))}catch(_){}}
if(d.type==='fonts'&&window.FontFace&&!fontsIn){fontsIn=true;(d.fonts||[]).forEach(function(f){try{new FontFace(f.family,f.data,f.desc).load().then(function(x){document.fonts.add(x)})}catch(_){}})}});
var last=0;function h(){var b=document.body;if(!b)return;var cs=getComputedStyle(b),top=b.getBoundingClientRect().top,padB=parseFloat(cs.paddingBottom||0)+parseFloat(cs.marginBottom||0),v=0;if(b.children.length){for(var i=0;i<b.children.length;i++){var el=b.children[i],er=el.getBoundingClientRect();if(er.height>0||er.width>0){var ecs=getComputedStyle(el);var bot=er.bottom-top+parseFloat(ecs.marginBottom||0);if(bot>v)v=bot}}v=Math.ceil(v+padB)}if(!v)v=Math.ceil(b.getBoundingClientRect().height+parseFloat(cs.marginBottom||0));if(v!==last&&v>0){last=v;send({type:'height',h:v})}}
function watch(){if(!document.body)return;if(window.ResizeObserver)new ResizeObserver(h).observe(document.body);if(window.MutationObserver)new MutationObserver(h).observe(document.body,{childList:true,subtree:true,attributes:true});h()}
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
