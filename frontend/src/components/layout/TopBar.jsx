import { HatGlasses, Menu, PanelLeft, PanelRight, Plus } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { Brand } from '../ui/Brand';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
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
        <IconButton label="Open sidebar" onClick={toggleSidebar} className="md:hidden">
          <Menu />
        </IconButton>

        <IconButton
          label="Toggle sidebar"
          title={`Toggle sidebar (${shortcut('mod', 'B')})`}
          onClick={toggleSidebar}
          className="max-md:hidden"
        >
          <PanelLeft />
        </IconButton>

        <Brand
          className="shrink-0 md:hidden"
          showWordmark
          wordmarkClassName="hidden min-[480px]:inline"
        />

        <div className="flex min-w-0 items-center gap-1.5 truncate">
          {activeSpaceId && activeSpaceName ? (
            <>
              <Button
                variant="ghost"
                size="inline"
                mono
                onClick={() => navigate(`/s/${activeSpaceId}`)}
                title={`Open ${activeSpaceName} Space`}
              >
                {activeSpaceName}
              </Button>
              <span className="shrink-0 text-note">/</span>
              <span className="truncate text-small font-medium text-ink">
                {location.pathname.endsWith('/chat')
                  ? 'New chat'
                  : routeSpaceId
                    ? 'Overview'
                    : sessionTitle || 'New chat'}
              </span>
              <IconButton
                size="sm"
                label={`New chat in ${activeSpaceName}`}
                onClick={() => navigate(`/s/${activeSpaceId}/chat`)}
              >
                <Plus />
              </IconButton>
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
            <IconButton
              pressed={isTemporaryChat}
              label={isTemporaryChat ? 'Turn off temporary chat' : 'Turn on temporary chat'}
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
            >
              <HatGlasses />
            </IconButton>
          </div>
        )}

        <IconButton
          pressed={Boolean(inspectorTab)}
          label="Toggle inspector"
          title={`Toggle inspector (${shortcut('mod', 'J')})`}
          onClick={() => toggleInspector()}
          className="relative"
        >
          <PanelRight />
          {currentTools.length > 0 && (
            <span
              className={cn(
                'absolute right-0.5 top-0.5 size-1.5 animate-pulse',
                inspectorTab ? 'bg-accent-ink' : 'bg-success'
              )}
            />
          )}
        </IconButton>
      </div>
    </header>
  );
};
