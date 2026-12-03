import { useState } from 'react';
import type { Self } from '../api';
import { Avatar } from '../Avatar';
import { MoonIcon, SettingsIcon, SunIcon } from '../icons';
import { applyTheme, readTheme, type Theme } from '../theme';

type Props = { user: Self; onSignOut(): void };

export function ProfileScreen({ user, onSignOut }: Props) {
  const [theme, setTheme] = useState<Theme>(() => readTheme());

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
          <span className="settings-icon"><SettingsIcon /></span>
          <span className="settings-body">
            <div className="settings-title">Settings</div>
            <div className="settings-sub">Account, privacy, notifications</div>
          </span>
          <span className="settings-trail">›</span>
        </div>

        <div className="settings-row" onClick={onSignOut} role="button" tabIndex={0}>
          <span className="settings-icon" style={{ color: 'var(--danger)' }}>↩</span>
          <span className="settings-body">
            <div className="settings-title" style={{ color: 'var(--danger)' }}>Log out</div>
            <div className="settings-sub">{user.email}</div>
          </span>
        </div>
      </div>
    </div>
  );
}