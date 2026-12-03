import { useEffect, useState } from 'react';
import type { Self } from './api';
import { BottomNav, type Tab } from './BottomNav';
import { DesktopRail } from './DesktopRail';
import { ChatApp } from './chat/ChatApp';
import { BotStudio } from './chat/BotStudio';
import { StatusScreen } from './screens/StatusScreen';
import { ChannelsScreen } from './screens/ChannelsScreen';
import { ProfileScreen } from './screens/ProfileScreen';
import { applyTheme, readTheme } from './theme';

type Props = { user: Self; onSignOut(): void };

export function MainApp({ user, onSignOut }: Props) {
  const [tab, setTab] = useState<Tab>('chats');
  const [botStudio, setBotStudio] = useState(false);

  useEffect(() => {
    applyTheme(readTheme());
  }, []);

  function openBotStudio() {
    setBotStudio(true);
  }

  return (
    <div className="main-shell">
      <DesktopRail active={tab} onChange={setTab} onOpenBotStudio={openBotStudio} />
      <div className={`content-area ${tab !== 'chats' ? '' : ''} with-bottom-nav`}>
        {tab === 'chats' ? (
          <ChatApp user={user} onSignOut={onSignOut} onOpenBotStudio={openBotStudio} />
        ) : null}
        {tab === 'status' ? <StatusScreen /> : null}
        {tab === 'channels' ? <ChannelsScreen /> : null}
        {tab === 'bots' ? (
          <div className="screen">
            <div className="screen-header">
              <div>
                <div className="screen-title">Bots</div>
                <div className="screen-sub">Create and manage your bots</div>
              </div>
            </div>
            <div className="empty-state">
              <h3>Bot Studio</h3>
              <p>Manage your bots, tokens and webhooks.</p>
              <button type="button" className="button primary" style={{ maxWidth: 240 }} onClick={openBotStudio}>
                Open Bot Studio
              </button>
            </div>
          </div>
        ) : null}
        {tab === 'profile' ? <ProfileScreen user={user} onSignOut={onSignOut} /> : null}
      </div>
      <BottomNav active={tab} onChange={setTab} />
      {botStudio ? (
        <BotStudio onClose={() => setBotStudio(false)} onCreated={() => void 0} />
      ) : null}
    </div>
  );
}