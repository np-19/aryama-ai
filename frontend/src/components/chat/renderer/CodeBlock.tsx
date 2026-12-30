import { useState, type ReactNode } from 'react';
import { Check, Copy, WrapText } from 'lucide-react';
import { toast } from 'sonner';
import { Button } from '../../ui/Button';
import { Highlighted } from '../../ui/Highlighted';
import { cn } from '../../../lib/cn';

export interface CodeViewProps {
  language?: string;
  wrapped?: boolean;
  children?: ReactNode;
}

// The highlighted code alone, with no frame or header (the files block frames it).
export const CodeView = ({ language, wrapped = false, children }: CodeViewProps) => (
  <pre
    className={cn(
      'm-0 overflow-x-auto bg-surface-secondary/30 px-3.5 py-3 font-mono text-[calc(12.5px*var(--fs))] leading-[1.7] text-code-ink',
      wrapped ? 'whitespace-pre-wrap break-words' : 'whitespace-pre'
    )}
  >
    <code className="font-mono">
      <Highlighted code={String(children ?? '')} lang={language} />
    </code>
  </pre>
);

export interface CodeBlockProps {
  language?: string;
  children?: ReactNode;
}

export const CodeBlock = ({ language, children }: CodeBlockProps) => {
  const [copied, setCopied] = useState(false);
  const [wrapped, setWrapped] = useState(false);
  const codeText = String(children ?? '');

  const copyCode = async () => {
    try {
      await navigator.clipboard.writeText(codeText);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Could not copy code.');
    }
  };

  return (
    <div className="chat-block">
      <div className="chat-block-bar">
        <span className="font-mono text-caption text-code-muted">
          {language || 'text'}
        </span>
        <div className="flex items-center gap-1">
          <Button
            variant="code"
            size="mini"
            onClick={() => setWrapped((v) => !v)}
            aria-pressed={wrapped}
            title={wrapped ? 'Disable line wrapping' : 'Wrap long lines'}
            className={cn('rounded-lg', wrapped && 'text-ink')}
          >
            <WrapText />
            {wrapped ? 'Wrapped' : 'Wrap'}
          </Button>
          <Button
            variant="code"
            size="mini"
            onClick={copyCode}
            className="-mr-1 rounded-lg"
          >
            {copied ? <Check /> : <Copy />}
            {copied ? 'Copied' : 'Copy'}
          </Button>
        </div>
      </div>
      <CodeView language={language} wrapped={wrapped}>
        {codeText}
      </CodeView>
    </div>
  );
};
