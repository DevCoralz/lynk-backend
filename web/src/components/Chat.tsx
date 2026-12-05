import type { User } from "../lib/api";

type Props = {
  user: User;
  onLogout: () => void;
};

export default function Chat({ user, onLogout }: Props) {
  const handle = user.username ? `@${user.username}` : user.name;

  return (
    <>
      <header className="chat-bar">
        <div className="chat-brand">
          <span className="lynk">Lynk</span>
          <span className="chat">Chat</span>
          <span className="chat-handle">{handle}</span>
        </div>
        <button type="button" className="chat-logout" onClick={onLogout}>
          Log out
        </button>
      </header>

      <div className="chat-empty">
        <svg className="chat-empty-art" viewBox="0 0 96 96" aria-hidden="true">
          <path
            d="M10 30c0-11 9-20 20-20h36c11 0 20 9 20 20v20c0 11-9 20-20 20H40L24 84l3-14h-3c-11 0-20-9-20-20V30z"
            fill="#eef6fe"
          />
          <path
            d="M30 34h36M30 46h26"
            stroke="#0b8ff0"
            strokeWidth="5"
            strokeLinecap="round"
          />
        </svg>
        <p className="chat-empty-title">No chats yet</p>
        <p className="chat-empty-text">
          Once you start a conversation it will show up here.
        </p>
      </div>
    </>
  );
}
