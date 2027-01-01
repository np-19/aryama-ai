import type { InputHTMLAttributes, ReactNode, Ref } from 'react';
import { AlertTriangle } from 'lucide-react';
import { Link } from 'react-router';
import { QUICK_CHAT_PATH } from '../../lib/constants';
import { Brand } from '../ui/Brand';
import './auth.css';

export interface AuthLayoutProps {
  mode: 'login' | 'register';
  title: string;
  description: string;
  routeState?: Record<string, unknown>;
  children: ReactNode;
}

export const AuthLayout = ({ mode, title, description, routeState, children }: AuthLayoutProps) => (
  <main className="auth-shell">
    <header className="auth-header">
      <Brand asLink={false} />
      <Link className="auth-header-link" to={QUICK_CHAT_PATH}>Quick Chat</Link>
    </header>

    <section className="auth-pane">
      <div className="auth-card motion-content" aria-labelledby="account-title">
        <div>
          <h1 id="account-title" className="auth-title">{title}</h1>
          <p className="auth-subtitle">{description}</p>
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

        <div className="auth-workbench-fields">{children}</div>

        <div className="auth-guest">
          <Link
            to={QUICK_CHAT_PATH}
            replace
            className="ui-action ui-button auth-guest-link select-none"
            data-variant="outline"
          >
            Continue as guest
          </Link>
        </div>
      </div>
    </section>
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
    <label htmlFor={id} className="auth-label mb-1.5 block">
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
