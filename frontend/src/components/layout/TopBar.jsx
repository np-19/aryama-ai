import { Gauge, Ghost, Menu, Moon, PanelLeft, PanelRight, Plus, Sun } from 'lucide-react';
import { useLocation, useNavigate, useParams } from 'react-router';
import { Brand } from '../ui/Brand';
import { ModelSelector } from '../chat/ModelSelector';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { useSessionDetail } from '../../hooks/useSessions';
import { useActiveSession } from '../../hooks/useActiveSession';
import { useSpaceDetail } from '../../hooks/useSpaces';
import { useModels } from '../../hooks/useModels';
import { useTheme } from '../../hooks/useTheme';
import { useInspectorTimeline } from '../../hooks/useInspectorTimeline';
import { formatTokens } from '../../lib/format';
import { cn } from '../../lib/cn';

export const TopBar = ({ sessionTitle }) => {
  const { spaceId: routeSpaceId } = useParams();
  const location = useLocation();
  const navigate = useNavigate();
  const { sessionId, authenticated, enabled } = useActiveSession();
  const sessionQuery = useSessionDetail(sessionId, { enabled });
  const activeSpaceId =
    routeSpaceId || sessionQuery.data?.session?.space_id || location.state?.spaceId || null;
  const spaceDetailQuery = useSpaceDetail(activeSpaceId);
  const { data: models = [] } = useModels();

  const activeSpaceName =
    spaceDetailQuery.data?.space?.name ||
    sessionQuery.data?.session?.space_name ||
    location.state?.spaceName ||
    null;

  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const inspectorTab = useUIStore((state) => state.inspectorTab);
  const toggleInspector = useUIStore((state) => state.toggleInspector);
  const openSettings = useUIStore((state) => state.openSettings);
  const showContextMeter = useUIStore((state) => state.showContextMeter);
  const setThemeMode = useUIStore((state) => state.setThemeMode);
  const resolvedTheme = useTheme();

  const isStreaming = useChatStore((state) => state.isStreaming);
  const activePrompt = useChatStore((state) => state.activePrompt);
  const streamingContent = useChatStore((state) => state.streamingContent);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
  const currentUsage = useChatStore((state) => state.currentUsage);
  const activeAttachments = useChatStore((state) => state.activeAttachments);
  const selectedModel = useChatStore((state) => state.selectedModel);
  const isTemporaryChat = useChatStore((state) => state.isTemporaryChat);
  const setIsTemporaryChat = useChatStore((state) => state.setIsTemporaryChat);

  const activeModelSpec = models.find((m) => m.id === selectedModel);
  const activeContextWindow = activeModelSpec?.context_window || 1048576;

  const { usageSummary } = useInspectorTimeline(
    showContextMeter
      ? {
          messages: sessionQuery.data?.messages || [],
          isStreaming,
          activePrompt,
          streamingContent,
          currentTools,
          currentImages,
          currentUsage,
          activeAttachments,
          selectedModel,
          activeContextWindow
        }
      : { activeContextWindow }
  );

  const ctxPct =
    usageSummary && usageSummary.contextWindow > 0
      ? Math.min(100, (usageSummary.contextTokens / usageSummary.contextWindow) * 100)
      : 0;

  return (
    <header className="flex h-12 shrink-0 items-center justify-between gap-1.5 border-b border-line bg-canvas px-2 sm:gap-2 sm:px-3">
      <div className="flex min-w-0 flex-1 items-center gap-1.5 sm:gap-2">
        <button
          type="button"
          onClick={toggleSidebar}
          className="flex size-8 shrink-0 items-center justify-center text-muted hover:bg-hover hover:text-ink md:hidden"
          aria-label="Open sidebar"
          title="Open sidebar"
        >
          <Menu className="size-4" />
        </button>

        <button
          type="button"
          onClick={toggleSidebar}
          className="hidden size-8 shrink-0 items-center justify-center text-muted hover:bg-hover hover:text-ink md:flex"
          aria-label="Toggle sidebar"
          title="Toggle sidebar (⌘B)"
        >
          <PanelLeft className="size-4" />
        </button>

        <Brand
          className="shrink-0 md:hidden"
          showWordmark
          wordmarkClassName="hidden min-[480px]:inline"
        />

        <span className="hidden h-4 w-px bg-line md:block" />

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
                  ? 'New session'
                  : routeSpaceId
                    ? 'Space'
                    : sessionTitle || 'New session'}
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
            <>
              <span className="label hidden shrink-0 sm:inline">Session</span>
              <span className="hidden shrink-0 text-note sm:inline">/</span>
              <span className="truncate text-small font-medium text-ink">
                {sessionTitle || 'New session'}
              </span>
            </>
          )}
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1 sm:gap-1.5">
        {showContextMeter && usageSummary && (usageSummary.contextTokens > 0 || isStreaming) && (
          <button
            type="button"
            onClick={() => openSettings('usage')}
            title={`Active chat context: ${usageSummary.contextTokens.toLocaleString()} / ${usageSummary.contextWindow.toLocaleString()} tokens (${ctxPct.toFixed(1)}%)`}
            className="inline-flex h-8 items-center gap-1 border border-line bg-raised px-1.5 font-mono text-caption text-muted transition-colors hover:border-ink hover:text-ink sm:gap-1.5 sm:px-2"
          >
            <Gauge className="size-3 text-note" />
            <span className="hidden sm:inline">
              CTX {usageSummary.hasEstimated ? '~' : ''}
              {formatTokens(usageSummary.contextTokens)} / {formatTokens(usageSummary.contextWindow)}
            </span>
            <span className="text-note sm:hidden">{ctxPct.toFixed(0)}%</span>
            <span className="hidden text-note sm:inline">{ctxPct.toFixed(1)}%</span>
          </button>
        )}

        <ModelSelector />

        {/* Temporary chat is an account feature; guests always get a normal session. */}
        {authenticated && (
          <button
            type="button"
            aria-pressed={isTemporaryChat}
            onClick={() => {
              const next = !isTemporaryChat;
              setIsTemporaryChat(next);
              if (sessionId) navigate('/');
            }}
            title={
              isTemporaryChat
                ? 'Temporary Chat is active: conversation and memories are NOT persisted'
                : 'Toggle Temporary / Incognito Chat (No history or memory stored)'
            }
            className={cn(
              'inline-flex h-8 items-center gap-1.5 border px-2 text-caption font-medium transition-colors',
              isTemporaryChat
                ? 'border-warning/50 bg-warning/10 text-warning'
                : 'border-transparent text-muted hover:border-line hover:bg-hover hover:text-ink'
            )}
          >
            <Ghost className="size-3.5" />
            <span className="hidden xl:inline">{isTemporaryChat ? 'Incognito' : 'Temporary'}</span>
          </button>
        )}

        <span className="hidden h-4 w-px bg-line lg:block" />

        <button
          type="button"
          onClick={() => toggleInspector()}
          aria-pressed={Boolean(inspectorTab)}
          title="Toggle Inspector (⌘J)"
          className={cn(
            'inline-flex h-8 items-center gap-1.5 border px-2.5 transition-colors',
            inspectorTab
              ? 'border-inverse bg-inverse text-inverse-ink'
              : 'border-transparent text-muted hover:border-line hover:bg-hover hover:text-ink'
          )}
        >
          <PanelRight className="size-3.5" />
          <span className="hidden text-caption font-medium sm:inline">Inspector</span>
          {currentTools.length > 0 && (
            <span
              className={cn(
                'size-1.5 rounded-full',
                inspectorTab ? 'bg-inverse-ink animate-pulse' : 'bg-success animate-pulse'
              )}
            />
          )}
        </button>

        {!sidebarOpen && (
          <>
            <span className="hidden h-4 w-px bg-line sm:block" />
            <button
              type="button"
              onClick={() => setThemeMode(resolvedTheme === 'dark' ? 'light' : 'dark')}
              className="flex size-8 shrink-0 items-center justify-center text-muted hover:bg-hover hover:text-ink"
              aria-label={`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} theme`}
              title={`Switch to ${resolvedTheme === 'dark' ? 'light' : 'dark'} theme`}
            >
              {resolvedTheme === 'dark' ? (
                <Sun className="size-4" />
              ) : (
                <Moon className="size-4" />
              )}
            </button>
          </>
        )}
      </div>
    </header>
  );
};
