import { type FormEvent, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ArrowRight, Eye, EyeOff } from 'lucide-react';
import { toast } from 'sonner';
import { AuthAlert, AuthField, AuthLayout } from './AuthLayout';
import { Button } from '../ui/Button';
import { IconButton } from '../ui/IconButton';
import { Spinner } from '../ui/Spinner';
import { useRegister } from '../../hooks/useAuth';
import { safeReturnPath } from '../../lib/constants';
import type { AuthResponse } from '../../types/api';

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

interface AuthLocationState {
  from?: string;
  forSpaces?: boolean;
  claimSessionId?: string;
}

interface PasswordStrength {
  bars: number;
  level: string;
  label: string;
}

const getPasswordStrength = (pw: string): PasswordStrength => {
  if (!pw) return { bars: 0, level: '', label: '8+ chars' };
  if (pw.length < 8) return { bars: 1, level: 'weak', label: `${pw.length}/8 chars` };
  let variety = 0;
  if (/[a-z]/.test(pw) && /[A-Z]/.test(pw)) variety += 1;
  if (/\d/.test(pw)) variety += 1;
  if (/[^A-Za-z0-9]/.test(pw) || pw.length >= 12) variety += 1;
  if (variety >= 2) return { bars: 3, level: 'strong', label: 'Strong' };
  return { bars: 2, level: 'fair', label: 'Good' };
};

export const Register = () => {
  const navigate = useNavigate();
  const location = useLocation();
  const register = useRegister();

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [formError, setFormError] = useState('');
  const nameRef = useRef<HTMLInputElement>(null);
  const emailRef = useRef<HTMLInputElement>(null);
  const passwordRef = useRef<HTMLInputElement>(null);

  const locationState = location.state as AuthLocationState | null;
  const from = safeReturnPath(locationState?.from);
  const forSpaces = locationState?.forSpaces;
  const routeState = { from, forSpaces, claimSessionId: locationState?.claimSessionId };

  const clearError = () => {
    if (formError) setFormError('');
    if (register.isError) register.reset();
  };

  const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    setFormError('');

    const trimmedName = name.trim();
    const trimmedEmail = email.trim();

    if (!trimmedName) {
      setFormError('Enter your name.');
      nameRef.current?.focus();
      return;
    }
    if (!EMAIL_PATTERN.test(trimmedEmail)) {
      setFormError('Enter a valid email address.');
      emailRef.current?.focus();
      return;
    }
    if (password.length < 8) {
      setFormError('Use at least 8 characters for your password.');
      passwordRef.current?.focus();
      return;
    }

    register.mutate(
      { name: trimmedName, email: trimmedEmail, password },
      {
        onSuccess: (result: AuthResponse) => {
          toast.success('Workspace created.');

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

          navigate(from, { replace: true });
        }
      }
    );
  };

  const strength = getPasswordStrength(password);

  return (
    <AuthLayout
      mode="register"
      title="Create your account"
      description="Save your chats, files and inspectable memory in one place."
      routeState={routeState}
    >
      <form method="post" onSubmit={handleSubmit} className="auth-entry-form" noValidate>
        {(formError || register.isError) && (
          <AuthAlert>
            {formError || register.error?.message || 'Could not create the account.'}
          </AuthAlert>
        )}

        <AuthField
          id="register-name"
          name="name"
          label="Full name"
          inputRef={nameRef}
          type="text"
          value={name}
          onChange={(event) => {
            setName(event.target.value);
            clearError();
          }}
          placeholder="Your name"
          autoComplete="name"
          maxLength={120}
          autoFocus
          required
        />

        <AuthField
          id="register-email"
          name="email"
          label="Email"
          inputRef={emailRef}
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
          required
        />

        <AuthField
          id="register-password"
          name="password"
          label="Password"
          inputRef={passwordRef}
          type={showPassword ? 'text' : 'password'}
          value={password}
          onChange={(event) => {
            setPassword(event.target.value);
            clearError();
          }}
          placeholder="At least 8 characters"
          autoComplete="new-password"
          minLength={8}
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
        >
          <div className="auth-strength-row" aria-live="polite">
            <div className="auth-strength-bars" aria-hidden="true">
              {[0, 1, 2].map((index) => (
                <span
                  key={index}
                  className="auth-strength-bar"
                  data-level={index < strength.bars ? strength.level : undefined}
                />
              ))}
            </div>
            <span className="meta text-caption">{strength.label}</span>
          </div>
        </AuthField>

        <Button
          type="submit"
          variant="primary"
          size="lg"
          className="mt-1 w-full"
          disabled={register.isPending}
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
