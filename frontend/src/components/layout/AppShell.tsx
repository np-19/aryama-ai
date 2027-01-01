import { OPEN_MODEL_SELECTOR_EVENT } from '../../lib/keys';
import { Suspense, useEffect } from 'react';
import { Outlet, useLocation } from 'react-router';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import { InspectorDrawer } from './InspectorDrawer';
import { ArtifactDrawer } from '../genui/ArtifactDrawer';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { LoadingState } from '../ui/LoadingState';
import { useUIStore } from '../../store/useUIStore';
import { useChatStore } from '../../store/useChatStore';
import { useWorkspaceRoute } from '../../hooks/useWorkspaceRoute';
import { useModels } from '../../hooks/useModels';
import { useStartQuickChat } from '../../hooks/useStartQuickChat';
import { MOBILE_QUERY } from '../../lib/constants';

const isMobileViewport = (): boolean =>
  typeof window !== 'undefined' && window.matchMedia(MOBILE_QUERY).matches;

const isTypingTarget = (target: EventTarget | null): target is HTMLElement => {
  if (!(target instanceof HTMLElement)) return false;
  return Boolean(target.closest('input, textarea, select, [contenteditable="true"]'));
};

export const AppShell = () => {
  const location = useLocation();
  const route = useWorkspaceRoute();
  const { data: models } = useModels();
  const { authenticated } = route;
  const startQuickChat = useStartQuickChat();

  const sidebarOpen = useUIStore((state) => state.sidebarOpen);
  const setSidebarOpen = useUIStore((state) => state.setSidebarOpen);
  const toggleSidebar = useUIStore((state) => state.toggleSidebar);
  const inspectorTab = useUIStore((state) => state.inspectorTab);
  const closeInspector = useUIStore((state) => state.closeInspector);
  const activeArtifact = useUIStore((state) => state.activeArtifact);
  const closeArtifact = useUIStore((state) => state.closeArtifact);
  const toggleInspector = useUIStore((state) => state.toggleInspector);
  const toggleCommand = useUIStore((state) => state.toggleCommand);
  const toggleShortcuts = useUIStore((state) => state.toggleShortcuts);
  const openSettings = useUIStore((state) => state.openSettings);

  useEffect(() => {
    if (!isMobileViewport()) return;
    setSidebarOpen(false);
  }, [location.pathname, setSidebarOpen]);

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      const modifier = event.metaKey || event.ctrlKey;
      const key = event.key.toLowerCase();

      if (modifier && !event.altKey) {
        if (key === 'k') {
          event.preventDefault();
          toggleCommand();
          return;
        }
        if (key === 'b' && isMobileViewport()) {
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
        if (key === 'm' && event.shiftKey) {
          event.preventDefault();
          window.dispatchEvent(new Event(OPEN_MODEL_SELECTOR_EVENT));
          return;
        }
        if (key === 'o' && event.shiftKey) {
          event.preventDefault();
          startQuickChat();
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
        if (activeArtifact) {
          closeArtifact();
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
    authenticated,
    openSettings,
    startQuickChat,
    toggleCommand,
    toggleShortcuts,
    toggleSidebar,
    toggleInspector,
    inspectorTab,
    closeInspector,
    activeArtifact,
    closeArtifact,
    sidebarOpen,
    setSidebarOpen
  ]);

  return (
    <div className="flex h-[100dvh] w-full overflow-hidden bg-canvas text-ink">
      <Sidebar route={route} />
      <div className="flex min-w-0 flex-1 flex-col">
        <TopBar route={route} />
        <div className="flex min-h-0 flex-1">
          <main className="workspace-main flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Workspace">
            <ErrorBoundary compact>
              <Suspense
                fallback={
                  <div className="flex flex-1 items-center justify-center p-8">
                    <LoadingState>Loading page…</LoadingState>
                  </div>
                }
              >
                <Outlet context={route} />
              </Suspense>
            </ErrorBoundary>
          </main>
          <InspectorDrawer
            sessionQuery={route.sessionQuery}
            spaceId={route.authenticated && route.kind === 'saved-chat' ? route.spaceId : null}
            models={models}
          />
          <ArtifactDrawer sessionQuery={route.sessionQuery as unknown as Parameters<typeof ArtifactDrawer>[0]['sessionQuery']} />
        </div>
      </div>
    </div>
  );
};
