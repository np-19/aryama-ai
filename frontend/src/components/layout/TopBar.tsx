import { ArrowLeft, ChevronRight, ListTree, PanelLeft, Search } from 'lucide-react';
import { Link } from 'react-router';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { shortcut } from '../../lib/keys';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import type { WorkspaceRoute } from './Sidebar';

export const TopBar = ({ route }: { route: WorkspaceRoute }) => {
  const { kind, sessionQuery, spaceId, spaceName } = route;
  const inChat = kind === 'saved-chat';
  const titles: Record<string, string> = {
    dashboard: 'Overview',
    spaces: 'Spaces',
    files: 'Files',
    'quick-history': 'Quick Chat',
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
            label="Open navigation"
            title={`Open navigation (${shortcut('mod', 'B')})`}
            size="lg"
            className="workspace-topbar-icon md:hidden"
            aria-expanded={sidebarOpen}
            aria-controls={sidebarOpen ? 'workspace-navigation' : undefined}
            onClick={toggleSidebar}
          >
            <PanelLeft aria-hidden="true" />
          </IconButton>
          <IconButton
            id="toggle-workspace-sidebar"
            label={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
            title={sidebarCollapsed ? 'Show sidebar' : 'Hide sidebar'}
            size="md"
            className="workspace-topbar-icon hidden md:inline-flex"
            aria-expanded={!sidebarCollapsed}
            aria-controls={!sidebarCollapsed ? 'workspace-navigation' : undefined}
            onClick={toggleSidebarCollapsed}
          >
            <PanelLeft aria-hidden="true" />
          </IconButton>
          {inChat ? (
            <nav aria-label="Conversation breadcrumb" className="workspace-breadcrumb chat-breadcrumb">
              <Link
                className="chat-breadcrumb-parent"
                to={spaceId ? `/s/${spaceId}?tab=chats` : QUICK_CHAT_PATH}
                aria-label={spaceId ? `Back to ${spaceName || 'Space'} chats` : 'Back to Quick Chat'}
              >
                <ArrowLeft aria-hidden="true" />
                <span>{spaceId ? spaceName || 'Space' : 'Quick Chat'}</span>
              </Link>
              <ChevronRight className="chat-breadcrumb-divider" aria-hidden="true" />
              <span className="workspace-topbar-title" aria-current="page" title={title}>{title}</span>
            </nav>
          ) : kind === 'space' ? (
            <nav aria-label="Space breadcrumb" className="workspace-breadcrumb">
              <Link className="workspace-breadcrumb-root" to="/spaces">Spaces</Link>
              <span className="workspace-breadcrumb-divider" aria-hidden="true">/</span>
              <span className="workspace-topbar-title" aria-current="page">{spaceName || 'Space'}</span>
            </nav>
          ) : title ? (
            <h1 className="workspace-topbar-display">{title}</h1>
          ) : null}
        </div>

        <div className="workspace-topbar-actions">
          <Button
            variant="ghost"
            className="workspace-global-action workspace-search-action"
            aria-label="Search"
            title={`Search (${shortcut('mod', 'K')})`}
            onClick={() => setCommandOpen(true)}
          >
            <Search aria-hidden="true" /><span>Search</span>
            <kbd className="sidebar-shortcut" aria-hidden="true">{shortcut('mod', 'K')}</kbd>
          </Button>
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
      </div>
    </header>
  );
};
