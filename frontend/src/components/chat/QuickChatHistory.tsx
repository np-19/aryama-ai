import { useState } from 'react';
import { useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { ChevronRight, LogIn, MessageCircle, MessageCircleMore, SquarePen } from 'lucide-react';
import { useActiveSession } from '../../hooks/useActiveSession';
import { useFilteredChatSearch, useSessionsPreview } from '../../hooks/useSessions';
import { useStartQuickChat } from '../../hooks/useStartQuickChat';
import { getGuestSessionId } from '../../lib/api';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { Workbench, WorkbenchHeader } from '../layout/Workbench';
import { Button } from '../ui/Button';
import { EmptyState } from '../ui/EmptyState';
import { SearchField } from '../ui/Field';
import { LoadingState } from '../ui/LoadingState';
import { Tabs } from '../ui/Tabs';
import { ChatArchiveModal } from './ChatArchiveModal';
import { ChatLandingStart, type ChatTurnState } from './ChatLandingStart';
import { ChatHistoryGroups } from './ChatHistoryGroups';
import { type ChatHistorySession } from './ChatHistoryList';
import { ChatSearchResults, type ChatSearchHit } from './ChatSearchResults';

const PREVIEW_LIMIT = 5;
const QUICK_CHAT_SECTIONS = [
  { id: 'start', label: 'New chat', icon: SquarePen },
  { id: 'chats', label: 'Chats', icon: MessageCircleMore }
];

interface QuickChatOutletContext {
  chatTurn: ChatTurnState;
}

export const QuickChatHistory = () => {
  const { authenticated } = useActiveSession();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const { chatTurn } = useOutletContext<QuickChatOutletContext>();
  const startQuickChat = useStartQuickChat();
  const previewQuery = useSessionsPreview({
    quickOnly: true,
    limit: PREVIEW_LIMIT,
    enabled: authenticated
  });
  const pendingDeletes = usePendingDeletes((state) => state.ids);
  const [search, setSearch] = useState('');
  const [archiveOpen, setArchiveOpen] = useState(false);

  const guestSessionId = !authenticated ? getGuestSessionId() : null;
  const pageData = previewQuery.data as
    | ChatHistorySession[]
    | { items?: ChatHistorySession[]; has_more?: boolean }
    | undefined;
  const rawItems = Array.isArray(pageData) ? pageData : pageData?.items || [];
  const sessions = rawItems
    .filter((chat) => !pendingDeletes.has(chat.id) && !chat.space_id)
    .slice(0, PREVIEW_LIMIT);
  const hasMore = Array.isArray(pageData)
    ? rawItems.length > PREVIEW_LIMIT
    : Boolean(pageData?.has_more);

  const { term, isHybrid, isPending, isError, results, localMatches } = useFilteredChatSearch(
    sessions,
    search,
    { quickOnly: true }
  );

  const section = authenticated && searchParams.get('tab') === 'chats' ? 'chats' : 'start';
  const selectSection = (next: string) => {
    if (section === next) return;
    setSearchParams((current) => {
      const params = new URLSearchParams(current);
      if (next === 'start') params.delete('tab');
      else params.set('tab', next);
      return params;
    }, { preventScrollReset: true });
  };
  const showChats = () => {
    selectSection('chats');
    document.getElementById('quick-chat-section-chats')?.focus();
  };
  const showSearch = authenticated && (sessions.length > 0 || Boolean(search));

  return (
    <Workbench>
      <WorkbenchHeader
        title="Quick Chat"
        hideTitle
        description={authenticated ? 'Standalone threads outside your Spaces.' : 'Try Aryama without an account.'}
        actions={!authenticated && !guestSessionId ? (
          <Button
            variant="outline"
            onClick={() => navigate('/login', { state: { from: QUICK_CHAT_PATH } })}
          >
            <LogIn aria-hidden="true" /> Sign in to keep your history
          </Button>
        ) : undefined}
      >

            {authenticated && (
              <Tabs
                items={QUICK_CHAT_SECTIONS}
                value={section}
                onChange={selectSection}
                ariaLabel="Quick Chat sections"
                idPrefix="quick-chat-section"
                panelId="quick-chat-section-panel"
                className="workbench-tabs"
              />
            )}

      </WorkbenchHeader>

          <div
              id={authenticated ? 'quick-chat-section-panel' : undefined}
              role={authenticated ? 'tabpanel' : undefined}
              aria-labelledby={authenticated ? `quick-chat-section-${section}` : undefined}
              tabIndex={authenticated ? 0 : undefined}
              className="quick-desk-panel"
            >
              {section === 'start' && !guestSessionId && (
                <ChatLandingStart
                  chatTurn={chatTurn}
                  latestChat={authenticated ? sessions[0] : undefined}
                  showHistory={authenticated}
                  onShowChats={showChats}
                />
              )}

              {section === 'chats' && showSearch && (
                <div className="chat-history-toolbar">
                  <SearchField
                    aria-label="Search Quick Chats"
                    placeholder="Search chats…"
                    value={search}
                    onChange={(event) => setSearch(event.target.value)}
                  />
                  {hasMore && !term && (
                    <Button variant="outline" aria-haspopup="dialog" onClick={() => setArchiveOpen(true)}>
                      More chats <ChevronRight aria-hidden="true" />
                    </Button>
                  )}
                </div>
              )}

              {!authenticated ? (
                guestSessionId ? (
                  <section className="chat-guest-resume">
                    <MessageCircle aria-hidden="true" />
                    <div>
                      <h2 className="chat-context-heading">You have an active guest chat</h2>
                      <p className="chat-context-copy">
                        Resume in this browser within 48 hours of your last activity, or sign in to save it.
                      </p>
                    </div>
                    <div className="chat-guest-actions">
                      <Button
                        variant="primary"
                        className="study-action"
                        size="lg"
                        onClick={() => navigate(`/uc/${encodeURIComponent(guestSessionId)}`)}
                      >
                        Resume guest chat
                      </Button>
                      <Button
                        variant="outline"
                        size="lg"
                        onClick={() => navigate('/login', { state: { from: QUICK_CHAT_PATH } })}
                      >
                        <LogIn aria-hidden="true" />
                        Sign in
                      </Button>
                      <Button variant="quiet" size="lg" onClick={startQuickChat}>
                        Start new chat
                      </Button>
                    </div>
                  </section>
                ) : (
                  <p className="quick-desk-guest-note">
                    Guest chats can be resumed in this browser for 48 hours after your last activity.
                  </p>
                )
              ) : section !== 'chats' ? null : previewQuery.isPending ? (
                <LoadingState variant="list">Loading chats…</LoadingState>
              ) : previewQuery.isError && !previewQuery.data ? (
                <EmptyState
                  framed
                  tone="error"
                  description="Could not load your chats."
                  action={
                    <Button variant="outline" onClick={() => previewQuery.refetch()}>
                      Retry
                    </Button>
                  }
                />
              ) : sessions.length === 0 ? (
                <EmptyState
                  framed
                  icon={MessageCircleMore}
                  description="No saved Quick Chats yet. Start a new chat to begin."
                  action={
                    <Button variant="primary" className="study-action" onClick={() => selectSection('start')}>
                      <SquarePen aria-hidden="true" /> Start a chat
                    </Button>
                  }
                />
              ) : isHybrid ? (
                <ChatSearchResults
                  query={term}
                  results={results as ChatSearchHit[]}
                  isPending={isPending}
                  isError={isError}
                />
              ) : localMatches.length === 0 ? (
                <EmptyState
                  framed
                  title="No matching chats"
                  description={`No recent Quick Chat titles matched “${term}”.`}
                  action={
                    <>
                      <Button variant="outline" onClick={() => setSearch('')}>
                        Clear search
                      </Button>
                      {hasMore && (
                        <Button variant="quiet" onClick={() => setArchiveOpen(true)}>
                          Search all chats
                        </Button>
                      )}
                    </>
                  }
                />
              ) : (
                <ChatHistoryGroups sessions={localMatches as ChatHistorySession[]} />
              )}
            </div>

      {authenticated && (
        <ChatArchiveModal
          open={archiveOpen}
          onClose={() => setArchiveOpen(false)}
          quickOnly
          title="All Quick Chats"
          scopeLabel="Quick Chats"
        />
      )}
    </Workbench>
  );
};
