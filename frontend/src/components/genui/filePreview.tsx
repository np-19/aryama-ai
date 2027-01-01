import React from 'react';
import { Highlighted } from '../ui/Highlighted';

// ---------------------------------------------------------------------------
// File type helpers & lightweight previews
// ---------------------------------------------------------------------------

export interface WorkspaceFile {
  path: string;
  content: string;
  lang?: string;
  size?: string;
}

export function getExt(path: string): string {
  const base = path.split('/').pop() ?? path;
  if (base.startsWith('.env')) return '.env';
  const dot = base.lastIndexOf('.');
  return dot >= 0 ? base.slice(dot).toLowerCase() : '';
}

export function inferLang(file: WorkspaceFile): string {
  if (file.lang) return file.lang;
  const ext = getExt(file.path);
  const map: Record<string, string> = {
    '.ts': 'typescript',
    '.tsx': 'tsx',
    '.js': 'javascript',
    '.jsx': 'jsx',
    '.py': 'python',
    '.json': 'json',
    '.md': 'markdown',
    '.markdown': 'markdown',
    '.css': 'css',
    '.html': 'html',
    '.svg': 'xml',
    '.yml': 'yaml',
    '.yaml': 'yaml',
    '.sh': 'bash',
    '.sql': 'sql',
    '.rs': 'rust',
    '.go': 'go',
    '.csv': 'text',
    '.env': 'bash',
  };
  return map[ext] ?? 'text';
}

export function isPreviewable(path: string): boolean {
  const ext = getExt(path);
  return ext === '.csv' || ext === '.json' || ext === '.svg' || ext === '.env' || ext === '.md' || ext === '.markdown';
}

export function parseCsv(text: string): { headers: string[]; rows: string[][] } {
  const lines = text.split(/\r?\n/).filter((l) => l.trim().length > 0);
  if (lines.length === 0) return { headers: [], rows: [] };
  const parseLine = (line: string): string[] => {
    const cells: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  };
  const headers = parseLine(lines[0]);
  const rows = lines.slice(1).map(parseLine);
  return { headers, rows };
}

function renderInlineMarkdown(text: string): React.ReactNode[] {
  const parts = text.split(/(`[^`]+`|\*\*[^*]+\*\*)/g);
  return parts.map((part, idx) => {
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code
          key={idx}
          className="rounded bg-surface-secondary px-1 py-0.5 font-mono text-[0.9em] text-ink"
        >
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return (
        <strong key={idx} className="font-semibold text-ink">
          {part.slice(2, -2)}
        </strong>
      );
    }
    return <React.Fragment key={idx}>{part}</React.Fragment>;
  });
}

export function MarkdownPreview({ content }: { content: string }) {
  const lines = content.split(/\r?\n/);
  const elements: React.ReactNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    const trimmed = line.trim();

    if (!trimmed) {
      i++;
      continue;
    }

    if (trimmed.startsWith('```')) {
      const lang = trimmed.slice(3).trim() || 'text';
      const codeLines: string[] = [];
      i++;
      while (i < lines.length && !lines[i].trim().startsWith('```')) {
        codeLines.push(lines[i]);
        i++;
      }
      i++;
      elements.push(
        <pre
          key={elements.length}
          className="my-2 overflow-x-auto rounded-md border border-line bg-surface-secondary/60 p-3 font-mono text-caption text-ink"
        >
          <Highlighted code={codeLines.join('\n')} lang={lang} />
        </pre>,
      );
      continue;
    }

    if (trimmed.startsWith('### ')) {
      elements.push(
        <h4 key={elements.length} className="mt-3 mb-1 text-small font-semibold text-ink">
          {renderInlineMarkdown(trimmed.slice(4))}
        </h4>,
      );
      i++;
      continue;
    }
    if (trimmed.startsWith('## ')) {
      elements.push(
        <h3 key={elements.length} className="mt-3 mb-1.5 text-base font-semibold text-ink">
          {renderInlineMarkdown(trimmed.slice(3))}
        </h3>,
      );
      i++;
      continue;
    }
    if (trimmed.startsWith('# ')) {
      elements.push(
        <h2 key={elements.length} className="mt-1 mb-2 text-lg font-semibold text-ink">
          {renderInlineMarkdown(trimmed.slice(2))}
        </h2>,
      );
      i++;
      continue;
    }

    if (trimmed.startsWith('> ')) {
      elements.push(
        <blockquote
          key={elements.length}
          className="my-2 rounded-bench border border-line bg-rail px-3 py-2 text-small text-muted"
        >
          {renderInlineMarkdown(trimmed.slice(2))}
        </blockquote>,
      );
      i++;
      continue;
    }

    if (/^[-*]\s+/.test(trimmed)) {
      const items: string[] = [];
      while (i < lines.length && /^[-*]\s+/.test(lines[i].trim())) {
        items.push(lines[i].trim().replace(/^[-*]\s+/, ''));
        i++;
      }
      elements.push(
        <ul key={elements.length} className="my-2 list-disc space-y-1 pl-5 text-small text-ink">
          {items.map((item, idx) => (
            <li key={idx}>{renderInlineMarkdown(item)}</li>
          ))}
        </ul>,
      );
      continue;
    }

    elements.push(
      <p key={elements.length} className="my-1.5 text-small leading-relaxed text-ink">
        {renderInlineMarkdown(trimmed)}
      </p>,
    );
    i++;
  }

  return <div className="p-4">{elements}</div>;
}
