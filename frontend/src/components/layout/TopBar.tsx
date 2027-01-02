import { useCallback, useId, useRef, useState } from 'react';
import { ChevronDown, ListTree, Search } from 'lucide-react';
import { Link } from 'react-router';
import { SpaceIcon } from '../spaces/SpaceIcon';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { ListRow } from '../ui/ListRow';
import { MenuPopover } from '../ui/Menu';
import { useFloatingDismiss } from '../../hooks/useFloating';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { shortcut } from '../../lib/keys';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import type { WorkspaceRoute } from './Sidebar';

const SidebarExpandIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <line x1="9" y1="4" x2="9" y2="20" />
  </svg>
);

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
        <span className="workspace-topbar-label">{title}</span>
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
    dashboard: 'Overview',
    spaces: 'Spaces',
    files: 'Files',
    'quick-history': 'Quick Chat',
    space: spaceName || 'Space',
    'saved-chat': sessionQuery.data?.session?.title ||
      (sessionQuery.isLoading ? 'Loading chat…' : 'Untitled chat')
  };
  const title = titles[kind];
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const sidebarCollapsed = useUIStore((state) => state.sidebarCollapsed);
  const toggleSidebarCollapsed = useUIStore((state) => state.toggleSidebarCollapsed);
  const inspectorTab = useUIStore((state) => state.inspectorTab);
  const toggleInspector = useUIStore((state) => state.toggleInspector);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const isStreaming = useChatStore((state) => state.isStreaming);

  return (
    <header className={`workspace-topbar workspace-topbar-route${inChat ? ' workspace-topbar--conversation' : ''}`}>
      <div className="workspace-topbar-inner">
        <div className="workspace-topbar-context">
          <IconButton
            id="open-workspace-sidebar"
            label="Show sidebar"
            title={`Show sidebar (${shortcut('mod', 'B')})`}
            size="md"
            className="workspace-sidebar-expand md:hidden"
            aria-expanded={sidebarOpen}
            aria-controls={sidebarOpen ? 'workspace-navigation' : undefined}
            onClick={toggleSidebar}
          >
            <SidebarExpandIcon />
          </IconButton>
          {sidebarCollapsed && (
            <IconButton
              id="toggle-workspace-sidebar"
              label="Show sidebar"
              title="Show sidebar"
              size="md"
              className="workspace-sidebar-expand hidden md:inline-flex"
              aria-expanded="false"
              onClick={toggleSidebarCollapsed}
            >
              <SidebarExpandIcon />
            </IconButton>
          )}
          {inChat ? (
            <ChatTitleMenu
              key={sessionId}
              title={title}
              spaceId={spaceId}
              spaceName={spaceName}
              spaceIcon={spaceIcon}
              loading={!spaceId && Boolean(sessionQuery.isLoading)}
            />
          ) : title ? (
            <span className="workspace-topbar-label" aria-current="page" title={title}>{title}</span>
          ) : null}
        </div>

        <div className="workspace-topbar-actions">
          {sidebarCollapsed && (
            <IconButton
              size="md"
              label="Search"
              title={`Search (${shortcut('mod', 'K')})`}
              className="workspace-sidebar-expand hidden md:inline-flex"
              onClick={() => setCommandOpen(true)}
            >
              <Search aria-hidden="true" />
            </IconButton>
          )}
          {(inChat || inspectorTab) && (
            <IconButton
              label="Inspector"
              size="md"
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
      </div>
    </header>
  );
};
