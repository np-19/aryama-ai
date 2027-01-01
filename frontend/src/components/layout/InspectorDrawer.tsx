import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ListTree, Paperclip, X } from 'lucide-react';
import { useLocation } from 'react-router';
import { useUIStore, type InspectorTab } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { useInspectorTimeline } from '../../hooks/useInspectorTimeline';
import type { TimelineMessageLike } from '../../lib/inspector';
import type { ChatMessage, ModelSpec } from '../../types/api';
import { useIsMobile } from '../../hooks/useIsMobile';
import { INSPECTOR_OVERLAY_QUERY } from '../../lib/constants';
import { ActivityPanel } from '../inspector/ActivityPanel';
import { SourcesPanel } from '../inspector/SourcesPanel';
import type { InspectorSource, InspectorTool } from '../inspector/TurnTimeline';
import { UsagePanel } from '../inspector/UsagePanel';
import { IconButton } from '../ui/IconButton';
import { DockedPanel } from '../ui/DockedPanel';
import { Modal } from '../ui/Modal';
import { Tabs } from '../ui/Tabs';
import { LoadingState } from '../ui/LoadingState';

export interface InspectorSessionQuery {
  isLoading?: boolean;
  data?: {
    session?: { title?: string | null } | null;
    messages?: TimelineMessageLike[] | ChatMessage[];
  } | null;
}

const TABS = [
  { id: 'usage', label: 'Usage' },
  { id: 'activity', label: 'Timeline' },
  { id: 'sources', label: 'Sources' }
] as const;

export const InspectorDrawer = ({ sessionQuery, spaceId, models }: { sessionQuery: InspectorSessionQuery; spaceId?: string | null; models?: ModelSpec[] }) => {
  const tab = useUIStore((state) => state.inspectorTab);
  const closeInspector = useUIStore((state) => state.closeInspector);
  const clearActiveTool = useUIStore((state) => state.clearActiveTool);
  const clearActiveSource = useUIStore((state) => state.clearActiveSource);
  const { pathname } = useLocation();
  const isOverlay = useIsMobile(INSPECTOR_OVERLAY_QUERY);
  const prevPathRef = useRef(pathname);

  // Close overlay inspector & clear active selections when navigating to a different chat.
  useEffect(() => {
    if (prevPathRef.current === pathname) return;
    prevPathRef.current = pathname;
    clearActiveTool();
    clearActiveSource();
    if (isOverlay) closeInspector();
  }, [pathname, isOverlay, closeInspector, clearActiveTool, clearActiveSource]);

  const handleEscape = useCallback(() => {
    const chat = useChatStore.getState();
    if (chat.isStreaming) chat.abortStream();
    else closeInspector();
  }, [closeInspector]);

  const body = tab ? (
    <InspectorDrawerBody tab={tab} sessionQuery={sessionQuery} pathname={pathname} spaceId={spaceId} models={models} />
  ) : null;

  return isOverlay ? (
    <Modal
      open={Boolean(tab)}
      onClose={closeInspector}
      onEscape={handleEscape}
      align="right"
      ariaLabel="Inspector"
      className="workspace-inspector-drawer"
    >
      {body}
    </Modal>
  ) : (
    <DockedPanel open={Boolean(tab)} label="Inspector" className="workspace-inspector-dock">
      {body}
    </DockedPanel>
  );
};

interface InspectorDrawerBodyProps {
  tab: InspectorTab;
  sessionQuery: InspectorSessionQuery;
  pathname: string;
  spaceId?: string | null;
  models?: ModelSpec[];
}

const InspectorDrawerBody = ({ tab, sessionQuery, pathname, spaceId, models }: InspectorDrawerBodyProps) => {
  const setInspectorTab = useUIStore((state) => state.setInspectorTab);
  const closeInspector = useUIStore((state) => state.closeInspector);
  const clearActiveTool = useUIStore((state) => state.clearActiveTool);
  const clearActiveSource = useUIStore((state) => state.clearActiveSource);
  const prevPathRef = useRef(pathname);

  const activeTool = useUIStore((state) => state.activeTool) as InspectorTool | null;
  const activeSource = useUIStore((state) => state.activeSource) as InspectorSource | null;
  const isStreaming = useChatStore((state) => state.isStreaming);
  const activePrompt = useChatStore((state) => state.activePrompt);
  const streamingContent = useChatStore((state) => state.streamingContent);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
  const currentMemoriesUsed = useChatStore((state) => state.currentMemoriesUsed);
  const currentUsage = useChatStore((state) => state.currentUsage);
  const activeAttachments = useChatStore((state) => state.activeAttachments);
  const attachments = useChatStore((state) => state.attachments);
  const selectedModel = useChatStore((state) => state.selectedModel);

  const { activityCount, sourcesCount, turns, sourceTurns, usageSummary } = useInspectorTimeline({
    messages: sessionQuery.data?.messages as TimelineMessageLike[] | undefined,
    isStreaming,
    activePrompt,
    streamingContent,
    currentTools,
    currentImages,
    currentMemoriesUsed,
    currentUsage,
    activeAttachments,
    attachments,
    selectedModel
  });

  const navTurns = useMemo(
    () => (tab === 'sources' ? sourceTurns : turns),
    [tab, sourceTurns, turns]
  );

  // Track user-picked turn ID; defaults to the latest turn automatically.
  const [selectedTurnId, setSelectedTurnId] = useState<string | null>(null);
  const prevTurnCountRef = useRef(navTurns.length);

  useEffect(() => {
    if (prevPathRef.current === pathname) return;
    prevPathRef.current = pathname;
    setSelectedTurnId(null);
  }, [pathname]);

  // Auto-follow the newest turn whenever a new turn starts.
  useEffect(() => {
    if (navTurns.length > prevTurnCountRef.current) {
      setSelectedTurnId(null);
    }
    prevTurnCountRef.current = navTurns.length;
  }, [navTurns.length]);

  // Sync scrubber when clicking a source or tool directly from chat.
  useEffect(() => {
    if (activeSource?.turnNumber) {
      const match = sourceTurns.find((t) => t.turnNumber === activeSource.turnNumber);
      if (match) setSelectedTurnId(match.id);
    }
  }, [activeSource, sourceTurns]);

  useEffect(() => {
    if (activeTool?.id) {
      const match = turns.find((t) => (t.tools || []).some((tool) => tool.id === activeTool.id));
      if (match) setSelectedTurnId(match.id);
    }
  }, [activeTool, turns]);

  const selectedTurn = useMemo(() => {
    if (navTurns.length === 0) return null;
    if (selectedTurnId) {
      const found = navTurns.find((t) => t.id === selectedTurnId);
      if (found) return found;
    }
    return navTurns[navTurns.length - 1];
  }, [navTurns, selectedTurnId]);

  const handleTurnSelect = (turnId: string) => {
    setSelectedTurnId(turnId);
    if (activeTool) clearActiveTool();
    if (activeSource) clearActiveSource();
  };

  const handleTabChange = (nextTab: InspectorTab) => {
    setInspectorTab(nextTab);
    if (nextTab !== 'activity' && activeTool) clearActiveTool();
    if (nextTab !== 'sources' && activeSource) clearActiveSource();
  };

  const reversedTurns = useMemo(() => [...navTurns].reverse(), [navTurns]);
  const hasAnyData = activityCount > 0 || sourcesCount > 0 || turns.length > 0;
  const tabs = TABS.map((item) => ({
    id: item.id,
    label: spaceId && item.id === 'sources' ? 'Turn sources' : item.label
  }));

  return (
    <div id="chat-inspector" className="workspace-inspector-sheet">
      <header className="workspace-inspector-header">
        <div className="workspace-inspector-title">
          <ListTree aria-hidden="true" className="workspace-inspector-icon" />
          <h2>Inspector</h2>
          {isStreaming && (
            <span className="workspace-inspector-live">
              <span aria-hidden="true" className="workspace-inspector-live-dot" />
              Live
            </span>
          )}
          <IconButton label="Close inspector" size="lg" onClick={closeInspector}>
            <X />
          </IconButton>
        </div>
        <Tabs
          items={tabs}
          value={tab}
          onChange={handleTabChange}
          idPrefix="inspector-tab"
          panelId="inspector-panel"
          ariaLabel="Inspector sections"
          className="inspector-modes"
        />
      </header>

      <div className="inspector-body-wrap">
        {reversedTurns.length > 0 && (
          <nav className="inspector-scrubber" aria-label="Turn scrubber">
            <span className="label inspector-scrubber-label" title="Newest turns first">Turns</span>
            <div className="inspector-turn-list">
              {reversedTurns.map((turn) => {
                const active = selectedTurn?.id === turn.id;
                return (
                  <button
                    key={turn.id}
                    type="button"
                    className="inspector-turn-pill"
                    aria-pressed={active}
                    aria-label={turn.isStaged ? 'Staged attachments' : `Turn ${turn.turnNumber}`}
                    title={turn.isStaged ? 'Staged attachments' : `Turn ${turn.turnNumber}`}
                    onClick={() => handleTurnSelect(turn.id)}
                  >
                    {turn.isStaged ? <Paperclip size={15} aria-hidden="true" /> : String(turn.turnNumber).padStart(2, '0')}
                  </button>
                );
              })}
            </div>
          </nav>
        )}

        <div
          id="inspector-panel"
          role="tabpanel"
          aria-labelledby={`inspector-tab-${tab}`}
          tabIndex={0}
          key={tab}
          className="motion-content inspector-scroll-pane"
        >
          {sessionQuery.isLoading && !hasAnyData ? (
            <LoadingState>Loading chat history…</LoadingState>
          ) : tab === 'activity' ? (
            <ActivityPanel turn={selectedTurn} />
          ) : tab === 'sources' ? (
            <SourcesPanel turn={selectedTurn} />
          ) : (
            <UsagePanel
              turn={selectedTurn}
              usageSummary={usageSummary}
              totalTurns={turns.length}
              models={models}
            />
          )}
        </div>
      </div>
    </div>
  );
};
