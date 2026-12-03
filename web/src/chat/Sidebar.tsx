import { useState } from 'react';
import type { Conversation, PublicUser, Self } from '../api';
import { Avatar } from '../Avatar';
import { CloseIcon, MenuIcon, SearchIcon } from '../icons';
import { formatListTime } from '../utils';

type Props = {
  user: Self;
  conversations: Conversation[];
  loading: boolean;
  activeId: string | null;
  typingIn: string | null;
  query: string;
  results: PublicUser[] | null;
  searching: boolean;
  onQuery(value: string): void;
  onOpen(conversation: Conversation): void;
  onStartWith(person: PublicUser): void;
  onSignOut(): void;
  onOpenBotStudio(): void;
};

/** "You: ..." for the own last message, "This message was deleted" for a deleted one. */
function previewOf(conversation: Conversation, myId: string): string {
  const last = conversation.last_message;
  if (!last) return 'No messages yet';
  if (last.deleted) return 'This message was deleted';
  const prefix = last.sender_id === myId ? 'You: ' : '';
  return `${prefix}${last.text || 'Attachment'}`;
}

export function Sidebar(props: Props) {
  const [menuOpen, setMenuOpen] = useState(false);
  const query = props.query.trim();
  const filtered = query
    ? props.conversations.filter((conversation) =>
        `${conversation.other_user.name} ${conversation.other_user.username ?? ''}`
          .toLowerCase()
          .includes(query.toLowerCase()),
      )
    : props.conversations;

  const showGlobal = query.length >= 3;

  return (
    <aside className="sidebar">
      <header className="sidebar-header">
        <button
          type="button"
          className="icon-btn"
          aria-label="Menu"
          onClick={() => setMenuOpen((open) => !open)}
        >
          <MenuIcon />
        </button>
        <span className="sidebar-title">LynkChat</span>
        <div className="search">
          <SearchIcon size={18} />
          <input
            value={props.query}
            onChange={(event) => props.onQuery(event.target.value)}
            placeholder="Search"
            aria-label="Search chats and people"
          />
          {props.query ? (
            <button
              type="button"
              className="search-clear"
              aria-label="Clear search"
              onClick={() => props.onQuery('')}
            >
              <CloseIcon />
            </button>
          ) : null}
        </div>
      </header>

      <div className="sidebar-scroll">
        {props.loading ? <div className="list-note">Loading chats…</div> : null}

        {!props.loading && filtered.length === 0 && !query ? (
          <div className="list-note">
            No chats yet.
            <br />
            Search for someone to start one.
          </div>
        ) : null}

        {!props.loading && filtered.length === 0 && query && !showGlobal ? (
          <div className="list-note">No chats match that name.</div>
        ) : null}

        {filtered.map((conversation) => {
          const active = conversation.conversation_id === props.activeId;
          const typing = props.typingIn === conversation.conversation_id;
          return (
            <button
              type="button"
              key={conversation.conversation_id}
              className={`conv${active ? ' active' : ''}`}
              onClick={() => props.onOpen(conversation)}
            >
              <Avatar
                name={conversation.other_user.name}
                pic={conversation.other_user.profilePic}
                online={conversation.other_user.isOnline}
              />
              <span className="conv-body">
                <span className="conv-top">
                  <span className="conv-name">{conversation.other_user.name}</span>
                  <span className="conv-time">
                    {conversation.last_message
                      ? formatListTime(conversation.last_message.created_at)
                      : ''}
                  </span>
                </span>
                <span className="conv-bottom">
                  <span className={`conv-sub${typing ? ' typing' : ''}`}>
                    {typing ? 'typing…' : previewOf(conversation, props.user.id)}
                  </span>
                  {conversation.unread_count > 0 ? (
                    <span className="badge">
                      {conversation.unread_count > 99 ? '99+' : conversation.unread_count}
                    </span>
                  ) : null}
                </span>
              </span>
            </button>
          );
        })}

        {showGlobal ? (
          <div className="global">
            <div className="section-title">Global search</div>
            {props.searching ? <div className="list-note">Searching…</div> : null}
            {!props.searching && props.results?.length === 0 ? (
              <div className="list-note">No people found.</div>
            ) : null}
            {props.results?.map((person) => (
              <button
                type="button"
                key={person.id}
                className="conv person"
                onClick={() => props.onStartWith(person)}
              >
                <Avatar name={person.name} size={46} pic={person.profilePic} />
                <span className="conv-body">
                  <span className="conv-top">
                    <span className="conv-name">{person.name}</span>
                    {person.isBot ? <span className="bot-tag">bot</span> : null}
                  </span>
                  <span className="conv-bottom">
                    <span className="conv-sub">@{person.username ?? 'lynk'}</span>
                  </span>
                </span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      <footer className="sidebar-me">
        <button
          type="button"
          className="me-btn"
          onClick={() => setMenuOpen((open) => !open)}
          aria-label="Your account"
        >
          <Avatar name={props.user.name} size={40} pic={props.user.profilePic} />
          <span className="me-text">
            <span className="me-name">{props.user.name}</span>
            <span className="me-username">@{props.user.username}</span>
          </span>
        </button>

        {menuOpen ? (
          <>
            <div className="menu-backdrop" onClick={() => setMenuOpen(false)} />
            <div className="menu">
              <div className="menu-head">
                <div className="menu-name">{props.user.name}</div>
                <div className="menu-line">@{props.user.username}</div>
                <div className="menu-line">{props.user.email}</div>
              </div>
              <button
                type="button"
                className="menu-item"
                onClick={() => {
                  setMenuOpen(false);
                  props.onOpenBotStudio();
                }}
              >
                Bot studio
              </button>
              <button
                type="button"
                className="menu-item danger"
                onClick={() => {
                  setMenuOpen(false);
                  props.onSignOut();
                }}
              >
                Log out
              </button>
            </div>
          </>
        ) : null}
      </footer>
    </aside>
  );
}
