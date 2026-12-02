import { useCallback, useRef, useState } from 'react';
import { collectSources } from '../toolBlocks';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { useDismiss } from '../../hooks/useDismiss';
import { MenuPopover } from '../../components/ui/Menu';

// Sources from search_web / fetch_web_page. They never sit as a block after the
// reply: a small "N sources" button in the message header (site initials and a
// count) opens the list in a popover. Pages that were read come first.

const SourcesList = ({ pages }) => {
  return (
    <ol data-testid="sources-list" className="m-0 grid list-none gap-2 p-0 pt-1">
      {pages.map((page, index) => (
        <li
          key={page.url}
          className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-2.5 text-aside leading-[1.5]"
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
            </a>
            {page.domain ? (
              <span className="ml-1.5 font-mono text-caption text-muted">{page.domain}</span>
            ) : null}
            {page.read ? (
              <span className="ml-1.5 font-mono text-caption uppercase tracking-[0.08em] text-note">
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

// The reply's sources stay out of the text: a small "N sources" button in the
// message header (site initials + count) opens the list in a popover.
export const SourcesButton = ({ tools = [] }) => {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const close = useCallback(() => setOpen(false), []);
  useDismiss(ref, open, close);
  const pages = collectSources(tools);
  if (pages.length === 0) return null;

  const readCount = pages.filter((page) => page.read).length;
  const initials = [];
  for (const page of pages) {
    const letter = (page.domain || page.title || '?').replace(/^www\./, '').charAt(0).toUpperCase();
    if (!initials.includes(letter)) initials.push(letter);
    if (initials.length === 3) break;
  }

  return (
    <span ref={ref} className="relative inline-flex">
      <Button
        variant="ghost"
        size="mini"
        mono
        data-testid="sources-button"
        aria-expanded={open}
        aria-haspopup="dialog"
        onClick={() => setOpen((v) => !v)}
        className="gap-1.5"
      >
        <span aria-hidden="true" className="flex">
          {initials.map((letter, i) => (
            <span
              key={letter}
              className={cn(
                'inline-flex size-3.5 items-center justify-center border border-line bg-raised font-mono text-tiny leading-none text-ink-soft',
                i > 0 && '-ml-1'
              )}
            >
              {letter}
            </span>
          ))}
        </span>
        {pages.length} {pages.length === 1 ? 'source' : 'sources'}
      </Button>
      <MenuPopover
        open={open}
        placement="start"
        role="dialog"
        aria-label="Sources"
        className="max-h-[60vh] w-[26rem] overflow-y-auto p-3"
      >
        <p className="m-0 pb-1 font-mono text-caption uppercase tracking-[0.08em] text-note">
          Sources{readCount ? ` · ${readCount} read` : ''}
        </p>
        <SourcesList pages={pages} />
      </MenuPopover>
    </span>
  );
};
