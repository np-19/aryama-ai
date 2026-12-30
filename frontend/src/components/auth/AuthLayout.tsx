import type { InputHTMLAttributes, ReactNode, Ref } from 'react';
import { AlertTriangle, Folder, Grid2X2, MessageCircle, Search } from 'lucide-react';
import { Link } from 'react-router';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { Brand } from '../ui/Brand';
import './auth.css';

const OrbitalBlueprint = () => (
  <div className="auth-orbital-pane">
    <Brand asLink={false} />
    <div className="auth-orbital-stage">
      <svg
        className="auth-orbital-svg"
        viewBox="0 0 360 270"
        role="img"
        aria-label="Aryama architecture: Spaces, Memory, and Inspector connected to one workspace"
      >
        <circle className="ring-outer" cx="180" cy="136" r="106" />
        <circle className="ring-inner" cx="180" cy="136" r="64" />

        <path className="link-path" d="M180 100 L180 54" />
        <path className="link-path" d="M148 156 L84 202" />
        <path className="link-path" d="M212 156 L276 202" />

        <circle className="hub-bg" cx="180" cy="136" r="34" />
        <g transform="translate(164, 120) scale(1.32)">
          <path className="hub-frame" d="M12 4.6 19.9 18.2H4.1Z" />
          <circle className="hub-dot" cx="12" cy="13.2" r="2" />
          <path className="hub-base" d="M2.4 20.9h19.2" />
        </g>

        <g transform="translate(116, 12)">
          <rect className="node-box" width="128" height="44" rx="10" />
          <text className="node-title" x="64" y="20" textAnchor="middle">Spaces</text>
          <text className="node-sub" x="64" y="35" textAnchor="middle">Files &amp; rules</text>
        </g>

        <g transform="translate(14, 198)">
          <rect className="node-box" width="136" height="46" rx="10" />
          <text className="node-title" x="68" y="20" textAnchor="middle">Memory</text>
          <text className="node-sub" x="68" y="36" textAnchor="middle">Reversible facts</text>
        </g>

        <g transform="translate(210, 198)">
          <rect className="node-box" width="136" height="46" rx="10" />
          <text className="node-title" x="68" y="20" textAnchor="middle">Inspector</text>
          <text className="node-sub" x="68" y="36" textAnchor="middle">Sources &amp; code</text>
        </g>
      </svg>
      <p className="auth-orbital-caption">
        One workspace where files, chat history, and inspectable memory stay connected.
      </p>
    </div>
    <div aria-hidden="true" />
  </div>
);

const WorkspaceBackdrop = () => (
  <div className="auth-backdrop" aria-hidden="true">
    <div className="auth-bg-sidebar">
      <div className="px-1.5 py-0.5">
        <Brand asLink={false} />
      </div>
      <div className="auth-bg-search">
        <Search className="size-3.5 shrink-0" />
        <span>Search</span>
      </div>
      <div className="auth-bg-nav">
        <div className="auth-bg-group">
          <span className="label px-2.5 py-1">Workspace</span>
          <div className="auth-bg-row is-active">
            <Grid2X2 className="size-3.5" />
            <span>Spaces</span>
          </div>
          <div className="auth-bg-row">
            <MessageCircle className="size-3.5" />
            <span>Quick Chat</span>
          </div>
        </div>
        <div className="auth-bg-group">
          <span className="label px-2.5 py-1">Spaces</span>
          <div className="auth-bg-row">
            <Folder className="size-3.5" />
            <span>Product Research</span>
          </div>
          <div className="auth-bg-row">
            <Folder className="size-3.5" />
            <span>Architecture Notes</span>
          </div>
        </div>
      </div>
    </div>

    <div className="auth-bg-main">
      <div className="auth-bg-composer">
        <span className="text-body text-muted">Ask anything or attach reference files…</span>
        <div className="flex items-center justify-between">
          <span className="meta">Attach files</span>
          <span className="meta">Send ↵</span>
        </div>
      </div>
      <div className="auth-bg-rows">
        <div className="auth-bg-list-row">
          <span>Compare PostgreSQL indexing strategies</span>
          <span className="meta">Today</span>
        </div>
        <div className="auth-bg-list-row">
          <span>Summarize uploaded research notes</span>
          <span className="meta">Yesterday</span>
        </div>
      </div>
    </div>
  </div>
);

export interface AuthLayoutProps {
  mode: 'login' | 'register';
  title: string;
  description: string;
  routeState?: Record<string, unknown>;
  children: ReactNode;
}

export const AuthLayout = ({ mode, title, description, routeState, children }: AuthLayoutProps) => (
  <main className="auth-shell">
    <WorkspaceBackdrop />
    <div className="auth-veil" aria-hidden="true" />

    <div className="auth-stage">
      <section className="auth-split-modal motion-content" aria-labelledby="account-title">
        <OrbitalBlueprint />

        <div className="auth-form-pane">
          <div className="flex flex-col gap-4">
            <div className="auth-mobile-brand">
              <Brand asLink={false} />
              <span className="meta">Personal AI workspace</span>
            </div>

            <nav className="auth-mode-switch" aria-label="Account action">
              <Link
                to="/register"
                state={routeState}
                replace
                aria-current={mode === 'register' ? 'page' : undefined}
                className="auth-mode-tab"
              >
                Create account
              </Link>
              <Link
                to="/login"
                state={routeState}
                replace
                aria-current={mode === 'login' ? 'page' : undefined}
                className="auth-mode-tab"
              >
                Sign in
              </Link>
            </nav>

            <div>
              <h1
                id="account-title"
                className="text-heading font-bold leading-tight tracking-[-0.025em]"
              >
                {title}
              </h1>
              <p className="mt-1.5 text-small leading-5 text-muted">{description}</p>
            </div>

            {children}
          </div>

          <div className="flex flex-col gap-3">
            <div className="auth-or-divider">or</div>
            <Link
              to={QUICK_CHAT_PATH}
              replace
              className="ui-action ui-button inline-flex h-10 w-full select-none items-center justify-center gap-2 text-small font-medium"
              data-variant="outline"
            >
              Continue as guest
            </Link>
          </div>
        </div>
      </section>
    </div>
  </main>
);

export interface AuthFieldProps extends Omit<InputHTMLAttributes<HTMLInputElement>, 'id'> {
  id: string;
  label: string;
  hint?: string;
  error?: string;
  trailing?: ReactNode;
  inputRef?: Ref<HTMLInputElement>;
  children?: ReactNode;
}

export const AuthField = ({
  id,
  label,
  hint,
  error,
  trailing,
  inputRef,
  className,
  children,
  ...props
}: AuthFieldProps) => (
  <div>
    <label htmlFor={id} className="label mb-1.5 block">
      {label}
    </label>
    {trailing ? (
      <div className="auth-input-wrap">
        <input
          id={id}
          ref={inputRef}
          aria-invalid={error ? true : undefined}
          aria-describedby={error || hint ? `${id}-help` : undefined}
          className={`auth-input${className ? ` ${className}` : ''}`}
          {...props}
        />
        {trailing}
      </div>
    ) : (
      <input
        id={id}
        ref={inputRef}
        aria-invalid={error ? true : undefined}
        aria-describedby={error || hint ? `${id}-help` : undefined}
        className={`auth-input${className ? ` ${className}` : ''}`}
        {...props}
      />
    )}
    {children}
    {error ? (
      <p id={`${id}-help`} className="mt-1.5 text-caption leading-4 text-danger">
        {error}
      </p>
    ) : hint ? (
      <p id={`${id}-help`} className="meta mt-1.5 text-caption text-note">
        {hint}
      </p>
    ) : null}
  </div>
);

export const AuthAlert = ({ children }: { children: ReactNode }) => (
  <div
    role="alert"
    className="flex items-start gap-2 rounded-bench border border-danger/40 bg-danger/10 px-3 py-2"
  >
    <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-danger" aria-hidden="true" />
    <p className="text-small leading-5 text-ink">{children}</p>
  </div>
);
