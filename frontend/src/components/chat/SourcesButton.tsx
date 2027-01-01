import { useCallback, useRef, useState } from 'react';
import { ArrowUpRight, BookOpen } from 'lucide-react';
import { collectSources, type CollectedSource, type ToolBlockItem } from '../../lib/toolBlocks';
import { Button } from '../ui/Button';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { FloatingPanel } from '../ui/Floating';

// Sources from search_web / fetch_web_page. They never sit as a block after the
// reply: a small "N sources" button in the message header opens the list in a
// popover. Pages that were read come first.

interface SourcesListProps {
  pages: CollectedSource[];
}

const SourcesList = ({ pages }: SourcesListProps) => {
  return (
    <ol data-testid="sources-list" className="chat-source-list">
      {pages.map((page, index) => (
        <li
          key={page.url}
          className="chat-source-row"
        >
          <span className="pt-px font-mono text-caption text-muted">[{index + 1}]</span>
          <span className="min-w-0">
            <a
              href={page.url}
              target="_blank"
              rel="noopener noreferrer"
              className="text-ink underline decoration-accent underline-offset-2 [overflow-wrap:anywhere]"
            >
              {page.title}
              <ArrowUpRight aria-hidden="true" className="ml-1 inline size-3" />
            </a>
            {page.domain ? (
              <span className="block text-caption text-muted">{page.domain}</span>
            ) : null}
            {page.read ? (
              <span className="chat-source-read">
                read
              </span>
            ) : null}
          </span>
          {page.snippet ? (
            <span className="col-start-2 text-muted">
              {page.snippet}
            </span>
          ) : null}
        </li>
      ))}
    </ol>
  );
};

export interface SourcesButtonProps {
  tools?: ToolBlockItem[];
}

// The reply's sources stay out of the text: a small "N sources" button in the
// message header (site initials + count) opens the list in a popover.
export const SourcesButton = ({ tools = [] }: SourcesButtonProps) => {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);
  const close = useCallback(() => setOpen(false), []);
  useFloatingDismiss([ref, panelRef], open, close);
  const pages = collectSources(tools);
  if (pages.length === 0) return null;

  const readCount = pages.filter((page) => page.read).length;

  return (
    <>
      <Button
        ref={ref}
        variant="quiet"
        size="mini"
        data-testid="sources-button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className="chat-sources-trigger"
      >
        <BookOpen aria-hidden="true" />
        {pages.length} {pages.length === 1 ? 'source' : 'sources'}
      </Button>
      <FloatingPanel
        open={open}
        anchorRef={ref}
        panelRef={panelRef}
        width={390}
        height={290}
        role="dialog"
        aria-label="Sources"
        className="chat-popover w-[24.375rem]"
      >
        <p className="chat-popover-heading">
          Sources{readCount ? <span>{readCount} read</span> : null}
        </p>
        <SourcesList pages={pages} />
      </FloatingPanel>
    </>
  );
};
