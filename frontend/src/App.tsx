import { useAccountPreferences } from './hooks/useAccountPreferences';
import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Toaster, toast } from 'sonner';
import { AppShell } from './components/layout/AppShell';
import { BootScreen } from './components/layout/BootScreen';
import { GuestSpaces, SpacesHome } from './components/spaces/SpacesHome';
import { UnsavedChatModal } from './components/chat/UnsavedChatModal';
import { Brand } from './components/ui/Brand';
import { Button } from './components/ui/Button';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { TooltipLayer } from './components/ui/TooltipLayer';
import { useAuthBootstrap } from './hooks/useAuth';
import { useTheme } from './hooks/useTheme';
import { usePalette } from './hooks/usePalette';
import { useUIStore, type UIState } from './store/useUIStore';
import { useAuthStore } from './store/useAuthStore';
import { QUICK_CHAT_PATH, safeReturnPath } from './lib/constants';

const Dashboard = lazy(() =>
  import('./components/dashboard/Dashboard').then((module) => ({ default: module.Dashboard }))
);
const ChatView = lazy(() =>
  import('./components/chat/ChatView').then((module) => ({ default: module.ChatView }))
);
const QuickChatHistory = lazy(() =>
  import('./components/chat/QuickChatHistory').then((module) => ({ default: module.QuickChatHistory }))
);
const SpaceView = lazy(() =>
  import('./components/spaces/SpaceView').then((module) => ({ default: module.SpaceView }))
);
const FilesPage = lazy(() =>
  import('./components/files/FilesPage').then((module) => ({ default: module.FilesPage }))
);
const SpaceRoute = () => {
  const { spaceId } = useParams();
  return <SpaceView key={spaceId} />;
};
const Login = lazy(() =>
  import('./components/auth/Login').then((module) => ({ default: module.Login }))
);
const Register = lazy(() =>
  import('./components/auth/Register').then((module) => ({ default: module.Register }))
);
const CommandPalette = lazy(() =>
  import('./components/overlays/CommandPalette').then((module) => ({
    default: module.CommandPalette
  }))
);
const SettingsModal = lazy(() =>
  import('./components/settings/SettingsModal').then((module) => ({
    default: module.SettingsModal
  }))
);
const ShortcutsOverlay = lazy(() =>
  import('./components/overlays/ShortcutsOverlay').then((module) => ({
    default: module.ShortcutsOverlay
  }))
);
const Lightbox = lazy(() =>
  import('./components/overlays/Lightbox').then((module) => ({ default: module.Lightbox }))
);

function DeferredOverlay({ selectOpen, children }: {
  selectOpen: (state: UIState) => boolean;
  children: ReactNode;
}) {
  const open = useUIStore(selectOpen);
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  return opened ? <Suspense fallback={null}>{children}</Suspense> : null;
}

const AUTH_BOOT_TIMEOUT = 8000;

const RouteFallback = () => (
  <div className="flex min-h-[30vh] flex-1 items-center justify-center p-8">
    <p className="label">Loading…</p>
  </div>
);

interface LocationState {
  claimSessionId?: string;
  from?: string;
}

const GuestOnly = ({ children }: { children: ReactNode }) => {
  const location = useLocation();
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );

  if (!authenticated) return <>{children}</>;

  const state = (location.state ?? null) as LocationState | null;
  const claimId = state?.claimSessionId;
  const from = claimId ? `/c/${claimId}` : safeReturnPath(state?.from);
  return <Navigate to={from} replace />;
};

const LegacySessionRedirect = () => {
  const { sessionId } = useParams();
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  return <Navigate to={authenticated ? `/c/${sessionId}` : `/uc/${sessionId}`} replace />;
};

const NotFound = ({ authenticated }: { authenticated: boolean }) => {
  const navigate = useNavigate();

  return (
    <div className="flex min-h-[100dvh] flex-col bg-canvas text-ink">
      <header className="workspace-topbar bg-rail px-6 py-4">
        <Brand />
      </header>
      <main className="flex flex-1 items-center justify-center px-5">
        <section className="study-notice motion-content">
          <h1 className="study-notice-title">
            Page not found
          </h1>
          <p className="mt-2 text-small leading-6 text-muted">
            Check the address or return to {authenticated ? 'your home page' : 'Quick Chat'}.
          </p>
          <Button
            variant="primary"
            className="study-action mt-5 w-full"
            onClick={() => navigate(authenticated ? '/' : QUICK_CHAT_PATH, { replace: true })}
          >
            {authenticated ? 'Back to home' : 'Back to Quick Chat'}
          </Button>
        </section>
      </main>
    </div>
  );
};

export function App() {
  useAuthBootstrap();
  useAccountPreferences();
  const resolvedTheme = useTheme();
  usePalette();

  const status = useAuthStore((state) => state.status);
  const token = useAuthStore((state) => state.token);
  const location = useLocation();
  const navigate = useNavigate();
  const queryClient = useQueryClient();

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const gh = params.get('github');
    if (!gh) return;
    const reason = params.get('reason');
    params.delete('github');
    params.delete('reason');
    const nextSearch = params.toString();
    navigate(`${location.pathname}${nextSearch ? `?${nextSearch}` : ''}`, { replace: true });
    if (gh === 'connected') {
      void queryClient.invalidateQueries({ queryKey: ['connections'] });
      void queryClient.invalidateQueries({ queryKey: ['github-repos'] });
      toast.success('GitHub connected.');
    } else if (gh === 'error') {
      toast.error(reason ? `GitHub connection failed: ${reason}` : 'GitHub connection failed.');
    }
  }, [location.pathname, location.search, navigate, queryClient]);

  useEffect(() => {
    if (status !== 'checking') return undefined;

    const timer = window.setTimeout(() => {
      const store = useAuthStore.getState();
      if (store.status !== 'checking') return;
      store.setStatus(store.token ? 'authenticated' : 'guest');
    }, AUTH_BOOT_TIMEOUT);

    return () => window.clearTimeout(timer);
  }, [status, token]);

  if (status === 'checking') return <BootScreen />;
  const authenticated = status === 'authenticated' && Boolean(token);

  return (
    <>
      <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<AppShell />}>
              <Route index element={authenticated ? <Dashboard /> : <Navigate to={QUICK_CHAT_PATH} replace />} />
              <Route path="spaces" element={authenticated ? <SpacesHome /> : <GuestSpaces />} />
              <Route path={QUICK_CHAT_PATH} element={<QuickChatHistory />} />
              <Route path={`${QUICK_CHAT_PATH}/history`} element={<Navigate to={QUICK_CHAT_PATH} replace />} />
              <Route path="s/:spaceId" element={authenticated ? <SpaceRoute /> : <GuestSpaces />} />
              <Route path="files" element={authenticated ? <FilesPage /> : <Navigate to="/login" replace />} />
              <Route path="c/:sessionId" element={<ChatView />} />
              <Route path="uc/:sessionId" element={<ChatView />} />
            </Route>

            <Route path="/login" element={<GuestOnly><Login /></GuestOnly>} />
            <Route path="/register" element={<GuestOnly><Register /></GuestOnly>} />

            <Route path="/app" element={<Navigate to="/" replace />} />
            <Route path="/app/:sessionId" element={<LegacySessionRedirect />} />

            <Route path="*" element={<NotFound authenticated={authenticated} />} />
          </Routes>
        </Suspense>

        <UnsavedChatModal />
        <DeferredOverlay selectOpen={(state) => state.commandOpen}><CommandPalette /></DeferredOverlay>
        <DeferredOverlay selectOpen={(state) => state.settingsOpen}><SettingsModal /></DeferredOverlay>
        <DeferredOverlay selectOpen={(state) => state.shortcutsOpen}><ShortcutsOverlay /></DeferredOverlay>
        <DeferredOverlay selectOpen={(state) => Boolean(state.lightboxUrl)}><Lightbox /></DeferredOverlay>
      </ErrorBoundary>

      <TooltipLayer />

      <Toaster
        theme={resolvedTheme}
        position="bottom-right"
        offset={16}
        gap={8}
        closeButton
        toastOptions={{
          style: {
            background: 'var(--panel)',
            color: 'var(--ink)',
            border: '1px solid var(--line-strong)',
            borderRadius: 'var(--radius-surface)',
            boxShadow: 'none',
            fontFamily: 'var(--font-sans)',
            fontSize: 'calc(12.5px * var(--fs))'
          },
          classNames: {
            description: 'text-muted',
            actionButton: 'font-mono uppercase tracking-[0.08em]'
          }
        }}
      />
    </>
  );
}

export default App;
