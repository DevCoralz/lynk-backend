import { useEffect, useState } from 'react';
import {
  currentUser,
  forgetSession,
  hasStoredSession,
  logout,
  refreshSession,
  type Self,
} from './api';
import { AuthScreen } from './auth/AuthScreen';
import { VerifyScreen } from './auth/VerifyScreen';
import { SetupScreen } from './auth/SetupScreen';
import { MainApp } from './MainApp';
import { LogoPlane } from './icons';
import { applyTheme, readTheme } from './theme';

export default function App() {
  const [user, setUser] = useState<Self | null>(null);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    applyTheme(readTheme());
  }, []);

  // Restore the session from the stored refresh token, once per page load.
  useEffect(() => {
    let alive = true;
    void (async () => {
      if (hasStoredSession() && (await refreshSession())) {
        try {
          const restored = await currentUser();
          if (alive) setUser(restored);
        } catch {
          forgetSession();
        }
      }
      if (alive) setReady(true);
    })();
    return () => {
      alive = false;
    };
  }, []);

  if (!ready) {
    return (
      <div className="boot">
        <span className="logo logo-small">
          <LogoPlane size={34} />
        </span>
      </div>
    );
  }

  if (!user) return <AuthScreen onUser={setUser} />;

  const signOut = async () => {
    // Revoke the server-side refresh token and clear the httpOnly cookie.
    await logout();
    forgetSession();
    setUser(null);
  };

  if (!user.emailVerified) {
    return <VerifyScreen user={user} onVerified={setUser} onSignOut={signOut} />;
  }

  if (!user.profileSetupCompleted) {
    return <SetupScreen user={user} onDone={setUser} onSignOut={signOut} />;
  }

  return <MainApp user={user} onSignOut={signOut} />;
}
