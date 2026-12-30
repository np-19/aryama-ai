import { useRef, type AnchorHTMLAttributes, type HTMLAttributes, type ReactNode } from 'react';
import { ArrowUpRight, BookOpen } from 'lucide-react';
import { PlainButton } from '../../ui/ListRow';
import { OutsideImage } from '../OutsideImage';
import { containsImage, findSourceChunk, type HastNodeLike } from './utils';
import type { ToolBlockItem } from '../../../lib/toolBlocks';
import type { TurnSource } from '../../../lib/inspector';

export interface MarkdownImageProps {
  url: string;
  alt: string;
  onPreview: (url: string) => void;
}

export function MarkdownImage({ url, alt, onPreview }: MarkdownImageProps) {
  const previewRef = useRef<HTMLButtonElement>(null);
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

export type CitationSource = Omit<TurnSource, 'isLive'> & { isLive?: boolean };

export interface CitationLinkProps {
  href: string;
  children?: ReactNode;
  tools?: ToolBlockItem[];
  onOpenSource: (source: CitationSource) => void;
}

export function CitationLink({ href, children, tools, onOpenSource }: CitationLinkProps) {
  const params = new URLSearchParams(href.slice(6));
  const docName = params.get('doc') || 'Document';
  const pageNum = params.get('page');

  return (
    <PlainButton
      onClick={() => {
        const matched = findSourceChunk(tools, docName, pageNum);
        onOpenSource({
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
      className="mx-0.5 inline text-ink underline decoration-line-strong underline-offset-3 transition-colors hover:decoration-ink"
    >
      <BookOpen aria-hidden="true" className="mr-0.5 inline-block size-3 align-baseline" />
      {children}
    </PlainButton>
  );
}

export interface MarkdownLinkProps extends AnchorHTMLAttributes<HTMLAnchorElement> {
  href?: string;
  children?: ReactNode;
  node?: HastNodeLike;
  tools?: ToolBlockItem[];
  onOpenSource: (source: CitationSource) => void;
}

export function MarkdownLink({
  href = '',
  children,
  node,
  tools,
  onOpenSource,
  ...props
}: MarkdownLinkProps) {
  if (href.startsWith('#cite:')) {
    return (
      <CitationLink href={href} tools={tools} onOpenSource={onOpenSource}>
        {children}
      </CitationLink>
    );
  }

  const isInternal = href.startsWith('#') || href.startsWith('/');
  const isHttp = /^https?:\/\//i.test(href);
  const isMailto = /^mailto:/i.test(href);
  const isSafe = isInternal || isHttp || isMailto;

  if (!isSafe) {
    return (
      <span
        className="inline items-baseline text-muted underline decoration-dotted"
        title="Untrusted or unsafe link protocol"
      >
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
      className="inline items-baseline text-accent underline decoration-line-strong underline-offset-3 transition-colors hover:decoration-accent"
      {...props}
    >
      {children}
      {external && (
        <ArrowUpRight aria-hidden="true" className="ml-0.5 inline size-3 align-baseline text-note" />
      )}
    </a>
  );
}

export type InlineCodeProps = HTMLAttributes<HTMLElement> & {
  children?: ReactNode;
  node?: unknown;
};

export function InlineCode({ children, ...props }: InlineCodeProps) {
  return (
    <code className="chat-inline-code" {...props}>
      {children}
    </code>
  );
}
