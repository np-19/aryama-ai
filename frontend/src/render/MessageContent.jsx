import { lazy, memo, Suspense } from 'react';
import { Markdown } from '../components/chat/Markdown';
import { ErrorBoundary } from '../components/ui/ErrorBoundary';
import { BlockFrame } from './BlockFrame';
import { BLOCK_RENDERERS } from './blocks';
import { hasBlockContent, parseBlock } from './formats';
import { fenceSource } from './fenceSource';
import { requiresCompleteFence, splitFences } from './parseFences';
import { INTERACTIVE_KINDS } from './replies';
import { looksLikeDiff } from './formats/diff';
import { shareDefinitions } from './shareDefinitions';

// Same lazy split as Markdown: the syntax highlighter loads on the first code block.
const CodeBlock = lazy(() =>
  import('../components/chat/CodeBlock').then((module) => ({ default: module.CodeBlock }))
);

const EMPTY_LIST = [];

const MdSegment = memo(function MdSegment({
  text,
  tools,
  streaming = false,
  streamingTail = false,
  artifactImages = EMPTY_LIST
}) {
  return (
    <Markdown tools={tools} streaming={streaming} streamingTail={streamingTail} artifactImages={artifactImages}>
      {text}
    </Markdown>
  );
});

const CodeSegment = memo(function CodeSegment({ lang, code }) {
  return (
    <Suspense
      fallback={
        <pre className="my-(--flow-block) overflow-x-auto border border-code-line bg-code-bg p-3 font-mono text-small leading-6 text-code-ink">
          {code}
        </pre>
      }
    >
      <CodeBlock language={lang || undefined}>{code}</CodeBlock>
    </Suspense>
  );
});

// Re-renders only when its source text, streaming state or (for choices/form)
// answer state changes, so tokens arriving after a finished block don't re-render it.
const BlockSegment = memo(
  function BlockSegment({ seg, source, streaming, fenceIndex, messageId, reply, mode, onBlockReply }) {
    const Renderer = BLOCK_RENDERERS[seg.lang];
    const fallback = (
      <BlockFrame kind={seg.lang} source={source} origin="model" error />
    );
    // Shown while a lazily loaded renderer (svg) arrives.
    const loading = (
      <BlockFrame kind={seg.lang} source={source} origin="model" streaming empty emptyText="Loading…" liveStatus="" />
    );
    const model = parseBlock(seg, { partial: streaming });
    const incomplete = requiresCompleteFence(seg.lang) && !seg.closed;
    const errorNote = incomplete
      ? seg.lang === 'app' ? 'Incomplete app code. Preview unavailable.' : 'Incomplete diagram. Preview unavailable.'
      : 'Could not parse this block';
    if (!streaming && (incomplete || !hasBlockContent(model))) {
      return (
        <BlockFrame
          kind={seg.lang}
          title={model?.title || model?.question}
          source={source}
          origin="model"
          error
          errorNote={errorNote}
        />
      );
    }
    const interaction = INTERACTIVE_KINDS.includes(seg.lang)
      ? {
          mode,
          reply,
          storageKey: messageId ? `bench.draft.${messageId}.${fenceIndex}` : null,
          onReply:
            messageId && onBlockReply
              ? (text) =>
                  onBlockReply(text, [], {
                    replyTo: { message_id: messageId, block_index: fenceIndex, kind: seg.lang }
                  })
              : undefined
        }
      : undefined;
    return (
      <ErrorBoundary fallback={fallback} resetKey={source}>
        <Suspense fallback={loading}>
          <Renderer
            model={model}
            seg={seg}
            source={source}
            streaming={streaming}
            interaction={interaction}
          />
        </Suspense>
      </ErrorBoundary>
    );
  },
  (a, b) =>
    a.source === b.source &&
    a.seg.closed === b.seg.closed &&
    a.streaming === b.streaming &&
    a.fenceIndex === b.fenceIndex &&
    a.messageId === b.messageId &&
    a.reply === b.reply &&
    a.mode === b.mode &&
    a.onBlockReply === b.onBlockReply
);

// Interactive blocks (choices, form) need:
//   messageId     the assistant message id (goes into reply_to.message_id)
//   blockReplies  {[fence index]: reply text} for this message (render/replies.js)
//   blockMode     'open' | 'locked' | 'expired' (only the latest reply can be answered)
//   onBlockReply  (text, attachments, {replyTo}) → sends the answer as a user turn
export const MessageContent = ({
  content,
  tools = EMPTY_LIST,
  artifactImages = EMPTY_LIST,
  isStreaming = false,
  isInterrupted = false,
  showCaret = false,
  messageId = null,
  blockReplies = null,
  blockMode = 'locked',
  onBlockReply = null
}) => {
  // A closing line at the end of an unfinished response may still gain text.
  const segments = splitFences(content, { allowTrailingCloser: !isStreaming && !isInterrupted });
  // Link and footnote definitions reach the segments on the other side of a block.
  const mdIndices = segments.flatMap((seg, i) => (seg.t === 'md' ? [i] : []));
  const sharedText = new Map();
  shareDefinitions(mdIndices.map((i) => segments[i].text)).forEach((text, k) =>
    sharedText.set(mdIndices[k], text)
  );
  const lastIndex = segments.length - 1;
  const lastSeg = lastIndex >= 0 ? segments[lastIndex] : null;
  const caretOnMd = showCaret && lastSeg?.t === 'md';
  const showTrailingCaret =
    showCaret &&
    !caretOnMd &&
    !(lastSeg?.t === 'block' && !lastSeg.closed && BLOCK_RENDERERS[lastSeg.lang]);
  let fenceIndex = -1;

  const rendered = segments.map((seg, index) => {
    if (seg.t === 'md') {
      return (
        <MdSegment
          key={index}
          text={sharedText.get(index) ?? seg.text}
          tools={tools}
          artifactImages={artifactImages}
          streaming={isStreaming && index === lastIndex}
          streamingTail={caretOnMd && index === lastIndex}
        />
      );
    }
    // Counts every fence, code included, so the index is stable for reply_to.
    fenceIndex += 1;
    if (seg.lang === 'math') {
      // A ```math fence is one display equation (KaTeX via Markdown).
      const tex = seg.lines.join('\n').trim().replace(/^\$\$|\$\$$/g, '').trim();
      return tex ? <MdSegment key={index} text={`$$\n${tex}\n$$`} tools={tools} /> : null;
    }
    // A ```diff with no +/- lines (yet) is just code.
    if (!BLOCK_RENDERERS[seg.lang] || (seg.lang === 'diff' && !looksLikeDiff(seg.lines))) {
      return <CodeSegment key={index} lang={seg.lang} code={seg.lines.join('\n')} />;
    }
    const interactive = INTERACTIVE_KINDS.includes(seg.lang);
    const reply = interactive ? (blockReplies?.[fenceIndex] ?? null) : null;
    return (
      <BlockSegment
        key={index}
        seg={seg}
        source={fenceSource(seg)}
        streaming={isStreaming && !seg.closed}
        fenceIndex={fenceIndex}
        messageId={interactive ? messageId : null}
        reply={reply}
        mode={interactive ? blockMode : null}
        onBlockReply={interactive ? onBlockReply : null}
      />
    );
  });

  if (!showTrailingCaret) return rendered;
  return (
    <>
      {rendered}
      <span className="stream-caret" aria-hidden="true" />
    </>
  );
};
