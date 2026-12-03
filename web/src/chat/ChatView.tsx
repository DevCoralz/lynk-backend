import { Fragment, useEffect, useRef } from 'react';
import type { Conversation, Message, Self } from '../api';
import { Avatar } from '../Avatar';
import { BackIcon, LogoPlane } from '../icons';
import { formatDay, lastSeenText, sameDay } from '../utils';
import { Bubble } from './Bubble';
import { Composer } from './Composer';

type Props = {
  conversation: Conversation | null;
  me: Self;
  messages: Message[];
  typing: boolean;
  loading: boolean;
  loadingOlder: boolean;
  cursor: string | null;
  peerReadAt: string | null;
  onBack(): void;
  onLoadOlder(): void;
  onSend(text: string, mediaId?: string): void;
  onTyping(): void;
  onDelete(message: Message): void;
  onCallback(message: Message, data: string): void;
  onError(message: string): void;
};

const GROUP_WINDOW_MS = 2 * 60 * 1000;

export function ChatView({
  conversation,
  me,
  messages,
  typing,
  loading,
  loadingOlder,
  cursor,
  peerReadAt,
  onBack,
  onLoadOlder,
  onSend,
  onTyping,
  onDelete,
  onCallback,
  onError,
}: Props) {
  const listRef = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const conversationId = conversation?.conversation_id ?? null;

  // New messages jump to the bottom unless the reader scrolled up.
  useEffect(() => {
    const element = listRef.current;
    if (!element || !stick.current) return;
    element.scrollTop = element.scrollHeight;
  }, [messages, conversationId]);

  useEffect(() => {
    stick.current = true;
    const element = listRef.current;
    if (!element) return;
    element.scrollTop = element.scrollHeight;
  }, [conversationId]);

  function onScroll() {
    const element = listRef.current;
    if (!element) return;
    stick.current = element.scrollHeight - element.scrollTop - element.clientHeight < 160;
    if (element.scrollTop < 80 && cursor && !loadingOlder) onLoadOlder();
  }

  if (!conversation) {
    return (
      <section className="chat">
        <div className="chat-empty">
          <div className="chat-empty-logo">
            <LogoPlane size={48} />
          </div>
          <p>Select a chat to start messaging</p>
        </div>
      </section>
    );
  }

  const other = conversation.other_user;
  const status = typing
    ? 'typing…'
    : other.isBot
      ? `@${other.username} · bot`
      : other.isOnline
        ? 'online'
        : lastSeenText(other.lastSeenAt ?? null);

  return (
    <section className="chat">
      <header className="chat-header">
        <button type="button" className="icon-btn chat-back" onClick={onBack} aria-label="Back">
          <BackIcon />
        </button>
        <Avatar name={other.name} size={40} pic={other.profilePic} online={other.isOnline} />
        <div className="chat-title">
          <div className="chat-name">{other.name}</div>
          <div className={`chat-status${typing || other.isOnline ? ' live' : ''}`}>{status}</div>
        </div>
      </header>

      <div className="messages" ref={listRef} onScroll={onScroll}>
        {loadingOlder ? <div className="older">Loading older messages…</div> : null}
        {loading && messages.length === 0 ? <div className="older">Loading messages…</div> : null}
        {!loading && messages.length === 0 ? (
          <div className="chat-empty-note">No messages yet. Say hi!</div>
        ) : null}

        {messages.map((message, index) => {
          const previous = messages[index - 1];
          const next = messages[index + 1];
          const newDay = !previous || !sameDay(previous.created_at, message.created_at);
          const mine = message.sender_id === me.id;
          const nextGap = next
            ? new Date(next.created_at).getTime() - new Date(message.created_at).getTime()
            : 0;
          const last =
            !next ||
            next.sender_id !== message.sender_id ||
            !sameDay(next.created_at, message.created_at) ||
            nextGap > GROUP_WINDOW_MS;
          const read =
            mine && peerReadAt
              ? new Date(message.created_at).getTime() <= new Date(peerReadAt).getTime()
              : false;

          return (
            <Fragment key={message.message_id}>
              {newDay ? (
                <div className="day">
                  <span>{formatDay(message.created_at)}</span>
                </div>
              ) : null}
              <Bubble
                message={message}
                mine={mine}
                read={read}
                last={last}
                onDelete={mine ? () => onDelete(message) : undefined}
                onCallback={onCallback}
              />
            </Fragment>
          );
        })}
      </div>

      <Composer disabled={false} onSend={onSend} onTyping={onTyping} onError={onError} />
    </section>
  );
}
