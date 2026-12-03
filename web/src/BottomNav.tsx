import { BotIcon, ChannelIcon, ProfileIcon, StatusIcon } from './icons';

export type Tab = 'chats' | 'status' | 'channels' | 'bots' | 'profile';

// Re-export icons under simple names via icons module is fine; define here to avoid churn.
import type { ComponentType } from 'react';

const ITEMS: { id: Tab; label: string; Icon: ComponentType<{ size?: number }> }[] = [
  { id: 'chats', label: 'Chats', Icon: ChatTabIcon },
  { id: 'status', label: 'Status', Icon: StatusIcon },
  { id: 'channels', label: 'Channels', Icon: ChannelIcon },
  { id: 'bots', label: 'Bots', Icon: BotIcon },
  { id: 'profile', label: 'Profile', Icon: ProfileIcon },
];

function ChatTabIcon({ size = 22 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
      <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
    </svg>
  );
}

type Props = { active: Tab; onChange(tab: Tab): void };

export function BottomNav({ active, onChange }: Props) {
  return (
    <nav className="bottom-nav" aria-label="Primary navigation">
      {ITEMS.map(({ id, label, Icon }) => (
        <button
          key={id}
          type="button"
          className={`bottom-nav-item${active === id ? ' active' : ''}`}
          onClick={() => onChange(id)}
          aria-current={active === id ? 'page' : undefined}
        >
          <Icon size={22} />
          <span>{label}</span>
        </button>
      ))}
    </nav>
  );
}