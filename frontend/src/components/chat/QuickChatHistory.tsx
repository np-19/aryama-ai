import { useState } from 'react';
import { Link, useNavigate, useOutletContext, useSearchParams } from 'react-router';
import { ChevronRight, LogIn, MessageCircle, MessageCircleMore, SquarePen } from 'lucide-react';
import { useActiveSession } from '../../hooks/useActiveSession';
import { useFilteredChatSearch, useSessionsPreview } from '../../hooks/useSessions';
import { useStartQuickChat } from '../../hooks/useStartQuickChat';
import { getGuestSessionId } from '../../lib/api';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { usePendingDeletes } from '../../lib/deleteWithUndo';
import { groupSessions } from '../../lib/format';
import { Button } from '../ui/Button';
import { SearchField } from '../ui/Field';
import { Skeleton } from '../ui/Skeleton';
import { Tabs } from '../ui/Tabs';
import { ChatArchiveModal } from './ChatArchiveModal';
import { ChatLandingStart, type ChatTurnState } from './ChatLandingStart';
import { ChatHistoryList, type ChatHistorySession } from './ChatHistoryList';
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
    <div className="quick-chat-page">
      <div className="quick-chat-scroll">
        <div className="quick-chat-upper motion-content">
          <header className="quick-chat-head">
            <div className="min-w-0">
              <h1 className="workspace-title">Quick Chat</h1>
              <p className="mt-1.5 text-body text-muted">
                {authenticated ? 'Standalone threads outside your Spaces.' : 'Try Aryama without an account.'}
              </p>
            </div>
          </header>

          {authenticated && (
            <Tabs
              items={QUICK_CHAT_SECTIONS}
              value={section}
              onChange={selectSection}
              ariaLabel="Quick Chat sections"
              idPrefix="quick-chat-section"
              panelId="quick-chat-section-panel"
              className="workspace-tabs"
            />
          )}
          <div
            id={authenticated ? 'quick-chat-section-panel' : undefined}
            role={authenticated ? 'tabpanel' : undefined}
            aria-labelledby={authenticated ? `quick-chat-section-${section}` : undefined}
            tabIndex={authenticated ? 0 : undefined}
            className="chat-landing-panel"
          >
            {section === 'start' && !guestSessionId && (
              <ChatLandingStart
                chatTurn={chatTurn}
                latestChat={authenticated ? sessions[0] : undefined}
                onShowChats={showChats}
              />
            )}

            {section === 'chats' && showSearch && (
              <div className="workspace-toolbar mb-4">
                <SearchField
                  aria-label="Search Quick Chats"
                  placeholder="Search titles, messages, or topics…"
                  value={search}
                  onChange={(event) => setSearch(event.target.value)}
                  className="quick-chat-search"
                />
              </div>
            )}

            {!authenticated ? (
              guestSessionId ? (
                <section className="border-y border-line py-5">
                  <div className="flex flex-wrap items-start justify-between gap-4">
                    <div className="min-w-0">
                      <h2 className="text-title font-semibold">You have an active guest chat</h2>
                      <p className="mt-1 text-body text-muted">
                        Resume in this browser within 48 hours of your last activity, or sign in to save it.
                      </p>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="primary"
                        size="lg"
                        onClick={() => navigate(`/uc/${encodeURIComponent(guestSessionId)}`)}
                      >
                        <MessageCircle aria-hidden="true" />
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
                  </div>
                </section>
              ) : (
                <p className="border-t border-line pt-4 text-small text-muted">
                  Guest chats can be resumed in this browser for 48 hours after your last activity.{' '}
                  <Link
                    to="/login"
                    state={{ from: QUICK_CHAT_PATH }}
                    className="font-medium text-ink underline underline-offset-4 hover:text-accent"
                  >
                    Sign in
                  </Link>{' '}
                  to save your Quick Chat history across devices.
                </p>
              )
            ) : section !== 'chats' ? null : previewQuery.isPending ? (
              <div className="space-y-2 border-t border-line pt-4" role="status" aria-label="Loading chats">
                {[1, 2, 3].map((item) => (
                  <Skeleton key={item} className="block h-11 w-full rounded-bench" />
                ))}
              </div>
            ) : previewQuery.isError && !previewQuery.data ? (
              <div className="workspace-empty" role="alert">
                <p className="text-body text-muted">Could not load your chats.</p>
                <Button variant="outline" className="mt-3" onClick={() => previewQuery.refetch()}>
                  Retry
                </Button>
              </div>
            ) : sessions.length === 0 ? (
              <p className="border-t border-line pt-4 text-small text-muted">
                No saved Quick Chats yet. Start a new chat to begin.
              </p>
            ) : isHybrid ? (
              <ChatSearchResults
                query={term}
                results={results as ChatSearchHit[]}
                isPending={isPending}
                isError={isError}
              />
            ) : localMatches.length === 0 ? (
              <div className="workspace-empty">
                <h2 className="text-title font-semibold">No matching chats</h2>
                <p className="mt-1 text-body text-muted">
                  No recent Quick Chat titles matched “{term}”.
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  <Button variant="outline" onClick={() => setSearch('')}>
                    Clear search
                  </Button>
                  {hasMore && (
                    <Button variant="quiet" onClick={() => setArchiveOpen(true)}>
                      Search all chats
                    </Button>
                  )}
                </div>
              </div>
            ) : (
              <>
                <div className="quick-chat-groups">
                  {groupSessions(localMatches as ChatHistorySession[]).map(({ label, sessions: group }) => (
                    <section key={label} className="quick-chat-group">
                      <h2 className="label mb-1.5">{label}</h2>
                      <ChatHistoryList sessions={group} />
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
        </div>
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
    </div>
  );
};
