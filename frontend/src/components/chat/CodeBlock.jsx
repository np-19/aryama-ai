import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { PrismLight as SyntaxHighlighter } from 'react-syntax-highlighter';
import python from 'react-syntax-highlighter/dist/esm/languages/prism/python';
import javascript from 'react-syntax-highlighter/dist/esm/languages/prism/javascript';
import jsx from 'react-syntax-highlighter/dist/esm/languages/prism/jsx';
import tsx from 'react-syntax-highlighter/dist/esm/languages/prism/tsx';
import typescript from 'react-syntax-highlighter/dist/esm/languages/prism/typescript';
import bash from 'react-syntax-highlighter/dist/esm/languages/prism/bash';
import json from 'react-syntax-highlighter/dist/esm/languages/prism/json';
import sql from 'react-syntax-highlighter/dist/esm/languages/prism/sql';
import css from 'react-syntax-highlighter/dist/esm/languages/prism/css';
import markdown from 'react-syntax-highlighter/dist/esm/languages/prism/markdown';
import { toast } from 'sonner';
import { Button } from '../ui/Button';

SyntaxHighlighter.registerLanguage('python', python);
SyntaxHighlighter.registerLanguage('py', python);
SyntaxHighlighter.registerLanguage('javascript', javascript);
SyntaxHighlighter.registerLanguage('js', javascript);
SyntaxHighlighter.registerLanguage('jsx', jsx);
SyntaxHighlighter.registerLanguage('tsx', tsx);
SyntaxHighlighter.registerLanguage('typescript', typescript);
SyntaxHighlighter.registerLanguage('ts', typescript);
SyntaxHighlighter.registerLanguage('bash', bash);
SyntaxHighlighter.registerLanguage('sh', bash);
SyntaxHighlighter.registerLanguage('json', json);
SyntaxHighlighter.registerLanguage('sql', sql);
SyntaxHighlighter.registerLanguage('css', css);
SyntaxHighlighter.registerLanguage('markdown', markdown);
SyntaxHighlighter.registerLanguage('md', markdown);

const benchPrism = {
  'code[class*="language-"]': {
    color: 'var(--code-ink)',
    background: 'none',
    fontFamily: 'var(--font-mono)',
    fontSize: 'calc(12.5px * var(--fs))',
    lineHeight: '1.7'
  },
  'pre[class*="language-"]': {
    color: 'var(--code-ink)',
    background: 'transparent',
    margin: 0,
    padding: 0
  },
  comment: { color: 'var(--code-muted)', fontStyle: 'italic' },
  prolog: { color: 'var(--code-muted)' },
  doctype: { color: 'var(--code-muted)' },
  cdata: { color: 'var(--code-muted)' },
  punctuation: { color: 'var(--code-muted)' },
  property: { color: 'var(--code-ink)' },
  tag: { color: 'var(--code-ink)' },
  boolean: { color: 'var(--code-ink)' },
  number: { color: 'var(--code-ink)' },
  constant: { color: 'var(--code-ink)' },
  symbol: { color: 'var(--code-ink)' },
  selector: { color: 'var(--code-ink)' },
  'attr-name': { color: 'var(--code-ink)' },
  string: { color: 'var(--code-ink)' },
  char: { color: 'var(--code-ink)' },
  builtin: { color: 'var(--code-ink)' },
  inserted: { color: 'var(--code-ink)' },
  operator: { color: 'var(--code-muted)' },
  entity: { color: 'var(--code-ink)' },
  url: { color: 'var(--code-ink)' },
  'attr-value': { color: 'var(--code-ink)' },
  keyword: { color: 'var(--code-ink)', fontWeight: '500' },
  function: { color: 'var(--code-ink)' },
  'class-name': { color: 'var(--code-ink)' },
  regex: { color: 'var(--code-ink)' },
  important: { color: 'var(--code-ink)', fontWeight: '500' },
  variable: { color: 'var(--code-ink)' },
  bold: { fontWeight: '500' },
  italic: { fontStyle: 'italic' }
};

// The highlighted code alone, with no frame or header (the files block frames it).
export const CodeView = ({ language, children }) => (
  <div className="overflow-x-auto">
    <SyntaxHighlighter
      language={language || 'text'}
      style={benchPrism}
      customStyle={{
        margin: 0,
        padding: '12px 14px',
        background: 'transparent',
        fontSize: 'calc(12.5px * var(--fs))',
        lineHeight: '1.7'
      }}
      codeTagProps={{ style: { fontFamily: 'var(--font-mono)' } }}
      wrapLongLines={false}
    >
      {children}
    </SyntaxHighlighter>
  </div>
);

export const CodeBlock = ({ language, children }) => {
  const [copied, setCopied] = useState(false);

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(children);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Could not copy code.');
    }
  };

  return (
    <div className="my-(--flow-block) overflow-hidden border border-code-line bg-code-bg">
      <div className="flex h-8 items-center justify-between border-b border-code-line bg-code-panel px-3">
        <span className="font-mono text-caption uppercase tracking-[0.14em] text-code-muted">
          {language || 'text'}
        </span>
        <Button variant="code" size="mini" mono onClick={copyCode} className="-mr-1.5">
          {copied ? <Check /> : <Copy />}
          {copied ? 'Copied' : 'Copy'}
        </Button>
      </div>
      <CodeView language={language}>{children}</CodeView>
    </div>
  );
};
