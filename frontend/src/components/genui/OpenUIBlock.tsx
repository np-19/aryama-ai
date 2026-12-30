import { useCallback, useMemo, useState } from 'react';
import { type ActionEvent, Renderer } from '@openuidev/react-lang';
import { createParser } from '@openuidev/lang-core';
import { toast } from 'sonner';
import { Button } from '../ui/Button';
import { PlainButton } from '../ui/ListRow';
import { CodeBlock } from '../chat/renderer/CodeBlock';
import { aryamaOpenUILibrary } from './library';
import { dispatchSendPrompt } from './bridge';

const parser = createParser(aryamaOpenUILibrary.toJSONSchema(), 'Panel');

function stripOpenUIFences(raw: string): string {
  const trimmed = raw.trim();
  const match = /^```(?:openui)?\s*\n([\s\S]*?)\n```$/i.exec(trimmed);
  return (match ? match[1] : trimmed).trim();
}

function stripNamedOpenUIArgs(code: string): string {
  let out = '';
  let i = 0;
  let parenDepth = 0;
  let braceDepth = 0;
  let bracketDepth = 0;
  let quote: '"' | "'" | null = null;
  let atArgStart = false;

  while (i < code.length) {
    const ch = code[i];
    if (quote) {
      out += ch;
      if (ch === '\\' && i + 1 < code.length) {
        out += code[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = null;
      i++;
      continue;
    }

    if (ch === '"' || ch === "'") {
      quote = ch;
      atArgStart = false;
      out += ch;
      i++;
      continue;
    }

    if (atArgStart && parenDepth > 0 && braceDepth === 0 && bracketDepth === 0) {
      if (ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r') {
        out += ch;
        i++;
        continue;
      }
      const named = /^([A-Za-z_][A-Za-z0-9_]*)\s*=(?!=)/.exec(code.slice(i));
      if (named) {
        i += named[0].length;
        while (i < code.length && (code[i] === ' ' || code[i] === '\t')) i++;
        atArgStart = false;
        continue;
      }
      atArgStart = false;
    }

    if (ch === '(') {
      parenDepth++;
      atArgStart = braceDepth === 0 && bracketDepth === 0;
    } else if (ch === ')') {
      parenDepth = Math.max(0, parenDepth - 1);
      atArgStart = false;
    } else if (ch === '{') {
      braceDepth++;
      atArgStart = false;
    } else if (ch === '}') {
      braceDepth = Math.max(0, braceDepth - 1);
      atArgStart = false;
    } else if (ch === '[') {
      bracketDepth++;
      atArgStart = false;
    } else if (ch === ']') {
      bracketDepth = Math.max(0, bracketDepth - 1);
      atArgStart = false;
    } else if (ch === ',' && parenDepth > 0 && braceDepth === 0 && bracketDepth === 0) {
      atArgStart = true;
    } else if (ch !== ' ' && ch !== '\t' && ch !== '\n' && ch !== '\r') {
      atArgStart = false;
    }

    out += ch;
    i++;
  }

  return out;
}

export function normalizeOpenUICode(raw: string): string {
  const cleaned = stripOpenUIFences(raw || '');
  if (!cleaned || cleaned.length > 32000) return cleaned;

  let candidate = cleaned;
  const initial = parser.parse(candidate);
  if (!initial.root && !/^\s*root\s*=/m.test(candidate)) {
    if (/^Panel\s*\(/.test(candidate)) {
      const withRoot = `root = ${candidate}`;
      if (parser.parse(withRoot).root) candidate = withRoot;
    } else if (/^[A-Z][A-Za-z0-9]*\s*\(/.test(candidate)) {
      const wrapped = `root = Panel("Interactive View", [content])\ncontent = ${candidate}`;
      if (parser.parse(wrapped).root) candidate = wrapped;
    }
  }

  const beforeParsed = parser.parse(candidate);
  const beforeErrors = beforeParsed.meta.errors.filter((e) => e.severity !== 'warning').length;
  if (beforeErrors > 0 || !beforeParsed.root) {
    const stripped = stripNamedOpenUIArgs(candidate);
    if (stripped !== candidate) {
      const afterParsed = parser.parse(stripped);
      const afterErrors = afterParsed.meta.errors.filter((e) => e.severity !== 'warning').length;
      if (afterParsed.root && afterErrors < beforeErrors) {
        return stripped;
      }
    }
  }

  return candidate;
}

export interface OpenUIBlockProps {
  code: string;
  title?: string;
  isStreaming?: boolean;
}

export default function OpenUIBlock({ code, title, isStreaming = false }: OpenUIBlockProps) {
  const [showSource, setShowSource] = useState(false);

  const handleAction = useCallback((event: ActionEvent) => {
    if (!event) return;
    if (event.type === 'continue_conversation') {
      const msg = event.humanFriendlyMessage || String(event.params?.message ?? '');
      if (msg && !dispatchSendPrompt(msg)) {
        toast.info('Wait for the current reply to finish or open a chat to send this action.');
      }
      return;
    }
    if (event.type === 'open_url' && typeof event.params?.url === 'string') {
      const url = event.params.url.trim();
      if (/^https?:\/\//i.test(url)) {
        window.open(url, '_blank', 'noopener,noreferrer');
      }
    }
  }, []);

  const normalizedCode = useMemo(() => normalizeOpenUICode(code), [code]);

  const parsed = useMemo(
    () => (normalizedCode && normalizedCode.length <= 32000 ? parser.parse(normalizedCode) : null),
    [normalizedCode]
  );

  if (!parsed) {
    return null;
  }

  const nonWarningErrors = parsed.meta.errors.filter((e) => e.severity !== 'warning');
  const rootPanelItems =
    parsed.root?.typeName === 'Panel' && Array.isArray(parsed.root.props?.items)
      ? parsed.root.props.items
      : null;
  const panelTitle =
    (parsed.root?.typeName === 'Panel' && typeof parsed.root.props?.title === 'string' && parsed.root.props.title) ||
    title ||
    'Interactive block';
  const fatal =
    !isStreaming &&
    (!parsed.root || (rootPanelItems !== null && rootPanelItems.length === 0 && nonWarningErrors.length > 0));

  if (fatal) {
    const firstErr = nonWarningErrors[0]?.message || parsed.meta.errors?.[0]?.message || 'Syntax error in OpenUI block';
    return (
      <div className="my-3 rounded-surface border border-line bg-panel p-3 text-small text-muted">
        <div className="flex items-center justify-between gap-2">
          <span className="font-medium text-ink">{panelTitle} could not render</span>
          <Button
            size="xs"
            variant="primary"
            onClick={() => {
              const ok = dispatchSendPrompt(
                `Fix the OpenUI syntax error (${firstErr}) and re-render the interactive block starting with \`root = Panel("Title", [...])\`, one \`name = expr\` assignment per line, using valid positional OpenUI arguments.`
              );
              if (!ok) toast.info('Wait for the current reply to finish or open a chat to fix this block.');
            }}
          >
            Fix with Aryama
          </Button>
        </div>
        <details className="mt-2">
          <summary className="cursor-pointer text-caption">View source</summary>
          <p className="mt-1.5 text-caption text-danger">{firstErr}</p>
          <div className="mt-2">
            <CodeBlock language="openui">{code}</CodeBlock>
          </div>
        </details>
      </div>
    );
  }

  return (
    <div className="min-w-0">
      <Renderer
        library={aryamaOpenUILibrary}
        response={normalizedCode}
        isStreaming={isStreaming}
        onAction={handleAction}
        publishObservability={false}
      />
      {showSource && (
        <div className="mt-2">
          {nonWarningErrors[0]?.message && (
            <p className="mb-1 text-caption text-danger">{nonWarningErrors[0].message}</p>
          )}
          <CodeBlock language="openui">{code}</CodeBlock>
        </div>
      )}
      {!isStreaming && nonWarningErrors.length > 0 && (
        <PlainButton
          onClick={() => setShowSource((v) => !v)}
          className="mt-1 text-caption text-muted underline hover:text-ink"
        >
          {showSource ? 'Hide OpenUI source' : 'Some parts could not render · View source'}
        </PlainButton>
      )}
    </div>
  );
}
