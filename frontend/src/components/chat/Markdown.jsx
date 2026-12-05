import { lazy, Suspense } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUpRight, BookOpen } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { assetUrl } from '../../lib/api';
import { Tag } from '../ui/Tag';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { hasMath, prepareMath, useMathPlugins } from '../../render/math';

// The syntax highlighter is the heaviest dependency in the transcript; keep it
// out of the initial chat bundle and load it on the first fenced code block.
const CodeBlock = lazy(() =>
  import('./CodeBlock').then((module) => ({ default: module.CodeBlock }))
);
const StreamingMarkdown = lazy(() =>
  import('streamdown').then((module) => ({ default: module.Streamdown }))
);
// The transcript has already split the response around rich fences. Keep link
// and footnote definitions in the same parse as the rest of this segment.
const keepSegmentTogether = (text) => [text];

const CITATION_REGEX = /\[Document:\s*([^,\]]+?)\s*,\s*Page:\s*(\d+)\s*\]/gi;

const linkifyCitations = (text) => {
  if (typeof text !== 'string' || !text.includes('[Document:')) return text;
  return text.replace(CITATION_REGEX, (_, docName, pageNum) => {
    const cleanDoc = docName.trim();
    const shortDoc = cleanDoc.length > 32 ? `${cleanDoc.slice(0, 29)}...` : cleanDoc;
    const params = new URLSearchParams({ doc: cleanDoc, page: pageNum });
    return `[${shortDoc} · p.${pageNum}](#cite:${params.toString()})`;
  });
};

const findSourceChunk = (tools, docName, pageNum) => {
  if (!Array.isArray(tools)) return null;
  const targetDoc = (docName || '').toLowerCase();
  const targetPage = Number(pageNum);
  for (const tool of tools) {
    if (tool?.name !== 'search_knowledge_base') continue;
    const items = Array.isArray(tool.result)
      ? tool.result
      : Array.isArray(tool.result?.results)
        ? tool.result.results
        : [];
    const exact = items.find(
      (item) =>
        item?.document?.toLowerCase() === targetDoc &&
        Number(item?.page) === targetPage
    );
    if (exact) return exact;
    const byDoc = items.find(
      (item) => item?.document?.toLowerCase().includes(targetDoc)
    );
    if (byDoc) return byDoc;
  }
  return null;
};

const extractText = (node) => {
  if (node === null || node === undefined) return '';
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (Array.isArray(node)) return node.map(extractText).join('');
  if (typeof node === 'object' && node.props) return extractText(node.props.children);
  return '';
};

const EMPTY_LIST = [];

export const Markdown = ({
  children,
  tools = EMPTY_LIST,
  streaming = false,
  streamingTail = false,
  artifactImages = EMPTY_LIST
}) => {
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);
  const setActiveSource = useUIStore((state) => state.setActiveSource);
  const cited = linkifyCitations(children);
  const needMath = hasMath(cited);
  const math = useMathPlugins(needMath);
  const processedContent = math ? prepareMath(cited) : cited;
  const artifactImageSet = new Set();
  for (const img of artifactImages) {
    if (typeof img !== 'string' || !img.trim()) continue;
    const raw = img.trim();
    artifactImageSet.add(raw);
    artifactImageSet.add(assetUrl(raw));
  }

  const components = {
    strong({ children }) {
      return <strong>{children}</strong>;
    },
    pre({ children }) {
      const child = Array.isArray(children) ? children[0] : children;
      const className = child?.props?.className || '';
      const match = /language-([\w-]+)/.exec(className);
      const code = extractText(child?.props?.children).replace(/\n$/, '');

      if (!child?.props) {
        return <pre className="my-(--flow-block) overflow-x-auto border border-line bg-code-bg p-3 text-code-ink">{children}</pre>;
      }

      return (
        <Suspense
          fallback={
            <pre className="my-(--flow-block) overflow-x-auto border border-code-line bg-code-bg p-3 font-mono text-small leading-6 text-code-ink">
              {code}
            </pre>
          }
        >
          <CodeBlock language={match?.[1]}>{code}</CodeBlock>
        </Suspense>
      );
    },
    code({ children, ...props }) {
      return (
        <code
          className="rounded-bench border border-line bg-panel px-1.5 py-0.5 font-mono text-small text-ink"
          {...props}
        >
          {children}
        </code>
      );
    },
    a({ href = '', children, ...props }) {
      if (href.startsWith('#cite:')) {
        const params = new URLSearchParams(href.slice(6));
        const docName = params.get('doc') || 'Document';
        const pageNum = params.get('page');
        return (
          <Tag
            tone="raised"
            onClick={() => {
              const matched = findSourceChunk(tools, docName, pageNum);
              setActiveSource({
                id: `cite-${docName}-${pageNum}`,
                kind: 'rag',
                badge: 'RAG',
                title: matched?.document || docName,
                subtitle: pageNum ? `Page ${pageNum}` : 'Citation',
                page: matched?.page ?? (pageNum ? Number(pageNum) : null),
                content:
                  matched?.content ||
                  'Cited in assistant response. Open "All sources" to browse all retrieved chunks.',
                score: matched?.score ?? null,
                turnNumber: 1
              });
            }}
            title={`Open ${docName} (Page ${pageNum}) in Inspector`}
            className="mx-0.5 align-baseline"
          >
            <BookOpen className="size-2.5 text-muted" />
            <span>{children}</span>
          </Tag>
        );
      }

      const isInternal = href.startsWith('#') || href.startsWith('/');
      const isHttp = /^https?:\/\//i.test(href);
      const isMailto = /^mailto:/i.test(href);
      const isSafe = isInternal || isHttp || isMailto;

      if (!isSafe) {
        return (
          <span className="inline items-baseline text-muted underline decoration-dotted" title="Untrusted or unsafe link protocol">
            {children}
          </span>
        );
      }

      const external = isHttp;
      return (
        <a
          href={href}
          target={external ? '_blank' : undefined}
          rel={external ? 'noreferrer noopener' : undefined}
          className="inline items-baseline text-accent underline underline-offset-2 transition-colors hover:opacity-80"
          {...props}
        >
          {children}
          {external && (
            <ArrowUpRight className="ml-0.5 inline size-3 align-baseline text-note" />
          )}
        </a>
      );
    },
    img({ src = '', alt = '' }) {
      const raw = String(src || '').trim();
      const url = assetUrl(raw);
      if (artifactImageSet.size > 0 && (artifactImageSet.has(raw) || artifactImageSet.has(url))) {
        return null;
      }
      return (
        <img
          src={url}
          alt={alt}
          loading="lazy"
          onClick={() => setLightboxUrl(url)}
          className="my-(--flow-block) block h-auto max-h-[28rem] w-auto max-w-full cursor-zoom-in border border-line bg-raised"
        />
      );
    },
    table({ children }) {
      return (
        <div className="my-(--flow-block) overflow-x-auto border border-line">
          <table>{children}</table>
        </div>
      );
    }
  };

  const props = {
    remarkPlugins: math ? [remarkGfm, math.remark] : [remarkGfm],
    rehypePlugins: math ? [math.rehype] : [],
    components
  };
  const settled = <ReactMarkdown {...props}>{processedContent}</ReactMarkdown>;

  return (
    <div className={streamingTail ? 'md md--streaming' : 'md'}>
      {streaming ? (
        <ErrorBoundary fallback={settled}>
          <Suspense fallback={settled}>
            <StreamingMarkdown {...props} className="live-markdown space-y-0" mode="streaming" isAnimating controls={false}
              skipHtml urlTransform={defaultUrlTransform} parseMarkdownIntoBlocksFn={keepSegmentTogether}>
              {processedContent}
            </StreamingMarkdown>
          </Suspense>
        </ErrorBoundary>
      ) : settled}
    </div>
  );
};
