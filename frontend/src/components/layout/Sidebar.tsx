import { Link, useLocation, useNavigate } from 'react-router';
import { BookOpen, FolderOpen, House, LogIn, MessageCircle, Search, Settings } from 'lucide-react';
import { useUIStore } from '../../store/useUIStore';
import { useIsMobile } from '../../hooks/useIsMobile';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { shortcut } from '../../lib/keys';
import type { WorkspaceRouteResult } from '../../hooks/useWorkspaceRoute';
import { Brand } from '../ui/Brand';
import { IconButton } from '../ui/IconButton';
import { Modal } from '../ui/Modal';
import { PlainButton } from '../ui/ListRow';

export type WorkspaceRoute = WorkspaceRouteResult;

export const Sidebar = ({ route }: { route: WorkspaceRoute }) => {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { sessionId, authenticated, kind, spaceId } = route;
  const isMobile = useIsMobile();
  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const sidebarCollapsed = useUIStore((state) => state.sidebarCollapsed);
  const setSidebarOpen = useUIStore((state) => state.setSidebarOpen);
  const toggleSidebarCollapsed = useUIStore((state) => state.toggleSidebarCollapsed);
  const openSettings = useUIStore((state) => state.openSettings);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const closeSidebar = () => setSidebarOpen(false);
  const inSpaces = kind === 'spaces' || kind === 'space';
  const inQuickChat = kind === 'quick-history' || (kind === 'saved-chat' && !spaceId);

  const signIn = () => {
    if (sessionId) {
      try {
        sessionStorage.setItem('bench.claimSessionId', sessionId);
      } catch {
        // Route state also carries the claim ID.
      }
    }
    closeSidebar();
    navigate('/login', {
      state: {
        from: inSpaces ? pathname + search : sessionId ? `/c/${sessionId}` : '/',
        forSpaces: inSpaces,
        claimSessionId: sessionId || null
      }
    });
  };

  const links = [
    ...(authenticated ? [{ path: '/', label: 'Overview', icon: House, active: kind === 'dashboard' }] : []),
    { path: '/spaces', label: 'Spaces', icon: BookOpen, active: inSpaces || Boolean(spaceId) },
    { path: QUICK_CHAT_PATH, label: 'Quick Chats', icon: MessageCircle, active: inQuickChat },
    ...(authenticated ? [{ path: '/files', label: 'Files', icon: FolderOpen, active: kind === 'files' }] : [])
  ];

  const content = (
    <div className="workspace-sidebar" id="workspace-navigation">
      <header className="workspace-sidebar-brand">
        <Brand onClick={() => { closeSidebar(); navigate('/'); }} />
        <div className="workspace-sidebar-brand-actions">
          <IconButton
            size="sm"
            label="Search"
            title={`Search (${shortcut('mod', 'K')})`}
            className="workspace-sidebar-toggle"
            onClick={() => { closeSidebar(); setCommandOpen(true); }}
          >
            <Search aria-hidden="true" />
          </IconButton>
          <IconButton
            id={isMobile ? 'close-workspace-sidebar' : 'collapse-workspace-sidebar'}
            size="sm"
            label="Hide sidebar"
            title="Hide sidebar"
            className="workspace-sidebar-toggle"
            aria-expanded="true"
            aria-controls="workspace-navigation"
            onClick={isMobile ? closeSidebar : toggleSidebarCollapsed}
          >
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="3" />
              <line x1="9" y1="4" x2="9" y2="20" />
              <path d="M5.5 8h1.5v8H5.5z" fill="currentColor" stroke="none" opacity="0.35" />
            </svg>
          </IconButton>
        </div>
      </header>

      <nav className="spine-nav" aria-label="Primary navigation">
        {links.map(({ path, label, icon: Icon, active }) => (
          <Link key={path} to={path} className="spine-link" aria-current={active ? 'page' : undefined} onClick={closeSidebar}>
            <Icon aria-hidden="true" /> {label}
          </Link>
        ))}
      </nav>

      <footer className="workspace-sidebar-tools">
        {authenticated ? (
          <PlainButton className="spine-link" onClick={() => { closeSidebar(); openSettings('general'); }}>
            <Settings aria-hidden="true" /> Settings
          </PlainButton>
        ) : (
          <PlainButton className="spine-link" onClick={signIn}>
            <LogIn aria-hidden="true" /> Sign in
          </PlainButton>
        )}
      </footer>
    </div>
  );

  return isMobile ? (
    <Modal open={sidebarOpen} onClose={closeSidebar} align="left" ariaLabel="Workspace navigation" className="sidebar-drawer">
      {content}
    </Modal>
  ) : sidebarCollapsed ? null : (
    <aside className="workspace-sidebar-desktop" aria-label="Workspace navigation">{content}</aside>
  );
};
