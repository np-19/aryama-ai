import { ArrowLeft, ListTree, Search } from 'lucide-react';

const SidebarExpandIcon = () => (
  <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="3" y="4" width="18" height="16" rx="3" />
    <line x1="9" y1="4" x2="9" y2="20" />
  </svg>
);
import { Link } from 'react-router';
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
            <nav aria-label="Conversation navigation" className="workspace-breadcrumb chat-breadcrumb">
              <span className="workspace-topbar-title" aria-current="page" title={title}>{title}</span>
              <Link
                className="chat-breadcrumb-parent"
                to={spaceId ? `/s/${spaceId}?tab=chats` : QUICK_CHAT_PATH}
                aria-label={spaceId ? `Back to ${spaceName || 'Space'} chats` : 'Back to Quick Chat'}
                title={spaceId ? `Back to ${spaceName || 'Space'}` : 'Back to Quick Chat'}
              >
                <ArrowLeft aria-hidden="true" />
                <span>{spaceId ? spaceName || 'Space' : 'Quick Chat'}</span>
              </Link>
            </nav>
          ) : kind === 'space' ? (
            <h1 className="workspace-topbar-display">{spaceName || 'Space'}</h1>
          ) : title ? (
            <h1 className="workspace-topbar-display">{title}</h1>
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
