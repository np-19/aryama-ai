import { useState } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';
import { AuthAlert, AuthField, AuthLayout } from './AuthLayout';
import { Button } from '../ui/Button';
import { Spinner } from '../ui/Spinner';
import { useRegister } from '../../hooks/useAuth';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export const Register = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const register = useRegister();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState('');

  const stateFrom = location.state?.from;
  const from =
    typeof stateFrom === 'string' && stateFrom.startsWith('/app')
      ? stateFrom
      : '/app';

  const clearError = () => {
    if (formError) setFormError('');
    if (register.isError) register.reset();
  };

  const handleSubmit = (event) => {
    event.preventDefault();
    setFormError('');

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setFormError('Enter a valid email address.');
      return;
    }
    if (password.length < 8) {
      setFormError('Use at least 8 characters for your password.');
      return;
    }
    if (password !== confirmPassword) {
      setFormError('Passwords do not match.');
      return;
    }

    register.mutate(
      { email: trimmedEmail, password },
      {
        onSuccess: (result) => {
          toast.success('Workspace created.');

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

          const redirectTarget = from === '/app' ? '/' : from;
          navigate(redirectTarget, { replace: true });
        }
      }
    );
  };

  const passwordMismatch =
    confirmPassword.length > 0 && password !== confirmPassword;

  return (
    <AuthLayout
      eyebrow="Authentication / 02"
      title="Create an account."
      description="Set up a workspace for saved sessions, indexed documents, and durable memory."
      footer={
        <div className="space-y-4">
          <p className="text-center text-small text-muted">
            Already have an account?{' '}
            <Link
              to="/login"
              state={{ from }}
              className="font-medium text-ink underline decoration-line-strong underline-offset-4 transition-colors hover:decoration-ink"
            >
              Sign in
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
        {(formError || register.isError) && (
          <AuthAlert>
            {formError ||
              register.error?.message ||
              'Could not create the account.'}
          </AuthAlert>
        )}

        <AuthField
          id="register-email"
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
          id="register-password"
          name="password"
          label="Password"
          type={showPassword ? 'text' : 'password'}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            clearError();
          }}
          placeholder="Create a password"
          autoComplete="new-password"
          hint="At least 8 characters."
          minLength={8}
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

        <AuthField
          id="register-confirm-password"
          name="confirmPassword"
          label="Confirm password"
          type={showPassword ? 'text' : 'password'}
          value={confirmPassword}
          onChange={(event) => {
            setConfirmPassword(event.target.value);
            clearError();
          }}
          placeholder="Repeat your password"
          autoComplete="new-password"
          error={passwordMismatch ? 'Passwords do not match.' : ''}
          minLength={8}
          required
        />

        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="w-full"
          disabled={
            !email.trim() ||
            password.length < 8 ||
            password !== confirmPassword ||
            register.isPending
          }
        >
          {register.isPending ? (
            <>
              <Spinner />
              Creating account
            </>
          ) : (
            <>
              Create account
              <ArrowRight className="size-3.5" />
            </>
          )}
        </Button>
      </form>
    </AuthLayout>
  );
};
