import { useState, type FormEvent } from 'react';
import { login, register, type Self } from '../api';
import { LogoPlane } from '../icons';
import { errorMessage } from '../utils';

type Props = { onUser(user: Self): void };

type Mode = 'login' | 'register';

const DEMO_EMAIL = 'ava@lynk.app';
const DEMO_PASSWORD = 'Password123!';

export function AuthScreen({ onUser }: Props) {
  const [mode, setMode] = useState<Mode>('login');
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const user =
        mode === 'login'
          ? await login(email.trim().toLowerCase(), password)
          : await register(name.trim(), email.trim().toLowerCase(), password);
      onUser(user);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  function switchMode(next: Mode) {
    setMode(next);
    setError(null);
  }

  function useDemo() {
    setMode('login');
    setEmail(DEMO_EMAIL);
    setPassword(DEMO_PASSWORD);
    setError(null);
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <span className="logo">
          <LogoPlane />
        </span>
        <h1 className="auth-title">LynkChat</h1>
        <p className="auth-subtitle">
          {mode === 'login'
            ? 'Sign in with your email to keep chatting.'
            : 'Create an account. We will email you a 6-digit code.'}
        </p>

        <div className="auth-tabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'login'}
            className={`auth-tab${mode === 'login' ? ' active' : ''}`}
            onClick={() => switchMode('login')}
          >
            Sign in
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={mode === 'register'}
            className={`auth-tab${mode === 'register' ? ' active' : ''}`}
            onClick={() => switchMode('register')}
          >
            Create account
          </button>
        </div>

        <form className="form" onSubmit={submit}>
          {mode === 'register' ? (
            <label className="field">
              <span className="field-label">Name</span>
              <input
                autoComplete="name"
                value={name}
                onChange={(event) => setName(event.target.value)}
                placeholder="Your name"
                minLength={2}
                maxLength={100}
                required
              />
            </label>
          ) : null}

          <label className="field">
            <span className="field-label">Email</span>
            <input
              type="email"
              autoComplete="email"
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="you@example.com"
              maxLength={320}
              required
            />
          </label>

          <label className="field">
            <span className="field-label">Password</span>
            <input
              type="password"
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
              placeholder={mode === 'login' ? 'Your password' : 'At least 8 characters'}
              minLength={mode === 'login' ? 1 : 8}
              maxLength={72}
              required
            />
          </label>

          {error ? <p className="form-error">{error}</p> : null}

          <button type="submit" className="button primary" disabled={busy}>
            {busy ? <span className="spinner" /> : mode === 'login' ? 'Sign in' : 'Create account'}
          </button>
        </form>

        <p className="auth-foot">
          Demo account <button type="button" className="link" onClick={useDemo}>ava@lynk.app</button>
        </p>
      </div>
    </div>
  );
}
