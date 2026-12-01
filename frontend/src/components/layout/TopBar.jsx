import { HatGlasses, Menu, PanelLeft, PanelRight, Plus } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { Brand } from '../ui/Brand';
import { TemporaryChatMenu } from '../chat/TemporaryChatMenu';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { useSessionDetail } from '../../hooks/useSessions';
import { useActiveSession } from '../../hooks/useActiveSession';
import { useSpaceDetail } from '../../hooks/useSpaces';
import { cn } from '../../lib/cn';
import { shortcut } from '../../lib/keys';
import { withTemporary } from '../../lib/temporaryChat';

export const TopBar = ({ sessionTitle }) => {
  const { spaceId: routeSpaceId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { sessionId, authenticated, enabled } = useActiveSession();
  const sessionQuery = useSessionDetail(sessionId, { enabled });
  const activeSpaceId =
    routeSpaceId || sessionQuery.data?.session?.space_id || location.state?.spaceId || null;
  const spaceDetailQuery = useSpaceDetail(activeSpaceId);

  const activeSpaceName =
    spaceDetailQuery.data?.space?.name ||
    sessionQuery.data?.session?.space_name ||
    location.state?.spaceName ||
    null;

  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const inspectorTab = useUIStore((state) => state.inspectorTab);
  const toggleInspector = useUIStore((state) => state.toggleInspector);

  const currentTools = useChatStore((state) => state.currentTools);
  const isTemporaryChat = useChatStore((state) => state.isTemporaryChat);

  return (
    <header className="flex h-10 shrink-0 items-center justify-between gap-1.5 border-b border-line bg-canvas px-2 sm:gap-2 sm:px-3">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={toggleSidebar}
          className="flex size-7 shrink-0 items-center justify-center text-muted hover:bg-hover hover:text-ink md:hidden"
          aria-label="Open sidebar"
          title="Open sidebar"
        >
          <Menu className="size-3.5" />
        </button>

        <button
          type="button"
          onClick={toggleSidebar}
          className="hidden size-7 shrink-0 items-center justify-center text-muted hover:bg-hover hover:text-ink md:flex"
          aria-label="Toggle sidebar"
          title={`Toggle sidebar (${shortcut('mod', 'B')})`}
        >
          <PanelLeft className="size-3.5" />
        </button>

        <Brand
          className="shrink-0 md:hidden"
          showWordmark
          wordmarkClassName="hidden min-[480px]:inline"
        />

        <div className="flex min-w-0 items-center gap-1.5 truncate">
          {activeSpaceId && activeSpaceName ? (
            <>
              <button
                type="button"
                onClick={() => navigate(`/s/${activeSpaceId}`)}
                className="label shrink-0 hover:text-ink"
                title={`Open ${activeSpaceName} Space`}
              >
                {activeSpaceName}
              </button>
              <span className="shrink-0 text-note">/</span>
              <span className="truncate text-small font-medium text-ink">
                {location.pathname.endsWith('/chat')
                  ? 'New chat'
                  : routeSpaceId
                    ? 'Overview'
                    : sessionTitle || 'New chat'}
              </span>
              <button
                type="button"
                onClick={() => navigate(`/s/${activeSpaceId}/chat`)}
                title={`New chat in ${activeSpaceName}`}
                aria-label={`New chat in ${activeSpaceName}`}
                className="ml-0.5 flex size-5 shrink-0 items-center justify-center text-muted hover:bg-hover hover:text-ink"
              >
                <Plus className="size-3.5" />
              </button>
            </>
          ) : (
            <span className="truncate text-small font-medium text-ink">
              {sessionTitle || 'New chat'}
            </span>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-0.5">
        {/* Temporary chat is an account feature; guests always get a normal session. */}
        {authenticated && (
          <div className="flex items-center">
            {isTemporaryChat && <TemporaryChatMenu />}
            <button
              type="button"
              aria-pressed={isTemporaryChat}
              aria-label={isTemporaryChat ? 'Turn off temporary chat' : 'Turn on temporary chat'}
              onClick={() => {
                // The URL carries the mode (AppShell syncs the store). An open chat keeps the
                // mode it started in, so switching always lands on a new chat, as in ChatGPT.
                const base = activeSpaceId ? `/s/${activeSpaceId}/chat` : '/';
                navigate(withTemporary(base, !isTemporaryChat));
              }}
              title={
                isTemporaryChat
                  ? "Temporary chat is on: it won't appear in your history"
                  : "Temporary chat: won't appear in your history"
              }
              className={cn(
                'flex size-7 shrink-0 items-center justify-center border transition-colors',
                isTemporaryChat
                  ? 'border-accent bg-accent text-accent-ink'
                  : 'border-transparent text-muted hover:bg-hover hover:text-ink'
              )}
            >
              <HatGlasses className="size-3.5" />
            </button>
          </div>
        )}

        <button
          type="button"
          onClick={() => toggleInspector()}
          aria-pressed={Boolean(inspectorTab)}
          aria-label="Toggle inspector"
          title={`Toggle inspector (${shortcut('mod', 'J')})`}
          className={cn(
            'relative flex size-7 shrink-0 items-center justify-center border transition-colors',
            inspectorTab
              ? 'border-accent bg-accent text-accent-ink'
              : 'border-transparent text-muted hover:bg-hover hover:text-ink'
          )}
        >
          <PanelRight className="size-3.5" />
          {currentTools.length > 0 && (
            <span
              className={cn(
                'absolute right-0.5 top-0.5 size-1.5 animate-pulse',
                inspectorTab ? 'bg-accent-ink' : 'bg-success'
              )}
            />
          )}
        </button>
      </div>
    </header>
  );
};
