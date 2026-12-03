import { useState } from 'react';
import type { ComponentType } from 'react';
import type { Tab } from './BottomNav';
import {
  BotIcon,
  CallsIcon,
  ChannelIcon,
  CommunitiesIcon,
  LogoPlane,
  ProfileIcon,
  SavedIcon,
  SettingsIcon,
} from './icons';

type Props = { active: Tab; onChange(tab: Tab): void; onOpenBotStudio(): void };

const ITEMS: { id: string; label: string; Icon: ComponentType<{ size?: number }>; tab?: Tab; action?: 'bots' }[] = [
  { id: 'chats', label: 'Chats', Icon: ChatRailIcon, tab: 'chats' },
  { id: 'channels', label: 'Channels', Icon: ChannelIcon, tab: 'channels' },
  { id: 'bots', label: 'Bots', Icon: BotIcon, action: 'bots' },
  { id: 'calls', label: 'Calls', Icon: CallsIcon },
  { id: 'communities', label: 'Communities', Icon: CommunitiesIcon },
  { id: 'saved', label: 'Saved', Icon: SavedIcon },
  { id: 'settings', label: 'Settings', Icon: SettingsIcon },
  { id: 'profile', label: 'Profile', Icon: ProfileIcon, tab: 'profile' },
];

function ChatRailIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

export function DesktopRail({ active, onChange, onOpenBotStudio }: Props) {
  const [toast, setToast] = useState<string | null>(null);

  function click(item: (typeof ITEMS)[number]) {
    if (item.action === 'bots') {
      onOpenBotStudio();
      return;
    }
    if (item.tab) {
      onChange(item.tab);
      return;
    }
    setToast(`${item.label} coming soon`);
    window.setTimeout(() => setToast(null), 2000);
  }

  return (
    <>
      <aside className="desktop-rail" aria-label="Desktop navigation">
        <div className="rail-logo">
          <LogoPlane size={22} />
        </div>
        {ITEMS.map((item) => (
          <button
            key={item.id}
            type="button"
            className={`rail-item${item.tab && active === item.tab ? ' active' : ''}`}
            onClick={() => click(item)}
            title={item.label}
          >
            <item.Icon size={22} />
            <span>{item.label}</span>
          </button>
        ))}
      </aside>
      {toast ? <div className="toast">{toast}</div> : null}
    </>
  );
}