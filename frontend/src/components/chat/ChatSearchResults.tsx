import { useNavigate } from 'react-router';
import { MessageCircle } from 'lucide-react';
import { useShowVersion } from '../../hooks/useSessions';
import { formatRelative } from '../../lib/format';
import { ListRow } from '../ui/ListRow';
import { Skeleton } from '../ui/Skeleton';

export interface ChatSearchHit {
  session_id: string;
  version_id?: string | null;
  title?: string | null;
  snippet?: string | null;
  space_id?: string | null;
  space_name?: string | null;
  updated_at?: string | null;
}

export interface ChatSearchResultsProps {
  query: string;
  results: ChatSearchHit[];
  isPending: boolean;
  isError: boolean;
  spaceId?: string | null;
  spaceName?: string | null;
}

// Hybrid (keyword + meaning + title) search hits, from the same endpoint as the Ctrl+K search.
export const ChatSearchResults = ({
  query,
  results,
  isPending,
  isError,
  spaceId = null,
  spaceName
}: ChatSearchResultsProps) => {
  const navigate = useNavigate();
  const { mutateAsync: showVersion } = useShowVersion();

  if (isPending) {
    return (
      <div className="space-y-2" role="status" aria-label="Searching chats">
        {[1, 2, 3].map((item) => <Skeleton key={item} className="block h-12 w-full rounded-bench" />)}
      </div>
    );
  }
  if (isError) return <p className="text-body text-muted" role="alert">Could not search chats.</p>;
  if (!results.length) {
    return (
      <div className="workspace-empty">
        <h2 className="text-title font-semibold">No matches for “{query}”</h2>
        <p className="mt-1 text-body text-muted">Try different words. Search looks at titles, messages and topics.</p>
      </div>
    );
  }

  const open = async (hit: ChatSearchHit) => {
    // A match inside an earlier version opens the chat on that version.
    if (hit.version_id) await showVersion({ sessionId: hit.session_id, messageId: hit.version_id }).catch(() => {});
    navigate(`/c/${hit.session_id}`, {
      state: { spaceId: hit.space_id || spaceId, spaceName: hit.space_name || spaceName }
    });
  };

  return (
    <ul aria-label="Search results">
      {results.map((hit) => (
        <li key={hit.session_id} className="workspace-list-row">
          <ListRow density="compact" className="workspace-list-link" onClick={() => open(hit)}>
            <span className="workspace-row-glyph"><MessageCircle aria-hidden="true" /></span>
            <span className="min-w-0 flex-1">
              <span className="block truncate text-small font-medium">{hit.title || 'Untitled chat'}</span>
              {hit.snippet && <span className="block truncate text-caption text-muted">{hit.snippet}</span>}
            </span>
            {hit.updated_at && (
              <time
                dateTime={hit.updated_at}
                className="shrink-0 font-mono text-caption tabular-nums text-muted"
              >
                {formatRelative(hit.updated_at)}
              </time>
            )}
          </ListRow>
        </li>
      ))}
    </ul>
  );
};
