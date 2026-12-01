import { Suspense, useEffect } from 'react';
import { Outlet, useLocation, useNavigate } from 'react-router';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { InspectorDrawer } from './InspectorDrawer';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { Skeleton } from '../ui/Skeleton';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { isTemporarySearch } from '../../lib/temporaryChat';
import { useSessionDetail } from '../../hooks/useSessions';
import { useActiveSession } from '../../hooks/useActiveSession';

const isMobileViewport = () =>
  typeof window !== 'undefined' && window.matchMedia('(max-width: 767px)').matches;

const isTypingTarget = (target) => {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
};

export const AppShell = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const { sessionId, authenticated, enabled } = useActiveSession();

  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const setSidebarOpen = useUIStore((state) => state.setSidebarOpen);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const inspectorTab = useUIStore((state) => state.inspectorTab);
  const closeInspector = useUIStore((state) => state.closeInspector);
  const toggleInspector = useUIStore((state) => state.toggleInspector);
  const toggleCommand = useUIStore((state) => state.toggleCommand);
  const toggleShortcuts = useUIStore((state) => state.toggleShortcuts);
  const openSettings = useUIStore((state) => state.openSettings);
  const requestComposerFocus = useUIStore((state) => state.requestComposerFocus);

  const sessionQuery = useSessionDetail(sessionId, { enabled });
  const sessionTitle = sessionId
    ? sessionQuery.data?.session?.title ||
      (sessionQuery.isLoading ? 'Loading chat…' : 'Untitled chat')
    : 'New chat';

  // The URL decides whether this is a temporary chat (guests never get one).
  useEffect(() => {
    useChatStore.getState().setIsTemporaryChat(authenticated && isTemporarySearch(location.search));
  }, [authenticated, location.search]);

  useEffect(() => {
    if (!isMobileViewport()) return;
    setSidebarOpen(false);
  }, [location.pathname, setSidebarOpen]);

  useEffect(() => {
    const handleKeyDown = (event) => {
      const modifier = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (modifier && !event.altKey) {
        if (key === 'k') {
          event.preventDefault();
          toggleCommand();
          return;
        }
        if (key === 'b') {
          event.preventDefault();
          toggleSidebar();
          return;
        }
        if (key === 'j') {
          event.preventDefault();
          toggleInspector();
          return;
        }
        if (key === '/') {
          event.preventDefault();
          toggleShortcuts();
          return;
        }
        // Settings are account-scoped; guests have no settings surface.
        if (key === ',' && authenticated) {
          event.preventDefault();
          openSettings('general');
          return;
        }
        if (key === 'o' && event.shiftKey) {
          event.preventDefault();
          navigate('/');
          requestComposerFocus();
          return;
        }
      }

      if (event.key === 'Escape') {
        if (document.querySelector('[data-modal-open="true"]')) return;
        // Esc stops a reply that is still generating before anything else.
        const chat = useChatStore.getState();
        if (chat.isStreaming) {
          event.preventDefault();
          chat.abortStream();
          return;
        }
        if (isTypingTarget(event.target) && document.activeElement === event.target) {
          event.target.blur();
          return;
        }
        if (inspectorTab) {
          closeInspector();
          return;
        }
        if (isMobileViewport() && sidebarOpen) {
          setSidebarOpen(false);
        }
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    navigate,
    authenticated,
    openSettings,
    requestComposerFocus,
    toggleCommand,
    toggleShortcuts,
    toggleSidebar,
    toggleInspector,
    inspectorTab,
    closeInspector,
    sidebarOpen,
    setSidebarOpen
  ]);

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-canvas text-ink">
      <Sidebar />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar sessionTitle={sessionTitle} />
        <div className="flex min-h-0 flex-1">
          <main className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Workspace">
            <ErrorBoundary compact>
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center p-8">
                    <Skeleton className="h-3 w-24" />
                  </div>
                }
              >
                <Outlet />
              </Suspense>
            </ErrorBoundary>
          </main>
          <InspectorDrawer />
        </div>
      </div>
    </div>
  );
};
