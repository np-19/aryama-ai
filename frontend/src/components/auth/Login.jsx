import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ArrowRight, CornerDownLeft, Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';
import { AuthAlert, AuthField, AuthLayout } from './AuthLayout';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { useLogin } from '../../hooks/useAuth';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const Login = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const login = useLogin();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState('');
  const stateFrom = location.state?.from;
  const from =
    typeof stateFrom === 'string' && stateFrom.startsWith('/app')
      ? stateFrom
      : '/app';

  const clearError = () => {
    if (formError) setFormError('');
    if (login.isError) login.reset();
  };

  const handleSubmit = async (event) => {
    event.preventDefault();
    setFormError('');

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setFormError('Enter a valid email address.');
      return;
    }
    if (!password) {
      setFormError('Enter your password.');
      return;
    }

    // Use sessionStorage redirect target set by handleSend
    const storedRedirect = sessionStorage.getItem('bench.loginRedirect');
    const redirectTarget = storedRedirect || from;

    try {
      const result = await login.mutateAsync({ email: trimmedEmail, password });
      toast.success('Signed in.');
      sessionStorage.removeItem('bench.loginRedirect');

      const targetSessionId =
        result?.claimed_session_id ||
        location.state?.claimSessionId ||
        sessionStorage.getItem('bench.claimSessionId');

      if (targetSessionId) {
        try {
          sessionStorage.removeItem('bench.claimSessionId');
        } catch {
          /* ignore */
        }
        toast.success('Chat saved to your account.');
        window.location.replace(`/c/${targetSessionId}`);
        return;
      }

      window.location.replace(redirectTarget);
    } catch (error) {
      console.error('[Login] mutateAsync error:', error);
      setFormError(error.message || 'Sign in failed. Try again.');
    }
  };

  return (
    <AuthLayout
      eyebrow="Authentication / 01"
      title="Sign in."
      description="Open your workspace. Sessions, documents, and memory are tied to your account."
      footer={
        <div className="space-y-4">
          <p className="text-center text-small text-muted">
            New to Aryama?{' '}
            <Link
              to="/register"
              state={{ from }}
              className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink"
            >
              Create an account
            </Link>
          </p>

          <div className="flex items-center gap-2" aria-hidden="true">
            <span className="h-px flex-1 bg-line" />
            <span className="font-mono text-caption uppercase tracking-[0.14em] text-note">
              or
            </span>
            <span className="h-px flex-1 bg-line" />
          </div>

          <Button
            variant="outline"
            className="w-full"
            onClick={() => navigate('/', { replace: true })}
          >
            Continue as guest
          </Button>
          <p className="text-center font-mono text-caption uppercase tracking-[0.12em] text-note">
            Guest sessions are not saved
          </p>
        </div>
      }
    >
      <form method="post" onSubmit={handleSubmit} className="space-y-4" noValidate>
        {(formError || login.isError) && (
          <AuthAlert>
            {formError || login.error?.message || 'Sign in failed. Try again.'}
          </AuthAlert>
        )}

        {sessionStorage.getItem('bench.pendingPrompt') && (
          <div className="flex items-start gap-2 border-l-2 border-ink bg-raised px-3 py-2">
            <CornerDownLeft className="mt-0.5 size-3.5 shrink-0 text-muted" />
            <p className="text-small leading-5 text-muted">
              Your pending prompt is saved and will be restored after sign-in.
            </p>
          </div>
        )}

        <AuthField
          id="login-email"
          name="email"
          label="Email"
          type="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            clearError();
          }}
          placeholder="you@domain.com"
          autoComplete="username"
          inputMode="email"
          autoCapitalize="none"
          spellCheck={false}
          autoFocus
          required
        />

        <AuthField
          id="login-password"
          name="password"
          label="Password"
          type={showPassword ? 'text' : 'password'}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            clearError();
          }}
          placeholder="Enter your password"
          autoComplete="current-password"
          required
          action={
            <button
              type="button"
              onClick={() => setShowPassword((value) => !value)}
              className="flex items-center gap-1 font-mono text-caption uppercase tracking-[0.1em] text-muted transition-colors hover:text-ink"
              aria-label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? (
                <EyeOff className="size-3" />
              ) : (
                <Eye className="size-3" />
              )}
              {showPassword ? 'Hide' : 'Show'}
            </button>
          }
        />

        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full"
          disabled={!email.trim() || !password || login.isPending}
        >
          {login.isPending ? (
            <>
              <Spinner />
              Signing in
            </>
          ) : (
            <>
              Sign in
              <ArrowRight className="size-3.5" />
            </>
          )}
        </Button>
      </form>
    </AuthLayout>
  );
};
