import { useState, type ReactNode } from 'react';
import { Check, CodeXml, Copy, WrapText } from 'lucide-react';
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
      'm-0 overflow-x-auto bg-code-bg px-3.5 py-3 font-mono text-[calc(13px*var(--fs))] leading-[1.65] text-code-ink',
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
    <figure className="chat-block">
      <figcaption className="chat-block-bar study-block-toolbar">
        <span className="study-block-label"><CodeXml aria-hidden="true" /> {language || 'Plain text'}</span>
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
      </figcaption>
      <CodeView language={language} wrapped={wrapped}>
        {codeText}
      </CodeView>
    </figure>
  );
};
