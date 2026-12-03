import { resolveColor } from './theme';

// Download a drawing as .svg or .png. Theme variables and currentColor are
// replaced by the colours currently on screen, so the file looks the same
// outside the app.

const fileName = (title, ext) =>
  `${String(title || 'drawing').trim().replace(/[^\w.-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60) || 'drawing'}.${ext}`;

function save(blob, name) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// The <svg> markup with var(--x) and currentColor resolved, and pixel size set.
export function standaloneSvg(svgMarkup, { width, height } = {}) {
  const ink = resolveColor('var(--ink)');
  let out = String(svgMarkup)
    .replace(/var\(\s*(--[\w-]+)\s*(?:,[^)]*)?\)/g, (_, name) => resolveColor(`var(${name})`))
    .replace(/currentColor/g, ink);
  out = out.replace(/^<svg\b([^>]*)>/, (_, rawAttrs) => {
    let attrs = rawAttrs
      .replace(/\s+\b(?:width|height)\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
      .replace(/(\bstyle\s*=\s*")([^"]*)"/i, (_m, pre, css) => `${pre}${css.replace(/max-width\s*:[^;]+;?/gi, '')}"`);
    if (!/\bxmlns\s*=/.test(attrs)) attrs = ` xmlns="http://www.w3.org/2000/svg"${attrs}`;
    if (width && height) attrs = ` width="${Math.round(width)}" height="${Math.round(height)}"${attrs}`;
    return `<svg${attrs}>`;
  });
  return out;
}

const csvCell = (value) => {
  const s = value === null || value === undefined ? '' : String(value);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

export function toCsv(columns = [], rows = []) {
  const lines = [];
  if (columns.some((c) => String(c ?? '').trim())) {
    lines.push(columns.map(csvCell).join(','));
  }
  for (const row of rows) {
    lines.push((row || []).map(csvCell).join(','));
  }
  return lines.join('\r\n');
}

// Any text file (a patch, one source file). `name` is used as given when it has
// an extension, else it becomes a safe file name with `ext`.
export function downloadText(text, name, { ext = 'txt', type = 'text/plain' } = {}) {
  const file = /\.[\w-]+$/.test(String(name || '')) ? String(name).split('/').pop() : fileName(name, ext);
  save(new Blob([text], { type: `${type};charset=utf-8` }), file);
}

export function downloadBlob(blob, name) {
  save(blob, name);
}

export function downloadCsv(columns, rows, title) {
  save(new Blob([toCsv(columns, rows)], { type: 'text/csv;charset=utf-8' }), fileName(title || 'data', 'csv'));
}

export function downloadSvg(svgMarkup, size, title) {
  save(new Blob([standaloneSvg(svgMarkup, size)], { type: 'image/svg+xml' }), fileName(title, 'svg'));
}

export function downloadPng(svgMarkup, { width, height }, title, scale = 2) {
  const w = Math.max(1, Math.round(width || 600));
  const h = Math.max(1, Math.round(height || 400));
  const url = URL.createObjectURL(
    new Blob([standaloneSvg(svgMarkup, { width: w, height: h })], { type: 'image/svg+xml' })
  );
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => {
      const canvas = document.createElement('canvas');
      canvas.width = w * scale;
      canvas.height = h * scale;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = resolveColor('var(--canvas)', '#ffffff');
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => {
        if (blob) {
          save(blob, fileName(title, 'png'));
          resolve();
        } else reject(new Error('PNG export failed'));
      }, 'image/png');
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('PNG export failed'));
    };
    img.src = url;
  });
}
