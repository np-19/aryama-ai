import { parseChart } from './chart';
import { parseChoices } from './choices';
import { parseCompare } from './compare';
import { parseForm } from './form';
import { parseStats } from './stats';
import { parseTimeline } from './timeline';
import { parseUi } from './ui';
import { parseMermaid, parseSvg } from './diagram';
import { parseNativeDiagram } from './nativeDiagram';
import { parseApp } from './app';
import { parseDiff } from './diff';
import { parseFiles } from './files';

// Fence language → parser(lines, arg). Only these are model-written blocks.
export const BLOCK_PARSERS = {
  chart: parseChart,
  compare: parseCompare,
  stats: parseStats,
  timeline: parseTimeline,
  choices: parseChoices,
  form: parseForm,
  ui: parseUi,
  diagram: parseNativeDiagram,
  mermaid: parseMermaid,
  svg: parseSvg,
  app: parseApp,
  diff: parseDiff,
  files: parseFiles,
};

export const isBlockLang = (lang) => Object.hasOwn(BLOCK_PARSERS, lang);

// True when a parsed block has at least one renderable item.
export function hasBlockContent(model) {
  switch (model?.kind) {
    case 'chart': return (model.columns?.length || 0) >= 2 && (model.rows?.length || 0) >= 1;
    case 'compare': return (model.rows?.length || 0) >= 1;
    case 'stats': return (model.items?.length || 0) >= 1;
    case 'timeline': return (model.groups?.length || 0) >= 1;
    case 'choices': return (model.options?.length || 0) >= 1;
    case 'form': return (model.fields?.length || 0) >= 1;
    case 'ui': return (model.nodes?.length || 0) >= 1;
    case 'diagram': return Boolean(model.nodes?.length || model.warnings?.length);
    case 'mermaid': return !!model.code;
    case 'app': return !!model.code;
    case 'svg': return /<svg[\s>]/i.test(model.code || '');
    case 'diff': return (model.added || 0) + (model.removed || 0) > 0;
    case 'files': return (model.files?.length || 0) >= 1;
    default: return false;
  }
}

// Parse one block segment from splitFences. Returns null for a language that is not a
// rich block (the renderer shows those as code). Never throws.
//
// An unclosed block is still streaming, so its last line may be partial and is ignored.
// Pass {partial:false} for an unclosed block in a finished reply to read every line.
export function parseBlock(seg, { partial = !seg?.closed } = {}) {
  if (!seg || seg.t !== 'block' || !isBlockLang(seg.lang)) return null;
  const lines = partial ? seg.lines.slice(0, -1) : seg.lines;
  try {
    const model = BLOCK_PARSERS[seg.lang](lines, seg.arg || '');
    return { kind: seg.lang, closed: !!seg.closed, ...model };
  } catch (err) {
    return { kind: seg.lang, closed: !!seg.closed, warnings: [`parser error: ${err?.message || err}`] };
  }
}
