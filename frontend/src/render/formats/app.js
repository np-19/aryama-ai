// ```app — a small runnable page (HTML, CSS, JS) for the sandbox.
// An optional first line `title: …`, else the page's <title>, names it.
// → {title, code, warnings}
export function parseApp(lines) {
  const body = [...(lines || [])].map((l) => String(l ?? '').replace(/\r$/, ''));
  let title;
  const first = body.findIndex((l) => l.trim());
  const tm = first >= 0 ? body[first].match(/^\s*title\s*:\s*(.+)$/i) : null;
  if (tm) {
    title = tm[1].trim();
    body.splice(first, 1);
  }
  const code = body.join('\n').trim();
  if (!title) {
    const t = code.match(/<title[^>]*>([^<]*)<\/title>/i);
    title = t ? t[1].trim() || undefined : undefined;
  }
  return { title, code, warnings: code ? [] : ['empty app'] };
}
