import { useEffect, useState, type FormEvent } from 'react';
import { checkUsername, setupProfile, skipProfileSetup, type Self } from '../api';
import { Avatar } from '../Avatar';
import { LogoPlane } from '../icons';
import { errorMessage } from '../utils';

type Props = {
  user: Self;
  onDone(user: Self): void;
  onSignOut(): void;
};

export function SetupScreen({ user, onDone, onSignOut }: Props) {
  const [username, setUsername] = useState('');
  const [name, setName] = useState(user.name);
  const [dateOfBirth, setDateOfBirth] = useState('');
  const [bio, setBio] = useState('');
  const [profilePic, setProfilePic] = useState(user.profilePic ?? '');
  const [available, setAvailable] = useState<boolean | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  // Check the name while it is typed, with a short debounce.
  useEffect(() => {
    const value = username.trim().toLowerCase();
    setAvailable(null);
    if (value.length < 3) return;

    let alive = true;
    setChecking(true);
    const timer = window.setTimeout(() => {
      checkUsername(value)
        .then((result) => {
          if (alive) setAvailable(result.available);
        })
        .catch(() => {
          if (alive) setAvailable(null);
        })
        .finally(() => {
          if (alive) setChecking(false);
        });
    }, 350);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [username]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const updated = await setupProfile({
        username: username.trim().toLowerCase(),
        name: name.trim(),
        dateOfBirth,
        bio: bio.trim() || null,
        profilePic: profilePic.trim() || null,
      });
      onDone(updated);
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  }

  const usernameState =
    username.trim().length < 3
      ? 'Use 3-30 characters: a-z, 0-9, dot and underscore'
      : checking
        ? 'Checking availability…'
        : available === true
          ? 'That username is available'
          : available === false
            ? 'That username is already taken'
            : '';

  const today = new Date().toISOString().slice(0, 10);

  return (
    <div className="auth">
      <div className="auth-card wide">
        <span className="logo">
          <LogoPlane />
        </span>
        <h1 className="auth-title">Your profile</h1>
        <p className="auth-subtitle">People find you by your username. It can change once every 30 days.</p>

        <div className="setup-avatar">
          <Avatar name={name || user.name} size={84} pic={profilePic.trim() || user.profilePic} />
        </div>

        <form className="form" onSubmit={submit}>
          <label className="field">
            <span className="field-label">Username</span>
            <input
              autoComplete="username"
              autoCapitalize="none"
              spellCheck={false}
              value={username}
              onChange={(event) => setUsername(event.target.value)}
              placeholder="your.username"
              minLength={3}
              maxLength={30}
              required
            />
            <span
              className={`field-hint${
                available === false && username.trim().length >= 3 ? ' bad' : ''
              }`}
            >
              {usernameState}
            </span>
          </label>

          <label className="field">
            <span className="field-label">Name</span>
            <input
              autoComplete="name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              minLength={2}
              maxLength={100}
              required
            />
          </label>

          <label className="field">
            <span className="field-label">Date of birth</span>
            <input
              type="date"
              value={dateOfBirth}
              max={today}
              onChange={(event) => setDateOfBirth(event.target.value)}
              required
            />
            <span className="field-hint">Only you can see this. You must be at least 13.</span>
          </label>

          <label className="field">
            <label className="field">
              <span className="field-label">Profile picture URL <span className="field-optional">optional</span></span>
              <input
                type="url"
                value={profilePic}
                onChange={(event) => setProfilePic(event.target.value)}
                placeholder="https://…"
              />
            </label>

            <span className="field-label">Bio <span className="field-optional">optional</span></span>
            <textarea
              rows={2}
              value={bio}
              maxLength={500}
              onChange={(event) => setBio(event.target.value)}
              placeholder="A short line about you"
            />
          </label>

          {error ? <p className="form-error">{error}</p> : null}

          <button type="submit" className="button primary" disabled={busy}>
            {busy ? <span className="spinner" /> : 'Start chatting'}
          </button>

          <button
            type="button"
            className="button secondary"
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              setError(null);
              try {
                const updated = await skipProfileSetup();
                onDone(updated);
              } catch (failure) {
                setError(errorMessage(failure));
              } finally {
                setBusy(false);
              }
            }}
          >
            Skip for now
          </button>
        </form>

        <p className="auth-foot">
          <button type="button" className="link" onClick={onSignOut}>Use another account</button>
        </p>
      </div>
    </div>
  );
}
