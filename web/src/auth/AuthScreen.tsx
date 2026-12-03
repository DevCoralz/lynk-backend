import { useState, type FormEvent } from 'react';
import { startAuth, verifyAuth, completeAuth, forgotPassword, type Self } from '../api';
import { LogoPlane } from '../icons';
import { errorMessage } from '../utils';

type Props = { onUser(user: Self): void };

type Step = 'identifier' | 'code' | 'password';
type Mode = 'login' | 'signup';

export function AuthScreen({ onUser }: Props) {
  const [phoneMode, setPhoneMode] = useState(false);
  const [identifier, setIdentifier] = useState('');
  const [challengeId, setChallengeId] = useState<string | null>(null);
  const [ticket, setTicket] = useState<string | null>(null);
  const [mode, setMode] = useState<Mode>('login');
  const [code, setCode] = useState('');
  const [password, setPassword] = useState('');
  const [name, setName] = useState('');
  const [step, setStep] = useState<Step>('identifier');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [forgotSent, setForgotSent] = useState(false);

  async function submitIdentifier(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const type = phoneMode ? 'phone' : 'email';
      const result = await startAuth(identifier.trim(), type);
      setChallengeId(result.challenge_id);
      setStep('code');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function submitCode(event: FormEvent) {
    event.preventDefault();
    if (busy || !challengeId) return;
    setBusy(true);
    setError(null);
    try {
      const result = await verifyAuth(challengeId, code.trim());
      if (result.status === 'authenticated') {
        onUser(result.user);
        return;
      }
      setTicket(result.ticket);
      setMode(result.status === 'new_account' ? 'signup' : 'login');
      setStep('password');
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  async function submitPassword(event: FormEvent) {
    event.preventDefault();
    if (busy || !ticket) return;
    if (mode === 'signup' && !name.trim()) {
      setError('Name is required');
      return;
    }
    if (mode === 'login' && !password.trim()) {
      setError('Password is required');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const user = await completeAuth(
        ticket,
        password.trim() ? password : undefined,
        mode === 'signup' ? name.trim() || undefined : undefined,
      );
      onUser(user);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function reset() {
    setStep('identifier');
    setChallengeId(null);
    setTicket(null);
    setCode('');
    setPassword('');
    setName('');
    setError(null);
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <span className="logo">
          <LogoPlane />
        </span>
        <h1 className="auth-title">LynkChat</h1>

        {step === 'identifier' ? (
          <>
            <p className="auth-subtitle">
              Enter your {phoneMode ? 'phone number' : 'email'} to sign in or create an account.
            </p>
            <form className="form" onSubmit={submitIdentifier}>
              <label className="field">
                <span className="field-label">{phoneMode ? 'Phone' : 'Email'}</span>
                <input
                  type={phoneMode ? 'tel' : 'email'}
                  autoComplete={phoneMode ? 'tel' : 'email'}
                  value={identifier}
                  onChange={(event) => setIdentifier(event.target.value)}
                  placeholder={phoneMode ? '+1 555 000 0000' : 'you@example.com'}
                  required
                />
              </label>
              {error ? <p className="form-error">{error}</p> : null}
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? <span className="spinner" /> : 'Continue'}
              </button>
            </form>
            <p className="auth-foot">
              <button
                type="button"
                className="link"
                onClick={() => {
                  setPhoneMode((v) => !v);
                  setIdentifier('');
                  setError(null);
                }}
              >
                Use with {phoneMode ? 'email' : 'phone'} instead
              </button>
            </p>
          </>
        ) : null}

        {step === 'code' ? (
          <>
            <p className="auth-subtitle">Enter the 6-digit code we sent you.</p>
            <form className="form" onSubmit={submitCode}>
              <label className="field">
                <span className="field-label">Code</span>
                <input
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  value={code}
                  onChange={(event) => setCode(event.target.value)}
                  placeholder="123456"
                  maxLength={6}
                  required
                />
              </label>
              {error ? <p className="form-error">{error}</p> : null}
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? <span className="spinner" /> : 'Verify'}
              </button>
            </form>
            <p className="auth-foot">
              <button type="button" className="link" onClick={reset}>
                Back
              </button>
            </p>
          </>
        ) : null}

        {step === 'password' ? (
          <>
            <p className="auth-subtitle">
              {mode === 'signup'
                ? 'Create a password (optional). You can skip and set one later in settings.'
                : 'Enter your password to continue.'}
            </p>
            <form className="form" onSubmit={submitPassword}>
              {mode === 'signup' ? (
                <label className="field">
                  <span className="field-label">Name</span>
                  <input
                    autoComplete="name"
                    value={name}
                    onChange={(event) => setName(event.target.value)}
                    placeholder="Your name"
                  />
                </label>
              ) : null}
              <label className="field">
                <span className="field-label">Password</span>
                <input
                  type="password"
                  autoComplete={mode === 'signup' ? 'new-password' : 'current-password'}
                  value={password}
                  onChange={(event) => setPassword(event.target.value)}
                  placeholder={mode === 'signup' ? 'At least 8 characters (optional)' : 'Your password'}
                  minLength={mode === 'signup' ? 0 : 1}
                  required={mode === 'login'}
                />
              </label>
              {error ? <p className="form-error">{error}</p> : null}
              <button type="submit" className="button primary" disabled={busy}>
                {busy ? (
                  <span className="spinner" />
                ) : mode === 'signup' ? (
                  password.trim() ? 'Create account' : 'Skip and continue'
                ) : (
                  'Sign in'
                )}
              </button>
            </form>
            {mode === 'login' && !phoneMode && identifier.includes('@') ? (
              <p className="auth-foot">
                <button
                  type="button"
                  className="link"
                  disabled={busy || forgotSent}
                  onClick={async () => {
                    setBusy(true);
                    setError(null);
                    try {
                      await forgotPassword(identifier.trim());
                      setForgotSent(true);
                    } catch (failure) {
                      setError(errorMessage(failure));
                    } finally {
                      setBusy(false);
                    }
                  }}
                >
                  {forgotSent ? 'Reset link sent' : 'Forgot password?'}
                </button>
              </p>
            ) : null}
            <p className="auth-foot">
              <button type="button" className="link" onClick={reset}>
                Back
              </button>
            </p>
          </>
        ) : null}
      </div>
    </div>
  );
}