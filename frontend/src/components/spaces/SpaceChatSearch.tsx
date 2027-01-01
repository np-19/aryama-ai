import { useState } from 'react';
import { ChevronRight } from 'lucide-react';
import { useFilteredChatSearch } from '../../hooks/useSessions';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { ChatArchiveModal } from '../chat/ChatArchiveModal';
import { ChatHistoryGroups } from '../chat/ChatHistoryGroups';
import { ChatSearchResults, type ChatSearchHit } from '../chat/ChatSearchResults';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { SearchField } from '../ui/Field';
import type { ChatSession } from '../../types/api';
import './space-study.css';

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
    <div className="chat-history-view">
      <div className="chat-history-toolbar">
        <SearchField
          aria-label="Search chats in this Space"
          placeholder="Search chats…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        {hasMore && !term && (
          <Button variant="outline" title="Open the chat archive" aria-haspopup="dialog" onClick={() => setArchiveOpen(true)}>
            More chats
            <ChevronRight aria-hidden="true" />
          </Button>
        )}
      </div>
      <section aria-label={term ? 'Matching chats' : 'Recent chats'}>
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
          <EmptyState
            framed
            title="No matching chats"
            description={`No recent chat titles in ${spaceName} matched “${term}”.`}
            action={
              <>
                <Button variant="outline" onClick={() => setSearch('')}>Clear search</Button>
                {hasMore && (
                  <Button variant="quiet" aria-haspopup="dialog" onClick={() => setArchiveOpen(true)}>
                    Search all chats
                  </Button>
                )}
              </>
            }
          />
        ) : (
          <ChatHistoryGroups sessions={localMatches} spaceId={spaceId} spaceName={spaceName} />
        )}
      </section>

      <ChatArchiveModal
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        spaceId={spaceId}
        title={`Chats in ${spaceName}`}
        scopeLabel={spaceName}
        spaceIcon={spaceIcon ?? undefined}
      />
    </div>
  );
};
