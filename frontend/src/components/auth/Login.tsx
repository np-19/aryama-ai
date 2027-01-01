import { type FormEvent, useRef, useState } from 'react';
import { useLocation } from 'react-router';
import { ArrowRight, CornerDownLeft, Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';
import { AuthAlert, AuthField, AuthLayout } from './AuthLayout';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Spinner } from '../ui/Spinner';
import { useLogin } from '../../hooks/useAuth';
import { safeReturnPath } from '../../lib/constants';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface AuthLocationState {
  from?: string;
  forSpaces?: boolean;
  claimSessionId?: string;
}

const signInErrorMessage = (error: unknown): string => {
  const status = typeof error === 'object' && error !== null && 'status' in error
    ? (error as { status?: number }).status
    : undefined;
  switch (status) {
    case 401: return 'The email or password is incorrect. Check both and try again.';
    case 429: return 'Too many sign-in attempts. Wait a moment and try again.';
    case 400:
    case 422: return 'Check the email address and password, then try again.';
    default:
      return error instanceof TypeError
        ? 'Could not reach Aryama. Check your connection and try again.'
        : 'Sign-in is temporarily unavailable. Try again in a moment.';
  }
};

export const Login = () => {
  const location = useLocation();
  const login = useLogin();

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [emailError, setEmailError] = useState('');
  const [formError, setFormError] = useState('');
  const emailRef = useRef<HTMLInputElement>(null);
  const locationState = location.state as AuthLocationState | null;
  const from = safeReturnPath(locationState?.from);
  const forSpaces = locationState?.forSpaces;
  const routeState = { from, forSpaces, claimSessionId: locationState?.claimSessionId };

  const clearError = () => {
    if (formError) setFormError('');
    if (login.isError) login.reset();
  };

  const handleSubmit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');
    setEmailError('');

    const trimmedEmail = email.trim();
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setEmailError('Enter an email address like name@example.com.');
      emailRef.current?.focus();
      return;
    }
    if (!password) {
      setFormError('Enter your password.');
      return;
    }

    const storedRedirect = sessionStorage.getItem('bench.loginRedirect');
    const redirectTarget = forSpaces ? from : safeReturnPath(storedRedirect || from);

    try {
      const result = await login.mutateAsync({
        email: trimmedEmail,
        password,
        guest_session_id: locationState?.claimSessionId
      });
      toast.success('Signed in.');
      sessionStorage.removeItem('bench.loginRedirect');

      const targetSessionId =
        result?.claimed_session_id ||
        locationState?.claimSessionId ||
        sessionStorage.getItem('bench.claimSessionId');

      if (targetSessionId && !forSpaces) {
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
      setFormError(signInErrorMessage(error));
    }
  };

  return (
    <AuthLayout
      mode="login"
      title="Welcome back"
      description={forSpaces
        ? 'Sign in to open your Spaces and work with project chats, files and instructions.'
        : 'Your chats, files and memory are saved to your account.'}
      routeState={routeState}
    >
      <form method="post" onSubmit={handleSubmit} className="auth-entry-form" noValidate>
        {formError && <AuthAlert>{formError}</AuthAlert>}

        {sessionStorage.getItem('bench.pendingPrompt') && (
          <div className="flex items-start gap-2 rounded-bench border border-line bg-surface-secondary px-3 py-2">
            <CornerDownLeft className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden="true" />
            <p className="text-small leading-5 text-muted">
              Your pending prompt is saved and will be restored after sign-in.
            </p>
          </div>
        )}

        <AuthField
          id="login-email"
          name="email"
          label="Email"
          inputRef={emailRef}
          error={emailError}
          type="email"
          value={email}
          onChange={(event) => {
            setEmail(event.target.value);
            setEmailError('');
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
          trailing={
            <IconButton
              size="sm"
              className="auth-input-eye"
              onClick={() => setShowPassword((value) => !value)}
              label={showPassword ? 'Hide password' : 'Show password'}
            >
              {showPassword ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
            </IconButton>
          }
        />

        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="mt-1 w-full"
          disabled={login.isPending}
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
