import { lazy, memo, Suspense } from 'react';
import { Markdown } from '../components/chat/Markdown';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { BlockFrame } from './BlockFrame';
import { BLOCK_RENDERERS } from './blocks';
import { parseBlock } from './formats';
import { fenceSource } from './fenceSource';
import { splitFences } from './parseFences';

// Same lazy split as Markdown: the syntax highlighter loads on the first code block.
const CodeBlock = lazy(() =>
  import('../components/chat/CodeBlock').then((module) => ({ default: module.CodeBlock }))
);

const MdSegment = memo(function MdSegment({ text, tools }) {
  return <Markdown tools={tools}>{text}</Markdown>;
});

const CodeSegment = memo(function CodeSegment({ lang, code }) {
  return (
    <Suspense
      fallback={
        <pre className="my-4 overflow-x-auto border border-code-line bg-code-bg p-3 font-mono text-small leading-6 text-code-ink">
          {code}
        </pre>
      }
    >
      <CodeBlock language={lang || undefined}>{code}</CodeBlock>
    </Suspense>
  );
});

// Re-renders only when its source text or streaming state changes, so tokens
// arriving after a finished block don't re-render it.
const BlockSegment = memo(
  function BlockSegment({ seg, source, streaming }) {
    const Renderer = BLOCK_RENDERERS[seg.lang];
    const fallback = (
      <BlockFrame kind={seg.lang} source={source} origin="model" error />
    );
    const model = parseBlock(seg, { partial: streaming });
    return (
      <ErrorBoundary fallback={fallback} resetKey={source}>
        <Renderer model={model} seg={seg} source={source} streaming={streaming} />
      </ErrorBoundary>
    );
  },
  (a, b) => a.source === b.source && a.streaming === b.streaming
);

export const MessageContent = ({ content, tools = [], isStreaming = false }) => {
  const segments = splitFences(content);

  return segments.map((seg, index) => {
    if (seg.t === 'md') {
      return <MdSegment key={index} text={seg.text} tools={tools} />;
    }
    if (!BLOCK_RENDERERS[seg.lang]) {
      return <CodeSegment key={index} lang={seg.lang} code={seg.lines.join('\n')} />;
    }
    return (
      <BlockSegment
        key={index}
        seg={seg}
        source={fenceSource(seg)}
        streaming={isStreaming && !seg.closed}
      />
    );
  });
};
