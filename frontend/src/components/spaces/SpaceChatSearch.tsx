import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useFilteredChatSearch } from '../../hooks/useSessions';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { groupSessions } from '../../lib/format';
import { ChatArchiveModal } from '../chat/ChatArchiveModal';
import { ChatHistoryList } from '../chat/ChatHistoryList';
import { ChatSearchResults, type ChatSearchHit } from '../chat/ChatSearchResults';
import { Button } from '../ui/Button';
import { SearchField } from '../ui/Field';
import type { ChatSession } from '../../types/api';

const PREVIEW_LIMIT = 5;

export interface SpaceChatSearchProps {
  spaceId: string;
  spaceIcon?: string | null;
  spaceName?: string;
  sessions?: ChatSession[];
  hasMore?: boolean;
}

// Search chats in this Space only: titles, message text and topics (hybrid search).
export const SpaceChatSearch = ({
  spaceId,
  spaceIcon,
  spaceName = 'this Space',
  sessions: initialSessions = [],
  hasMore: initialHasMore = false,
}: SpaceChatSearchProps) => {
  const [search, setSearch] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);
  const pendingDeletes = usePendingDeletes((state) => state.ids);

  const visibleInitial = initialSessions.filter((chat) => !pendingDeletes.has(chat.id));
  const sessions = visibleInitial.slice(0, PREVIEW_LIMIT);
  const hasMore = initialHasMore || visibleInitial.length > PREVIEW_LIMIT;

  const { term, isHybrid, isPending, isError, results, localMatches } = useFilteredChatSearch(
    sessions,
    search,
    { spaceId }
  ) as {
    term: string;
    isHybrid: boolean;
    isPending: boolean;
    isError: boolean;
    results: ChatSearchHit[];
    localMatches: ChatSession[];
  };

  return (
    <>
      <div className="workspace-toolbar">
        <SearchField
          aria-label="Search chats in this Space"
          placeholder="Search chats in this Space"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          className="quick-chat-search"
        />
      </div>
      <div className="mt-4">
        {isHybrid ? (
          <ChatSearchResults
            query={term}
            results={results}
            isPending={isPending}
            isError={isError}
            spaceId={spaceId}
            spaceName={spaceName}
          />
        ) : localMatches.length === 0 ? (
          <div className="workspace-empty">
            <h2 className="text-title font-semibold">No matching chats</h2>
            <p className="mt-1 text-body text-muted">
              No recent chat titles in {spaceName} matched “{term}”.
            </p>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <Button variant="outline" onClick={() => setSearch('')}>Clear search</Button>
              {hasMore && (
                <Button variant="ghost" onClick={() => setArchiveOpen(true)}>
                  Search all chats
                </Button>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="quick-chat-groups">
              {groupSessions(localMatches).map(({ label, sessions: group }) => (
                <section key={label} className="quick-chat-group">
                  <h2 className="label mb-1.5">{label}</h2>
                  <ChatHistoryList sessions={group} spaceId={spaceId} spaceName={spaceName} />
                </section>
              ))}
            </div>
            {hasMore && !term && (
              <div className="mt-3 flex items-center justify-between border-t border-line pt-3">
                <Button variant="outline" size="md" onClick={() => setArchiveOpen(true)}>
                  More
                  <ChevronRight aria-hidden="true" />
                </Button>
              </div>
            )}
          </>
        )}
      </div>

      <ChatArchiveModal
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        spaceId={spaceId}
        title={`Chats in ${spaceName}`}
        scopeLabel={spaceName}
        spaceIcon={spaceIcon ?? undefined}
      />
    </>
  );
};
