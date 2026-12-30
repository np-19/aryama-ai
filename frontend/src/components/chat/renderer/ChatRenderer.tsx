import { lazy, Suspense, useMemo, type ReactElement, type ReactNode } from 'react';
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { useUIStore } from '../../../store/useUIStore';
import { assetUrl } from '../../../lib/api';
import { ErrorBoundary } from '../../ui/ErrorBoundary';
import { hasMath, prepareMath, useMathPlugins } from '../../../lib/math';
import { CodeBlock } from './CodeBlock';
import { DataTable } from './DataTable';
import { InlineCode, MarkdownImage, MarkdownLink } from './ProseBlocks';
import { extractPlainText, linkifyCitations, type HastNodeLike } from './utils';
import type { ToolBlockItem } from '../../../lib/toolBlocks';

const StreamingMarkdown = lazy(() =>
  import('streamdown').then((module) => ({ default: module.Streamdown }))
);
const OpenUIBlock = lazy(() => import('../../genui/OpenUIBlock'));
const SvgBlock = lazy(() => import('../../genui/SvgBlock'));
const WidgetBlock = lazy(() => import('../../genui/widget/WidgetBlock'));

// Keep link and footnote definitions in the same parse as the rest of the reply.
const keepSegmentTogether = (text: string): string[] => [text];
const EMPTY_LIST: never[] = [];

export interface ChatRendererProps {
  children?: string;
  tools?: ToolBlockItem[];
  streaming?: boolean;
  streamingTail?: boolean;
  shownImages?: string[];
}

interface CodeChildProps {
  className?: string;
  children?: ReactNode;
}

export function ChatRenderer({
  children = '',
  tools = EMPTY_LIST,
  streaming = false,
  streamingTail = false,
  shownImages = EMPTY_LIST
}: ChatRendererProps) {
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);
  const setActiveSource = useUIStore((state) => state.setActiveSource);

  const cited = useMemo(() => linkifyCitations(children), [children]);
  const needMath = hasMath(cited);
  const math = useMathPlugins(needMath);
  const processedContent = useMemo(
    () => (math ? prepareMath(cited) : cited),
    [cited, math]
  );

  // Interactive code blocks keep their state when history refreshes tools and images.
  const renderPre = useMemo<Components['pre']>(() => function ChatCodeBlock({ children: content }) {
    const firstChild = Array.isArray(content) ? content[0] : content;
    const child = firstChild as ReactElement<CodeChildProps> | null | undefined;
    const className = child?.props?.className || '';
    const match = /language-(\S+)/.exec(className);
    const code = extractPlainText(child?.props?.children).replace(/\n$/, '');

    if (!child?.props) {
      return (
        <pre className="chat-block bg-surface-secondary/30 p-3.5 font-mono text-[calc(12.5px*var(--fs))] leading-[1.7] text-code-ink overflow-x-auto">
          {content}
        </pre>
      );
    }

    const lang = match?.[1];

    if (lang === 'openui') {
      return (
        <ErrorBoundary resetKey={code} fallback={<CodeBlock language="openui">{code}</CodeBlock>}>
          <Suspense fallback={<div role="status" className="chat-block-status">Loading interactive view…</div>}>
            <OpenUIBlock code={code} isStreaming={streaming} />
          </Suspense>
        </ErrorBoundary>
      );
    }

    if (lang === 'svg') {
      return (
        <ErrorBoundary resetKey={code} fallback={<CodeBlock language="svg">{code}</CodeBlock>}>
          <Suspense fallback={<div role="status" className="chat-block-status">Drawing visual…</div>}>
            <SvgBlock code={code} streaming={streaming} />
          </Suspense>
        </ErrorBoundary>
      );
    }

    if (lang === 'widget' || lang === 'dil') {
      return (
        <ErrorBoundary resetKey={code} fallback={<CodeBlock language="javascript">{code}</CodeBlock>}>
          <Suspense fallback={<div role="status" className="chat-block-status">Building interactive widget…</div>}>
            <WidgetBlock code={code} isStreaming={streaming} />
          </Suspense>
        </ErrorBoundary>
      );
    }

    return <CodeBlock language={lang}>{code}</CodeBlock>;
  }, [streaming]);

  // Stable component map preserves keyboard focus across conversation rerenders.
  const components = useMemo<Components>(() => {
    const shownImageSet = new Set<string>();
    for (const img of shownImages) {
      if (typeof img !== 'string' || !img.trim()) continue;
      const raw = img.trim();
      shownImageSet.add(raw);
      shownImageSet.add(assetUrl(raw));
    }

    return {
      strong({ children: content }) {
        return <strong>{content}</strong>;
      },
      pre: renderPre,
      code: InlineCode as Components['code'],
      a({ node, ...linkProps }) {
        return (
          <MarkdownLink
            {...linkProps}
            node={node as unknown as HastNodeLike | undefined}
            tools={tools}
            onOpenSource={setActiveSource}
          />
        );
      },
      img({ src = '', alt = '' }) {
        const raw = String(src || '').trim();
        const url = assetUrl(raw);
        if (shownImageSet.size > 0 && (shownImageSet.has(raw) || shownImageSet.has(url))) {
          return null;
        }
        return <MarkdownImage url={url} alt={alt} onPreview={setLightboxUrl} />;
      },
      table({ children: tableChildren }) {
        return <DataTable streaming={streaming}>{tableChildren}</DataTable>;
      }
    };
  }, [renderPre, setActiveSource, setLightboxUrl, shownImages, tools, streaming]);

  const remarkPlugins = useMemo(
    () => (math ? [remarkGfm, math.remark] : [remarkGfm]),
    [math]
  );
  const rehypePlugins = useMemo(
    () => (math ? [math.rehype] : EMPTY_LIST),
    [math]
  );

  const rendererProps = {
    remarkPlugins,
    rehypePlugins,
    components
  };

  const settled = <ReactMarkdown {...rendererProps}>{processedContent}</ReactMarkdown>;

  return (
    <div className={streamingTail ? 'md md--streaming' : 'md'}>
      {streaming ? (
        <ErrorBoundary fallback={settled}>
          <Suspense fallback={settled}>
            <StreamingMarkdown
              {...rendererProps}
              className="live-markdown space-y-0"
              mode="streaming"
              isAnimating
              controls={false}
              skipHtml
              urlTransform={defaultUrlTransform}
              parseMarkdownIntoBlocksFn={keepSegmentTogether}
            >
              {processedContent}
            </StreamingMarkdown>
          </Suspense>
        </ErrorBoundary>
      ) : (
        settled
      )}
    </div>
  );
}
