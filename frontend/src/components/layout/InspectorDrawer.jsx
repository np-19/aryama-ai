import { useCallback, useEffect, useRef } from 'react';
import { Activity, BookOpen, ListTree, X } from 'lucide-react';
import { useLocation } from 'react-router';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { useInspectorTimeline } from '../../hooks/useInspectorTimeline';
import { useIsMobile } from '../../hooks/useIsMobile';
import { INSPECTOR_OVERLAY_QUERY } from '../../lib/constants';
import { ActivityPanel } from '../inspector/ActivityPanel';
import { SourcesPanel } from '../inspector/SourcesPanel';
import { IconButton } from '../ui/IconButton';
import { DockedPanel } from '../ui/DockedPanel';
import { Modal } from '../ui/Modal';
import { Tabs } from '../ui/Tabs';

const TABS = [
  { id: 'activity', label: 'Activity', icon: Activity },
  { id: 'sources', label: 'Sources', icon: BookOpen }
];

export const InspectorDrawer = ({ sessionQuery }) => {
  const tab = useUIStore((state) => state.inspectorTab);
  const setInspectorTab = useUIStore((state) => state.setInspectorTab);
  const closeInspector = useUIStore((state) => state.closeInspector);
  const clearActiveTool = useUIStore((state) => state.clearActiveTool);
  const clearActiveSource = useUIStore((state) => state.clearActiveSource);
  const { pathname } = useLocation();
  const isOverlay = useIsMobile(INSPECTOR_OVERLAY_QUERY);
  const prevPathRef = useRef(pathname);
  const activeTool = useUIStore((state) => state.activeTool);
  const activeSource = useUIStore((state) => state.activeSource);
  const isStreaming = useChatStore((state) => state.isStreaming);
  const activePrompt = useChatStore((state) => state.activePrompt);
  const currentTools = useChatStore((state) => state.currentTools);
  const currentImages = useChatStore((state) => state.currentImages);
  const currentMemoriesUsed = useChatStore((state) => state.currentMemoriesUsed);
  const activeAttachments = useChatStore((state) => state.activeAttachments);
  const attachments = useChatStore((state) => state.attachments);

  const { activityCount, sourcesCount, turns, sourceTurns } = useInspectorTimeline({
    messages: sessionQuery.data?.messages,
    isStreaming,
    activePrompt,
    currentTools,
    currentImages,
    currentMemoriesUsed,
    activeAttachments,
    attachments
  });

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

  const counts = {
    activity: activityCount || Number(Boolean(activeTool)),
    sources: sourcesCount || Number(Boolean(activeSource))
  };
  const sessionTitle = sessionQuery.data?.session?.title;

  const content = tab && (
    <div id="chat-inspector" className="workspace-inspector-content">
      <header className="workspace-inspector-header">
        <span className="workspace-inspector-glyph" aria-hidden="true"><ListTree /></span>
        <div className="min-w-0 flex-1">
          <h2 className="text-title font-semibold">Inspector</h2>
          {sessionTitle && <p className="truncate text-small text-muted" title={sessionTitle}>{sessionTitle}</p>}
        </div>
        {isStreaming && <span className="workspace-inspector-status"><span className="workspace-inspector-live-dot" /> Live</span>}
        <IconButton label="Close inspector" size="lg" onClick={closeInspector}><X /></IconButton>
      </header>
      <Tabs
        items={TABS.map((item) => ({ ...item, count: counts[item.id] }))}
        value={tab}
        onChange={setInspectorTab}
        idPrefix="inspector-tab"
        panelId="inspector-panel"
        ariaLabel="Inspector sections"
        className="inspector-tabs"
      />

      <div
        id="inspector-panel"
        role="tabpanel"
        aria-labelledby={`inspector-tab-${tab}`}
        tabIndex={0}
        key={tab}
        className="motion-content min-h-0 flex-1 overflow-y-auto"
      >
        {sessionQuery.isLoading && counts[tab] === 0 ? (
          <p role="status" className="px-4 py-5 text-small text-muted">Loading chat history…</p>
        ) : tab === 'activity' ? (
          <ActivityPanel turns={turns} />
        ) : (
          <SourcesPanel sourceTurns={sourceTurns} />
        )}
      </div>
    </div>
  );

  return isOverlay ? (
    <Modal
      open={Boolean(tab)}
      onClose={closeInspector}
      onEscape={handleEscape}
      align="right"
      ariaLabel="Inspector"
      className="workspace-inspector-drawer"
    >
      {content}
    </Modal>
  ) : (
    <DockedPanel open={Boolean(tab)} label="Inspector" className="workspace-inspector-dock">
      {content}
    </DockedPanel>
  );
};
