import { useNavigate } from 'react-router';
import { AlertCircle, ArrowRight, MessageCircle, Search } from 'lucide-react';
import { useShowVersion } from '../../hooks/useSessions';
import { formatRelative } from '../../lib/format';
import { ListRow } from '../ui/ListRow';
import { LoadingState } from '../ui/LoadingState';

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
    return <LoadingState>Searching chats…</LoadingState>;
  }
  if (isError) return (
    <div className="chat-collection-state" role="alert">
      <AlertCircle aria-hidden="true" />
      <p>Could not search chats.</p>
      <p className="chat-context-copy">Try changing your search.</p>
    </div>
  );
  if (!results.length) {
    return (
      <div className="chat-collection-state">
        <Search aria-hidden="true" />
        <h2 className="chat-context-heading">No matches for “{query}”</h2>
        <p className="chat-context-copy">Try different words. Search looks at titles, messages and topics.</p>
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
    <ul className="chat-history-list" aria-label="Search results">
      {results.map((hit) => (
        <li key={hit.session_id} className="chat-history-row">
          <ListRow density="compact" className="chat-history-result" onClick={() => open(hit)}>
            <MessageCircle aria-hidden="true" />
            <span className="chat-history-info">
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
            <ArrowRight aria-hidden="true" />
          </ListRow>
        </li>
      ))}
    </ul>
  );
};
