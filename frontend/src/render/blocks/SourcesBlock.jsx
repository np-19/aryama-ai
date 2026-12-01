import { useState } from 'react';
import { BlockFrame } from '../BlockFrame';
import { collectSources, SOURCE_TOOLS, toolEventSource } from '../toolBlocks';

// App-built SOURCES block (kind colour c1), shown after the reply when
// search_web / fetch_web_page ran. Pages that were read come first (READ), then
// search hits. The first 5 show inline with a + N MORE toggle; EXPAND shows all.

const INLINE_LIMIT = 5;

export const SourcesBlock = ({ tools = [] }) => {
  const [showAll, setShowAll] = useState(false);
  const pages = collectSources(tools);
  if (pages.length === 0) return null;

  const readCount = pages.filter((page) => page.read).length;
  const extra = pages.length - INLINE_LIMIT;

  return (
    <BlockFrame
      kind="sources"
      expandable={extra > 0}
      title={`${pages.length} ${pages.length === 1 ? 'page' : 'pages'}`}
      status={readCount ? `${readCount} read` : undefined}
      origin="app"
      source={toolEventSource(tools.filter((tool) => SOURCE_TOOLS.has(tool.name)))}
    >
      <ol data-testid="sources-list" className="m-0 grid list-none gap-2 p-0 pt-1">
        {pages.map((page, index) => (
          <li
            key={page.url}
            data-fold={!showAll && index >= INLINE_LIMIT ? 'hidden' : undefined}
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
              <span className="col-start-2 truncate text-muted">{page.snippet}</span>
            ) : null}
          </li>
        ))}
      </ol>
      {extra > 0 ? (
        <button
          type="button"
          data-fold-control
          onClick={() => setShowAll((v) => !v)}
          aria-expanded={showAll}
          className="mt-2 -ml-1.5 h-6 px-1.5 font-mono text-caption uppercase tracking-[0.08em] text-muted transition-colors hover:bg-hover hover:text-ink"
        >
          {showAll ? 'Show less' : `+ ${extra} more`}
        </button>
      ) : null}
    </BlockFrame>
  );
};
