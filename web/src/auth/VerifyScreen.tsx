import { useState } from 'react';
import { resendVerification, verifyEmail, type Self } from '../api';
import { LogoPlane } from '../icons';
import { errorMessage } from '../utils';

type Props = {
  user: Self;
  onVerified(user: Self): void;
  onSignOut(): void;
};

export function VerifyScreen({ user, onVerified, onSignOut }: Props) {
  const [code, setCode] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [resent, setResent] = useState(false);

  async function submit(value: string) {
    if (busy) return;
    if (value.length !== 6) {
      setError('Enter the 6-digit code from your email');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      onVerified(await verifyEmail(user.email, value));
    } catch (failure) {
      setError(errorMessage(failure));
      setBusy(false);
    }
  }

  async function resend() {
    try {
      await resendVerification(user.email);
      setResent(true);
      setError(null);
    } catch (failure) {
      setError(errorMessage(failure));
    }
  }

  return (
    <div className="auth">
      <div className="auth-card">
        <span className="logo">
          <LogoPlane />
        </span>
        <h1 className="auth-title">Enter the code</h1>
        <p className="auth-subtitle">
          We sent a 6-digit code to <strong>{user.email}</strong>.
        </p>

        <input
          className="code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          autoFocus
          value={code}
          disabled={busy}
          placeholder="000000"
          onChange={(event) => {
            const digits = event.target.value.replace(/\D/g, '').slice(0, 6);
            setCode(digits);
            if (digits.length === 6) void submit(digits);
          }}
        />

        {error ? <p className="form-error">{error}</p> : null}
        {resent ? <p className="form-note">A new code is on its way.</p> : null}

        <button type="button" className="button primary" disabled={busy} onClick={() => void submit(code)}>
          {busy ? <span className="spinner" /> : 'Verify'}
        </button>

        <p className="auth-foot">
          <button type="button" className="link" onClick={() => void resend()}>Resend code</button>
          <span className="dot-sep">·</span>
          <button type="button" className="link" onClick={onSignOut}>Use another account</button>
        </p>
      </div>
    </div>
  );
}
