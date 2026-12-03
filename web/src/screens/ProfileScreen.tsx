import { useEffect, useState } from 'react';
import type { Self } from '../api';
import { getUserSettings, type UserSettings } from '../api';
import { Avatar } from '../Avatar';
import { LogOutIcon, MoonIcon, ShareIcon, SunIcon, UserIcon } from '../icons';
import { applyTheme, readTheme, type Theme } from '../theme';

type Props = { user: Self; onSignOut(): void };

// Local icon (share) added below via icons? Use a simple inline if missing.
export function ProfileScreen({ user, onSignOut }: Props) {
  const [theme, setTheme] = useState<Theme>(() => readTheme());
  const [settings, setSettings] = useState<UserSettings | null>(null);

  useEffect(() => {
    let alive = true;
    void (async () => {
      try {
        const s = await getUserSettings();
        if (alive) setSettings(s);
      } catch {
        // ignore
      }
    })();
    return () => {
      alive = false;
    };
  }, []);

  function toggleTheme() {
    const next: Theme = theme === 'dark' ? 'light' : 'dark';
    setTheme(next);
    applyTheme(next);
  }

  return (
    <div className="screen">
      <div className="profile-header">
        <Avatar name={user.name} size={88} pic={user.profilePic} />
        <div className="profile-name">{user.name}</div>
        <div className="profile-username">@{user.username ?? 'lynk'}</div>
        {user.bio ? <div className="profile-bio">{user.bio}</div> : null}
        <div className="profile-actions">
          <button type="button" className="profile-action-btn" disabled>
            <UserIcon size={16} />
            <span>Edit profile</span>
          </button>
          <button type="button" className="profile-action-btn secondary" disabled>
            <ShareIcon size={16} />
            <span>Share</span>
          </button>
        </div>
      </div>

      <div className="settings-list">
        <div className="settings-row" onClick={toggleTheme} role="button" tabIndex={0}>
          <span className="settings-icon">{theme === 'dark' ? <SunIcon /> : <MoonIcon />}</span>
          <span className="settings-body">
            <div className="settings-title">Appearance</div>
            <div className="settings-sub">{theme === 'dark' ? 'Dark theme' : 'Light theme'}</div>
          </span>
          <span className={`toggle ${theme === 'light' ? 'on' : ''}`} aria-hidden />
        </div>

        <div className="settings-row" role="button" tabIndex={0}>
          <span className="settings-icon"><UserIcon /></span>
          <span className="settings-body">
            <div className="settings-title">Privacy</div>
            <div className="settings-sub">
              {settings
                ? `Last seen: ${settings.last_seen_visibility}, read receipts: ${settings.read_receipts ? 'on' : 'off'}`
                : 'Last seen, profile photo, read receipts'}
            </div>
          </span>
          <span className="settings-trail">›</span>
        </div>

        <div className="settings-row" role="button" tabIndex={0}>
          <span className="settings-icon"><ShareIcon /></span>
          <span className="settings-body">
            <div className="settings-title">Linked devices</div>
            <div className="settings-sub">Manage active sessions</div>
          </span>
          <span className="settings-trail">›</span>
        </div>

        <div className="settings-row" onClick={onSignOut} role="button" tabIndex={0}>
          <span className="settings-icon" style={{ color: 'var(--danger)' }}><LogOutIcon /></span>
          <span className="settings-body">
            <div className="settings-title" style={{ color: 'var(--danger)' }}>Log out</div>
            <div className="settings-sub">{user.email}</div>
          </span>
        </div>
      </div>
    </div>
  );
}