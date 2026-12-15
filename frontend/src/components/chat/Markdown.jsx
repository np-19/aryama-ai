import { lazy, Suspense, useMemo, useRef } from 'react';
import ReactMarkdown, { defaultUrlTransform } from 'react-markdown';
import remarkGfm from 'remark-gfm';
import { ArrowUpRight, BookOpen } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { assetUrl } from '../../lib/api';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { PlainButton } from '../ui/ListRow';
import { CodeBlock } from './CodeBlock';
import { OutsideImage } from './OutsideImage';
import { hasMath, prepareMath, useMathPlugins } from '../../lib/math';

const StreamingMarkdown = lazy(() =>
  import('streamdown').then((module) => ({ default: module.Streamdown }))
);
// Link and footnote definitions stay in the same parse as the rest of the reply.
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
const containsImage = (node) => node?.tagName === 'img' || node?.children?.some(containsImage);

function MarkdownImage({ url, alt, onPreview }) {
  const previewRef = useRef(null);
  return (
    <OutsideImage src={url} alt={alt} previewRef={previewRef} className="my-(--flow-block)">
      <PlainButton
        ref={previewRef}
        aria-label={alt ? `Preview image: ${alt}` : 'Preview image'}
        onClick={() => onPreview(url)}
        className="my-(--flow-block) inline-block max-w-full cursor-zoom-in rounded-surface align-middle"
      >
        <img
          src={url}
          alt={alt}
          loading="lazy"
          referrerPolicy="no-referrer"
          className="block h-auto max-h-[28rem] w-auto max-w-full rounded-surface border border-line bg-raised"
        />
      </PlainButton>
    </OutsideImage>
  );
}

export const Markdown = ({
  children,
  tools = EMPTY_LIST,
  streaming = false,
  streamingTail = false,
  shownImages = EMPTY_LIST
}) => {
  const setLightboxUrl = useUIStore((state) => state.setLightboxUrl);
  const setActiveSource = useUIStore((state) => state.setActiveSource);
  const cited = linkifyCitations(children);
  const needMath = hasMath(cited);
  const math = useMathPlugins(needMath);
  const processedContent = math ? prepareMath(cited) : cited;
  // Stable renderers keep keyboard focus when the conversation rerenders while scrolling.
  const components = useMemo(() => {
    // Generated images are shown above the reply; a Markdown embed of the same
    // address would be a second copy.
    const shownImageSet = new Set();
    for (const img of shownImages) {
      if (typeof img !== 'string' || !img.trim()) continue;
      const raw = img.trim();
      shownImageSet.add(raw);
      shownImageSet.add(assetUrl(raw));
    }

    return {
      strong({ children }) {
        return <strong>{children}</strong>;
      },
      pre({ children }) {
        const child = Array.isArray(children) ? children[0] : children;
        const className = child?.props?.className || '';
        const match = /language-(\S+)/.exec(className);
        const code = extractText(child?.props?.children).replace(/\n$/, '');

        if (!child?.props) {
          return <pre className="my-(--flow-block) overflow-x-auto rounded-surface border border-line bg-code-bg p-3 text-code-ink">{children}</pre>;
        }

        return <CodeBlock language={match?.[1]}>{code}</CodeBlock>;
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
      a({ href = '', children, node, ...props }) {
        if (href.startsWith('#cite:')) {
          const params = new URLSearchParams(href.slice(6));
          const docName = params.get('doc') || 'Document';
          const pageNum = params.get('page');
          return (
            <PlainButton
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
              className="mx-0.5 inline text-ink underline decoration-line-strong underline-offset-2 hover:decoration-ink"
            >
              <BookOpen aria-hidden="true" className="mr-0.5 inline-block size-3 align-baseline" />
              {children}
            </PlainButton>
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
        // A linked image needs separate targets for preview and navigation.
        if (containsImage(node)) {
          return (
            <>
              {children}
              <a
                href={href}
                target={external ? '_blank' : undefined}
                rel={external ? 'noreferrer noopener' : undefined}
                className="ml-1 inline-flex items-center text-accent"
                {...props}
                aria-label="Open image link"
                title="Open image link"
              >
                <ArrowUpRight aria-hidden="true" className="size-3.5" />
              </a>
            </>
          );
        }
        return (
          <a
            href={href}
            target={external ? '_blank' : undefined}
            rel={external ? 'noreferrer noopener' : undefined}
            className="inline items-baseline text-accent underline underline-offset-2 transition-opacity hover:opacity-80"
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
        if (shownImageSet.size > 0 && (shownImageSet.has(raw) || shownImageSet.has(url))) {
          return null;
        }
        return <MarkdownImage url={url} alt={alt} onPreview={setLightboxUrl} />;
      },
      table({ children }) {
        return (
          <div className="my-(--flow-block) overflow-x-auto border border-line">
            <table>{children}</table>
          </div>
        );
      }
    };
  }, [setActiveSource, setLightboxUrl, shownImages, tools]);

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
