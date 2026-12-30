import { lazy, Suspense, useCallback, useRef, useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { Cog, Grid2X2, LogIn, MessageCircle, PanelLeft, Search } from 'lucide-react';
import { useAuthStore } from '../../store/useAuthStore';
import { useUIStore } from '../../store/useUIStore';
import { useDeleteSession } from '../../hooks/useSessions';
import { deleteWithUndo, usePendingDeletes } from '../../lib/deleteWithUndo';
import { EditChatTitleDialog } from '../chat/EditChatTitleDialog';
import { useIsMobile } from '../../hooks/useIsMobile';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { initialsFor } from '../../lib/format';
import { shortcut } from '../../lib/keys';
import type { WorkspaceRouteResult } from '../../hooks/useWorkspaceRoute';
import type { ChatSession, Space, User } from '../../types/api';
import { Brand } from '../ui/Brand';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { DockedPanel } from '../ui/DockedPanel';
import { Modal } from '../ui/Modal';
import { PlainButton } from '../ui/ListRow';
import { type ExpansionState, SidebarWorkspace } from './SidebarWorkspace';

export type WorkspaceRoute = WorkspaceRouteResult;

interface SpaceActionState {
  space: Space;
  mode: 'edit' | 'delete';
  accountId?: string;
}

interface ChatEditorState {
  chat: ChatSession;
  open: boolean;
  accountId?: string;
}

interface ScrollSnapshot {
  accountId?: string;
  top: number;
}

const SpaceManagementDialogs = lazy(() =>
  import('../spaces/SpaceManagementDialogs').then((module) => ({ default: module.SpaceManagementDialogs }))
);

export const Sidebar = ({ route }: { route: WorkspaceRoute }) => {
  const navigate = useNavigate();
  const { pathname, search } = useLocation();
  const { sessionId, authenticated, kind } = route;
  const isMobile = useIsMobile();
  const inSpaces = kind === 'spaces' || kind === 'space';

  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const setSidebarOpen = useUIStore((state) => state.setSidebarOpen);
  const closeSidebar = useCallback(() => setSidebarOpen(false), [setSidebarOpen]);
  const setCommandOpen = useUIStore((state) => state.setCommandOpen);
  const openSettings = useUIStore((state) => state.openSettings);
  const user = useAuthStore((state) => state.user) as User | null;
  const accountId = user?.id || user?.email;
  const [expansion, setExpansion] = useState<ExpansionState | null>(null);
  const [spaceAction, setSpaceAction] = useState<SpaceActionState | null>(null);
  const [chatEditor, setChatEditor] = useState<ChatEditorState | null>(null);
  const removeChat = useDeleteSession();
  const scrollPosition = useRef<ScrollSnapshot | null>(null);
  const restoreScroll = useCallback((node: HTMLDivElement | null) => {
    if (!node) return undefined;
    const savedPosition = scrollPosition.current;
    if (savedPosition && savedPosition.accountId === accountId) {
      node.scrollTop = savedPosition.top;
    }
    return () => {
      scrollPosition.current = { accountId, top: node.scrollTop };
    };
  }, [accountId]);

  const closeOnMobile = () => {
    if (isMobile) closeSidebar();
  };

  const openSpaceAction = (space: Space, mode: 'edit' | 'delete') => {
    closeOnMobile();
    setSpaceAction({ space, mode, accountId });
  };

  const openChatEditor = (chat: ChatSession) => {
    closeOnMobile();
    setChatEditor({ chat, open: true, accountId });
  };

  const deleteChat = (chat: ChatSession, chatSpaceId?: string | null) => {
    if ((usePendingDeletes.getState().ids as Set<string>).has(chat.id)) return;
    closeOnMobile();
    const wasViewing = window.location.pathname === `/c/${chat.id}`;
    if (wasViewing) {
      navigate(chatSpaceId ? `/s/${chatSpaceId}?tab=chats` : QUICK_CHAT_PATH, { replace: true });
    }
    deleteWithUndo({
      id: chat.id,
      message: 'Chat deleted.',
      commit: () => removeChat.mutateAsync(chat.id),
      onUndo: () => {
        if (wasViewing) navigate(`/c/${chat.id}`, { replace: true });
      },
      errorMessage: 'Could not delete the chat.'
    });
  };

  const openHome = () => {
    closeOnMobile();
    navigate('/');
  };

  const openSpaces = () => {
    closeOnMobile();
    navigate('/spaces');
  };

  const signIn = () => {
    if (sessionId) {
      try {
        sessionStorage.setItem('bench.claimSessionId', sessionId);
      } catch {
        /* The route state also carries the claim ID. */
      }
    }
    closeOnMobile();
    navigate('/login', {
      state: {
        from: inSpaces ? pathname + search : sessionId ? `/c/${sessionId}` : '/',
        forSpaces: inSpaces,
        claimSessionId: sessionId || null
      }
    });
  };

  const panel = (
    <div className={authenticated ? 'sidebar-panel sidebar-panel-workspace' : 'sidebar-panel'} id="workspace-sidebar">
      <header className="sidebar-header">
        <Brand onClick={openHome} />
        <IconButton id="close-workspace-sidebar" size="lg" label="Close sidebar" title={`Close sidebar (${shortcut('mod', 'B')})`} onClick={() => {
          closeSidebar();
          if (!isMobile) requestAnimationFrame(() => document.getElementById('open-workspace-sidebar')?.focus({ preventScroll: true }));
        }} className="sidebar-panel-toggle" aria-controls="workspace-sidebar" aria-expanded={true}>
          <PanelLeft aria-hidden="true" />
        </IconButton>
      </header>

      <div className="sidebar-primary">
        <nav aria-label="Workspace">
          <PlainButton className="ui-row sidebar-link sidebar-search-link" onClick={() => {
            closeOnMobile();
            setCommandOpen(true);
          }}>
            <Search aria-hidden="true" />
            <span className="ui-control-label flex-1 text-left">Search</span>
            <kbd className="sidebar-shortcut" aria-hidden="true">{shortcut('mod', 'K')}</kbd>
          </PlainButton>
          {!authenticated && (
            <>
              <PlainButton className="ui-row sidebar-link" aria-current={inSpaces ? 'page' : undefined} onClick={openSpaces}>
                <Grid2X2 aria-hidden="true" />
                <span className="ui-control-label">Spaces</span>
              </PlainButton>
              <Link
                to={QUICK_CHAT_PATH}
                className="ui-row sidebar-link"
                aria-current={kind === 'quick-history' || (kind as string) === 'quick-chat' ? 'page' : undefined}
                onClick={closeOnMobile}
              >
                <MessageCircle aria-hidden="true" />
                <span className="ui-control-label">Quick Chat</span>
              </Link>
            </>
          )}
        </nav>
      </div>

      <div className="sidebar-scroll" ref={restoreScroll}>
        {authenticated ? (
          <SidebarWorkspace
            key={accountId}
            accountId={accountId}
            route={route}
            expansion={expansion}
            setExpansion={setExpansion}
            onNavigate={closeOnMobile}
            onSpaceAction={openSpaceAction}
            onEditChat={openChatEditor}
            onDeleteChat={deleteChat}
          />
        ) : !inSpaces && (
          <p className="px-2 py-2 text-small leading-5 text-muted">Sign in to access your Spaces and save your chats.</p>
        )}
      </div>

      <footer className="sidebar-footer">
        {authenticated ? (
          <PlainButton className="ui-row sidebar-profile" onClick={() => {
            closeOnMobile();
            openSettings('general');
          }} aria-label={`Settings for ${user?.name?.trim() || user?.email || 'your account'}`}>
            <span className="sidebar-avatar" aria-hidden="true">{initialsFor(user?.name, user?.email)}</span>
            <span className="min-w-0 flex-1">
              <span className="block truncate font-medium" title={user?.name?.trim() || user?.email}>
                {user?.name?.trim() || user?.email || 'Signed in'}
              </span>
              <span className="block text-caption text-muted">Settings</span>
            </span>
            <Cog aria-hidden="true" className="size-4 shrink-0 text-muted" />
          </PlainButton>
        ) : (
          <Button variant="outline" className="w-full" onClick={signIn}><LogIn /> Sign in</Button>
        )}
      </footer>
    </div>
  );

  return (
    <>
      {isMobile ? (
        <Modal open={sidebarOpen} onClose={closeSidebar} align="left" ariaLabel="Workspace navigation" className="sidebar-drawer">
          {panel}
        </Modal>
      ) : (
        <DockedPanel
          open={sidebarOpen}
          label="Workspace navigation"
          className={authenticated ? 'sidebar-desktop sidebar-desktop-workspace' : 'sidebar-desktop'}
        >
          {panel}
        </DockedPanel>
      )}
      {authenticated && spaceAction && spaceAction.accountId === accountId && (
        <Suspense fallback={null}>
          <SpaceManagementDialogs
            space={spaceAction.space}
            mode={spaceAction.mode}
            activeSpaceId={route.spaceId ?? undefined}
            onModeChange={(mode) =>
              setSpaceAction((current) =>
                current && (mode === 'edit' || mode === 'delete') ? { ...current, mode } : null
              )
            }
          />
        </Suspense>
      )}
      {authenticated && chatEditor && chatEditor.accountId === accountId && (
        <EditChatTitleDialog
          key={chatEditor.chat.id}
          chat={chatEditor.chat}
          open={chatEditor.open}
          onClose={() => setChatEditor((current) => current && { ...current, open: false })}
        />
      )}
    </>
  );
};
