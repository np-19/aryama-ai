// Render eval, step 2 (pure part): check model replies with the real block parser.
// Input rows come from backend/evals/render_eval/run.py. No I/O here; see renderEval.js.
import { splitFences } from '../src/render/parseFences.js';
import { hasBlockContent, parseBlock, isBlockLang } from '../src/render/formats/index.js';

export const KINDS = ['chart', 'compare', 'stats', 'timeline', 'choices', 'form', 'ui', 'diagram', 'mermaid', 'svg', 'app', 'diff', 'files'];
const APP_KINDS = new Set(['steps', 'sources', 'approval']);

// Rough token count, same rule as the backend (chars / 4).
export const estTokens = (text) => Math.round(String(text || '').length / 4);

// Does the parsed block have enough content to render something useful?
export function hasContent(model) {
  switch (model?.kind) {
    case 'chart': return (model.columns?.length || 0) >= 2 && (model.rows?.length || 0) >= 1;
    case 'compare': return (model.rows?.length || 0) >= 2;
    case 'stats': return (model.items?.length || 0) >= 1;
    case 'timeline': return (model.groups?.length || 0) >= 1;
    case 'choices': return (model.options?.length || 0) >= 2;
    case 'form': return (model.fields?.length || 0) >= 1;
    // Newer kinds (ui, mermaid, svg, app, diff, files): the app's own rule.
    default: return hasBlockContent(model);
  }
}

// One reply → the blocks in it and the problems found.
export function checkReply(reply) {
  const segs = splitFences(reply.text || '');
  const blocks = [];
  const appFences = [];
  segs.forEach((seg) => {
    if (seg.t !== 'block') return;
    if (APP_KINDS.has(seg.lang)) { appFences.push(seg.lang); return; }
    if (!isBlockLang(seg.lang)) return;
    // A finished reply: read every line of an unclosed fence, as the UI does.
    const model = parseBlock(seg, { partial: false });
    const problems = [];
    if (!seg.closed) problems.push('unclosed fence');
    problems.push(...(model.warnings || []));
    if (!hasContent(model)) problems.push('no content');
    if (seg.lang === 'form' && (model.fields || []).some((f) => typeof f.default === 'string' && /\brequired\b/i.test(f.default))) {
      problems.push('unparsed required/hint in default');
    }
    const source = seg.lines.join('\n');
    blocks.push({ kind: seg.lang, arg: seg.arg || '', ok: problems.length === 0, problems, tokens: estTokens(source), source });
  });
  const mdText = segs.filter((s) => s.t === 'md').map((s) => s.text).join('\n');
  return {
    blocks,
    appFences,
    // A markdown table next to a block usually repeats the block's data.
    mdTable: blocks.length > 0 && /^\s*\|.*\|\s*$\n^\s*\|[\s:|-]+\|\s*$/m.test(mdText),
    // Plain numbers wrapped in math: $1,940$.
    mathNumbers: (mdText.match(/\$\s*-?[\d,]+(?:\.\d+)?\s*\$/g) || []).length,
  };
}

const pct = (n, d) => (d ? Math.round((n / d) * 100) : null);

// All replies → per-model summary plus the per-prompt rows and the failures.
export function summarize(replies) {
  const models = {};
  const rows = [];
  const failures = [];
  for (const reply of replies) {
    const m = (models[reply.model] ||= {
      replies: 0, errors: 0, calls: 0, outTokens: 0, plain: 0, unwanted: 0, appFences: 0, mdTables: 0, mathNumbers: 0,
      pythonForChart: 0, byKind: Object.fromEntries(KINDS.map((k) => [k, { prompts: 0, used: 0, success: 0, blocks: 0, clean: 0, tokens: 0 }])),
    });
    m.replies += 1;
    m.calls += Number(reply.usage?.llm_calls || 0);
    m.outTokens += Number(reply.usage?.output_tokens || 0);
    if (reply.error) {
      m.errors += 1;
      failures.push({ model: reply.model, id: reply.id, kind: '—', problems: [`model error: ${String(reply.error).slice(0, 200)}`] });
      rows.push({ model: reply.model, id: reply.id, expect: reply.expect, got: 'error', ok: false, ms: reply.ms, tools: reply.tools || [] });
      continue;
    }
    const r = checkReply(reply);
    m.appFences += r.appFences.length;
    m.mdTables += r.mdTable ? 1 : 0;
    m.mathNumbers += r.mathNumbers;
    for (const b of r.blocks) {
      const k = m.byKind[b.kind];
      k.blocks += 1;
      k.clean += b.ok ? 1 : 0;
      k.tokens += b.tokens;
      if (!b.ok) failures.push({ model: reply.model, id: reply.id, kind: b.kind, problems: b.problems, source: b.source });
    }
    const kinds = r.blocks.map((b) => b.kind);
    let ok;
    if (reply.expect === 'none') {
      m.plain += 1;
      ok = kinds.length === 0;
      if (!ok) m.unwanted += 1;
    } else {
      const k = m.byKind[reply.expect];
      k.prompts += 1;
      const hit = r.blocks.filter((b) => b.kind === reply.expect);
      if (hit.length) k.used += 1;
      ok = hit.length > 0 && hit.every((b) => b.ok);
      if (ok) k.success += 1;
      if (reply.expect === 'chart' && (reply.tools || []).includes('execute_python_code')) m.pythonForChart += 1;
    }
    rows.push({ model: reply.model, id: reply.id, expect: reply.expect, got: kinds.join(', ') || '—', ok, ms: reply.ms, tools: reply.tools || [] });
  }
  return { models, rows, failures };
}

// Markdown report.
export function report(summary, input = '') {
  const { models, rows, failures } = summary;
  const out = ['# Render eval', '', input ? `Input: \`${input}\` · ${rows.length} replies` : `${rows.length} replies`, ''];
  out.push('Success = the expected block was used and every block of that kind parsed with no warnings, closed and with content.', '');
  out.push('## Per block', '', '| Model | Block | Used | Success | Clean blocks | Tokens / block |', '|---|---|---:|---:|---:|---:|');
  for (const [name, m] of Object.entries(models)) {
    for (const kind of KINDS) {
      const k = m.byKind[kind];
      if (!k.prompts && !k.blocks) continue;
      out.push(`| ${name} | ${kind} | ${k.used}/${k.prompts} | ${k.success}/${k.prompts} (${pct(k.success, k.prompts) ?? '—'}%) | ${k.clean}/${k.blocks} | ${k.blocks ? Math.round(k.tokens / k.blocks) : '—'} |`);
    }
  }
  out.push('', '## Behaviour', '', '| Model | Replies | Errors | Unwanted blocks | App fences | MD table + block | `$n$` | Python for chart | Model calls | Output tokens |', '|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const [name, m] of Object.entries(models)) {
    out.push(`| ${name} | ${m.replies} | ${m.errors} | ${m.unwanted}/${m.plain} (${pct(m.unwanted, m.plain) ?? '—'}%) | ${m.appFences} | ${m.mdTables} | ${m.mathNumbers} | ${m.pythonForChart} | ${m.calls} | ${m.outTokens} |`);
  }
  out.push('', '## Per prompt', '', '| Model | Prompt | Expected | Got | OK | Tools | Time |', '|---|---|---|---|---|---|---:|');
  for (const r of rows) out.push(`| ${r.model} | ${r.id} | ${r.expect} | ${r.got} | ${r.ok ? 'yes' : '**no**'} | ${r.tools.join(' ') || ''} | ${((r.ms || 0) / 1000).toFixed(1)}s |`);
  if (failures.length) {
    out.push('', '## Block problems', '');
    for (const f of failures) {
      out.push(`- ${f.model} · ${f.id} · ${f.kind}: ${f.problems.join('; ')}`);
      if (f.source) out.push('', '  ```', ...f.source.split('\n').slice(0, 14).map((l) => `  ${l}`), '  ```', '');
    }
  }
  return out.join('\n') + '\n';
}
