import { useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../ui/Button';
import { Highlighted } from '../ui/Highlighted';

// The highlighted code alone, with no frame or header (the files block frames it).
export const CodeView = ({ language, children }) => (
  <pre className="m-0 overflow-x-auto px-3.5 py-3 font-mono text-[calc(12.5px*var(--fs))] leading-[1.7] whitespace-pre text-code-ink">
    <code className="font-mono">
      <Highlighted code={String(children ?? '')} lang={language} />
    </code>
  </pre>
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
