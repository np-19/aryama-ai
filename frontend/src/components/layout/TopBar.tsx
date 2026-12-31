import { useCallback, useId, useRef, useState } from 'react';
import { ChevronDown, ListTree, PanelLeft, Search } from 'lucide-react';
import { Link } from 'react-router';
import { SpaceIcon } from '../spaces/SpaceIcon';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { ListRow } from '../ui/ListRow';
import { MenuPopover } from '../ui/Menu';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { useIsMobile } from '../../hooks/useIsMobile';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { shortcut } from '../../lib/keys';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import type { WorkspaceRoute } from './Sidebar';

interface ChatTitleMenuProps {
  title: string;
  spaceId?: string | null;
  spaceName?: string | null;
  spaceIcon?: string | null;
  loading: boolean;
}

function ChatTitleMenu({ title, spaceId, spaceName, spaceIcon, loading }: ChatTitleMenuProps) {
  const [open, setOpen] = useState(false);
  const wrapper = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const panelId = useId();

  const close = useCallback(() => {
    setOpen(false);
    if (wrapper.current?.contains(document.activeElement)) trigger.current?.focus();
  }, []);
  useFloatingDismiss([wrapper], open, close);

  return (
    <div
      ref={wrapper}
      className="workspace-topbar-chat"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <Button
        ref={trigger}
        variant="ghost"
        className="workspace-topbar-chat-trigger"
        title={title}
        disabled={loading}
        aria-expanded={open}
        aria-controls={open ? panelId : undefined}
        onClick={() => setOpen((value) => !value)}
      >
        <span className="workspace-topbar-title">{title}</span>
        <ChevronDown aria-hidden="true" />
      </Button>
      <MenuPopover open={open} placement="start" id={panelId} className="w-56">
        <ListRow
          as={Link}
          to={spaceId ? `/s/${spaceId}?tab=chats` : QUICK_CHAT_PATH}
          onClick={close}
          className="min-h-11"
        >
          {spaceId && <SpaceIcon name={spaceIcon} className="workspace-topbar-space-icon" />}
          <span className="min-w-0">
            <span className="block text-small font-medium text-ink">
              {spaceId ? 'Back to Space chats' : 'Back to Quick Chat'}
            </span>
            {spaceId && <span className="block truncate text-small text-muted">{spaceName || 'Space'}</span>}
          </span>
        </ListRow>
      </MenuPopover>
    </div>
  );
}

export const TopBar = ({ route }: { route: WorkspaceRoute }) => {
  const { kind, sessionId, sessionQuery, spaceId, spaceName, spaceIcon } = route;
  const inChat = kind === 'saved-chat';
  const titles: Record<string, string> = {
    spaces: 'Spaces',
    files: 'Files',
    'quick-history': 'Quick Chat',
    'saved-chat': sessionQuery.data?.session?.title ||
      (sessionQuery.isLoading ? 'Loading chat…' : 'Untitled chat')
  };
  const title = titles[kind];
  const isMobile = useIsMobile();
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const inspectorTab = useUIStore((state) => state.inspectorTab);
  const toggleInspector = useUIStore((state) => state.toggleInspector);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const isStreaming = useChatStore((state) => state.isStreaming);

  return (
    <header className="workspace-topbar workspace-topbar-route">
      <div className="workspace-topbar-context">
        <IconButton
          id="open-workspace-sidebar"
          label="Open sidebar"
          title={`Open sidebar (${shortcut('mod', 'B')})`}
          size="lg"
          className={sidebarOpen ? 'workspace-topbar-icon md:hidden' : 'workspace-topbar-icon'}
          aria-expanded={sidebarOpen}
          aria-controls={sidebarOpen ? 'workspace-sidebar' : undefined}
          onClick={() => {
            toggleSidebar();
            if (!isMobile && !sidebarOpen) {
              requestAnimationFrame(() => document.getElementById('close-workspace-sidebar')?.focus({ preventScroll: true }));
            }
          }}
        >
          <PanelLeft aria-hidden="true" />
        </IconButton>
        {inChat ? (
          <ChatTitleMenu
            key={sessionId}
            title={title}
            spaceId={spaceId}
            spaceName={spaceName}
            spaceIcon={spaceIcon}
            loading={!spaceId && Boolean(sessionQuery.isLoading)}
          />
        ) : title && (
          <span className="workspace-topbar-title" aria-current="page" title={title}>{title}</span>
        )}
      </div>

      <div className="workspace-topbar-actions">
        <IconButton
          label="Search"
          size="lg"
          className={sidebarOpen ? 'workspace-topbar-icon md:hidden' : 'workspace-topbar-icon'}
          title={`Search (${shortcut('mod', 'K')})`}
          onClick={() => setCommandOpen(true)}
        >
          <Search />
        </IconButton>
        {(inChat || inspectorTab) && (
          <IconButton
            label="Inspector"
            size="lg"
            aria-expanded={Boolean(inspectorTab)}
            aria-controls={inspectorTab ? 'chat-inspector' : undefined}
            aria-describedby={isStreaming ? 'workspace-topbar-stream-status' : undefined}
            title={`Toggle inspector (${shortcut('mod', 'J')})`}
            onClick={() => toggleInspector()}
            className="workspace-topbar-control"
          >
            <ListTree aria-hidden="true" />
            {isStreaming && <span className="workspace-topbar-live-dot" aria-hidden="true" />}
          </IconButton>
        )}
        {(inChat || inspectorTab) && isStreaming && (
          <span id="workspace-topbar-stream-status" className="sr-only">Response in progress</span>
        )}
      </div>
    </header>
  );
};
