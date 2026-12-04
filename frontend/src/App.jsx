import { lazy, Suspense, useEffect } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate, useParams } from 'react-router';
import { Toaster } from 'sonner';
import { AppShell } from './components/layout/AppShell';
import { BootScreen } from './components/layout/BootScreen';
import { ChatView } from './components/chat/ChatView';
import { UnsavedChatModal } from './components/chat/UnsavedChatModal';
import { Brand } from './components/ui/Brand';
import { Button } from './components/ui/Button';
import { ErrorBoundary } from './components/ui/ErrorBoundary';
import { TooltipLayer } from './components/ui/TooltipLayer';
import { useAuthBootstrap } from './hooks/useAuth';
import { useTheme } from './hooks/useTheme';
import { usePalette } from './hooks/usePalette';
import { useAuthStore } from './store/useAuthStore';

// Secondary routes and overlays are split out of the initial bundle.
const SpaceView = lazy(() =>
  import('./components/spaces/SpaceView').then((module) => ({ default: module.SpaceView }))
);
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

const AUTH_BOOT_TIMEOUT = 8000;

const RouteFallback = () => (
  <div className="flex min-h-[30vh] flex-1 items-center justify-center p-8">
    <p className="label">Loading…</p>
  </div>
);

const GuestOnly = ({ children }) => {
  const location = useLocation();
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );

  if (!authenticated) return children;

  const claimId = location.state?.claimSessionId;
  const stateFrom = location.state?.from;
  const from =
    claimId
      ? `/c/${claimId}`
      : typeof stateFrom === 'string' &&
        (stateFrom.startsWith('/c/') || stateFrom.startsWith('/uc/') || stateFrom === '/')
        ? stateFrom
        : '/';
  return <Navigate to={from} replace />;
};

const LegacySessionRedirect = () => {
  const { sessionId } = useParams();
  const authenticated = useAuthStore(
    (state) => state.status === 'authenticated' && Boolean(state.token)
  );
  return <Navigate to={authenticated ? `/c/${sessionId}` : `/uc/${sessionId}`} replace />;
};

const NotFound = () => {
  const navigate = useNavigate();

  return (
    <div className="flex min-h-[100dvh] flex-col bg-canvas text-ink">
      <header className="flex h-12 items-center border-b border-line px-4">
        <Brand />
      </header>
      <main className="flex flex-1 items-center justify-center px-5">
        <div className="w-full max-w-md border border-line bg-panel p-6">
          <p className="label">Error / 404</p>
          <h1 className="mt-3 text-heading font-semibold tracking-[-0.025em]">
            Nothing is mounted here.
          </h1>
          <p className="mt-2 text-small leading-6 text-muted">
            The route does not exist. Return to the workspace and continue from a
            session.
          </p>
          <Button
            variant="primary"
            className="mt-5 w-full"
            onClick={() => navigate('/', { replace: true })}
          >
            Return to workspace
          </Button>
        </div>
      </main>
      <footer className="flex h-10 items-center justify-between border-t border-line px-4 font-mono text-caption uppercase tracking-[0.14em] text-note">
        <span>Aryama / Agent workspace</span>
        <span>404</span>
      </footer>
    </div>
  );
};

export function App() {
  useAuthBootstrap();
  const resolvedTheme = useTheme();
  usePalette();

  const status = useAuthStore((state) => state.status);
  const token = useAuthStore((state) => state.token);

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

  return (
    <>
      <ErrorBoundary>
        <Suspense fallback={<RouteFallback />}>
          <Routes>
            <Route path="/" element={<AppShell />}>
              <Route index element={<ChatView />} />
              <Route path="s/:spaceId" element={<SpaceView />} />
              <Route path="s/:spaceId/chat" element={<ChatView />} />
              <Route path="c/:sessionId" element={<ChatView />} />
              <Route path="uc/:sessionId" element={<ChatView />} />
            </Route>

            {/* Legacy redirects */}
            <Route path="/app" element={<Navigate to="/" replace />} />
            <Route path="/app/:sessionId" element={<LegacySessionRedirect />} />

            <Route
              path="/login"
              element={
                <GuestOnly>
                  <Login />
                </GuestOnly>
              }
            />
            <Route
              path="/register"
              element={
                <GuestOnly>
                  <Register />
                </GuestOnly>
              }
            />

            <Route path="*" element={<NotFound />} />
          </Routes>
        </Suspense>

        <UnsavedChatModal />
        <Suspense fallback={null}>
          <CommandPalette />
          <SettingsModal />
          <ShortcutsOverlay />
          <Lightbox />
        </Suspense>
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
            borderRadius: '2px',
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
