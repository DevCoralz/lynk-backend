import { useEffect, useRef, useState } from 'react';
import { io, type Socket } from 'socket.io-client';
import {
  SOCKET_ORIGIN,
  createConversation,
  deleteMessage as deleteMessageApi,
  getAccessToken,
  getUser,
  listConversations,
  listMessages,
  markRead,
  searchUsers,
  sendCallback,
  sendMessage as postMessage,
  type Conversation,
  type Message,
  type PublicUser,
  type Self,
} from '../api';
import { errorMessage } from '../utils';
import { messageForCode } from '../error-messages';
import { ChatView } from './ChatView';
import { Sidebar } from './Sidebar';

type Props = {
  user: Self;
  onSignOut(): void;
  onOpenBotStudio(): void;
};

function sortConversations(a: Conversation, b: Conversation): number {
  const first = a.last_message ? new Date(a.last_message.created_at).getTime() : 0;
  const second = b.last_message ? new Date(b.last_message.created_at).getTime() : 0;
  return second - first;
}

function appendUnique(list: Message[], message: Message): Message[] {
  if (list.some((item) => item.message_id === message.message_id)) return list;
  return [...list, message];
}

export function ChatApp({ user, onSignOut, onOpenBotStudio }: Props) {
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [loadingChats, setLoadingChats] = useState(true);
  const [activeId, setActiveId] = useState<string | null>(null);
  const [messages, setMessages] = useState<Message[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [typing, setTyping] = useState(false);
  const [typingIn, setTypingIn] = useState<string | null>(null);
  const [peerReadAt, setPeerReadAt] = useState<string | null>(null);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<PublicUser[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [mobileChat, setMobileChat] = useState(false);
  const [toast, setToast] = useState<string | null>(null);

  const socketRef = useRef<Socket | null>(null);
  const activeRef = useRef<string | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const typingTimer = useRef<number | undefined>(undefined);
  const typingClear = useRef<number | undefined>(undefined);
  const started = useRef(false);

  useEffect(() => {
    activeRef.current = activeId;
  }, [activeId]);

  function showToast(text: string) {
    setToast(text);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 4000);
  }

  async function refreshConversations() {
    try {
      setConversations(await listConversations());
    } catch {
      // Keep the current list; the next action will retry.
    }
  }

  async function openConversation(conversation: Conversation) {
    const id = conversation.conversation_id;
    activeRef.current = id;
    setActiveId(id);
    setMessages([]);
    setCursor(null);
    setPeerReadAt(null);
    setTyping(false);
    setLoadingMessages(true);
    setMobileChat(true);
    setConversations((previous) =>
      previous.map((item) => (item.conversation_id === id ? { ...item, unread_count: 0 } : item)),
    );

    try {
      const page = await listMessages(id);
      if (activeRef.current !== id) return;
      // History is newest first; the view wants oldest first.
      setMessages(page.messages.slice().reverse());
      setCursor(page.next_cursor);
      void markRead(id);
    } catch (failure) {
      showToast(errorMessage(failure));
    } finally {
      if (activeRef.current === id) setLoadingMessages(false);
    }

    // "last seen" needs the public profile; the chat list only has activity.
    if (conversation.other_user.lastSeenAt === undefined) {
      getUser(conversation.other_user.id)
        .then((person) => {
          setConversations((previous) =>
            previous.map((item) =>
              item.other_user.id === person.id
                ? { ...item, other_user: { ...item.other_user, lastSeenAt: person.lastSeenAt } }
                : item,
            ),
          );
        })
        .catch(() => undefined);
    }
  }

  // First load: the list, then the newest chat on a wide screen only.
  useEffect(() => {
    if (started.current) return;
    started.current = true;

    let alive = true;
    listConversations()
      .then((conversations) => {
        if (!alive) return;
        setConversations(conversations);
        setLoadingChats(false);
        if (window.innerWidth > 900 && conversations[0]) {
          void openConversation(conversations[0]);
        }
      })
      .catch((failure) => {
        if (!alive) return;
        setLoadingChats(false);
        showToast(errorMessage(failure));
      });

    return () => {
      alive = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Realtime: messages, read markers, typing and presence.
  useEffect(() => {
    const socket = io(SOCKET_ORIGIN, {
      path: '/socket.io',
      auth: (callback) => callback({ token: getAccessToken() ?? '' }),
    });
    socketRef.current = socket;

    // Socket.IO handshake errors arrive as plain strings (not the REST code envelope).
    socket.on('connect_error', (error) => {
      const code =
        error?.message === 'profile_setup_required'
          ? 'PROFILE_SETUP_REQUIRED'
          : error?.message === 'unauthorized'
            ? 'UNAUTHORIZED'
            : error?.message;
      showToast(messageForCode(code));
    });

    function setPresence(event: { user_id: string; last_seen_at: string | null }, online: boolean) {
      setConversations((previous) =>
        previous.map((item) =>
          item.other_user.id === event.user_id
            ? {
                ...item,
                other_user: {
                  ...item.other_user,
                  isOnline: online,
                  lastSeenAt: event.last_seen_at ?? item.other_user.lastSeenAt,
                },
              }
            : item,
        ),
      );
    }

    socket.on('message:new', (message: Message) => {
      const active = activeRef.current === message.conversation_id;
      const mine = message.sender_id === user.id;

      setConversations((previous) => {
        if (!previous.some((item) => item.conversation_id === message.conversation_id)) {
          void refreshConversations();
          return previous;
        }
        return previous
          .map((item) =>
            item.conversation_id === message.conversation_id
              ? {
                  ...item,
                  unread_count:
                    active || mine ? item.unread_count : item.unread_count + 1,
                  last_message: {
                    text: message.text,
                    created_at: message.created_at,
                    sender_id: message.sender_id,
                    deleted: message.deleted,
                  },
                }
              : item,
          )
          .sort(sortConversations);
      });

      if (message.conversation_id === activeRef.current) {
        setMessages((previous) => appendUnique(previous, message));
        if (!mine) void markRead(message.conversation_id);
      }
    });

    socket.on('message:read', (event: { conversation_id: string; reader_id: string; read_at: string }) => {
      if (event.reader_id !== user.id && event.conversation_id === activeRef.current) {
        setPeerReadAt(event.read_at);
      }
    });

    // A bot may edit or recall a message it already sent.
    socket.on('message:updated', (message: Message) => {
      if (message.conversation_id !== activeRef.current) return;
      setMessages((previous) =>
        previous.map((item) =>
          item.message_id === message.message_id ? message : item,
        ),
      );
    });

    socket.on('message:deleted', (event: { conversation_id: string; message_id: string }) => {
      if (event.conversation_id !== activeRef.current) return;
      setMessages((previous) =>
        previous.map((item) =>
          item.message_id === event.message_id
            ? { ...item, deleted: true, text: '', media_id: null, reply_markup: null }
            : item,
        ),
      );
    });

    socket.on('callback:answer', (event: { text: string | null; show_alert: boolean }) => {
      if (event.show_alert && event.text) {
        window.alert(event.text);
        return;
      }
      showToast(event.text ?? 'The bot answered');
    });

    socket.on('typing', (event: { conversation_id: string; user_id: string; is_typing: boolean }) => {
      if (event.user_id === user.id) return;

      if (event.conversation_id === activeRef.current) {
        setTyping(event.is_typing);
        window.clearTimeout(typingClear.current);
        if (event.is_typing) {
          typingClear.current = window.setTimeout(() => setTyping(false), 5000);
        }
      }
      setTypingIn((current) => {
        if (event.is_typing) return event.conversation_id;
        return current === event.conversation_id ? null : current;
      });
    });

    socket.on('user:online', (event: { user_id: string; last_seen_at: string | null }) =>
      setPresence(event, true),
    );
    socket.on('user:offline', (event: { user_id: string; last_seen_at: string | null }) =>
      setPresence(event, false),
    );

    return () => {
      socket.disconnect();
      socketRef.current = null;
      window.clearTimeout(typingClear.current);
      window.clearTimeout(typingTimer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user.id]);

  // People search: local filter is instant, the global lookup waits a moment.
  useEffect(() => {
    const value = query.trim();
    if (value.length < 3) {
      setResults(null);
      setSearching(false);
      return;
    }

    let alive = true;
    setSearching(true);
    const timer = window.setTimeout(() => {
      searchUsers(value)
        .then((people) => {
          if (!alive) return;
          setResults(people);
          setSearching(false);
        })
        .catch(() => {
          if (!alive) return;
          setResults([]);
          setSearching(false);
        });
    }, 300);

    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  function noteTyping() {
    const id = activeRef.current;
    const socket = socketRef.current;
    if (!id || !socket) return;

    socket.emit('typing:start', { conversation_id: id });
    window.clearTimeout(typingTimer.current);
    typingTimer.current = window.setTimeout(() => {
      socket.emit('typing:stop', { conversation_id: id });
    }, 3000);
  }

  async function send(text: string, mediaId?: string) {
    const id = activeRef.current;
    if (!id) return;

    const socket = socketRef.current;
    if (socket) socket.emit('typing:stop', { conversation_id: id });

    // Show the message at once; the server copy replaces this placeholder.
    const temporaryId = `tmp-${Date.now()}`;
    const now = new Date().toISOString();
    const optimistic: Message = {
      message_id: temporaryId,
      conversation_id: id,
      sender_id: user.id,
      text,
      media_id: mediaId ?? null,
      created_at: now,
      deleted: false,
      reply_markup: null,
    };

    setMessages((previous) => [...previous, optimistic]);
    setConversations((previous) =>
      previous
        .map((item) =>
          item.conversation_id === id
            ? {
                ...item,
                last_message: {
                  text,
                  created_at: now,
                  sender_id: user.id,
                  deleted: false,
                },
              }
            : item,
        )
        .sort(sortConversations),
    );

    try {
      const saved = await postMessage(id, { text, media_id: mediaId });
      setMessages((previous) =>
        appendUnique(
          previous.filter((message) => message.message_id !== temporaryId),
          saved,
        ),
      );
    } catch (failure) {
      setMessages((previous) =>
        previous.filter((message) => message.message_id !== temporaryId),
      );
      showToast(errorMessage(failure));
    }
  }

  async function tapCallback(message: Message, data: string) {
    try {
      await sendCallback(message.message_id, data);
    } catch (failure) {
      showToast(errorMessage(failure));
    }
  }

  async function remove(message: Message) {
    try {
      await deleteMessageApi(message.message_id);
      setMessages((previous) =>
        previous.map((item) =>
          item.message_id === message.message_id
            ? { ...item, deleted: true, text: '', media_id: null }
            : item,
        ),
      );
      setConversations((previous) =>
        previous.map((item) =>
          item.last_message?.created_at === message.created_at
            ? { ...item, last_message: { ...item.last_message, deleted: true, text: '' } }
            : item,
        ),
      );
    } catch (failure) {
      showToast(errorMessage(failure));
    }
  }

  async function loadOlder() {
    const id = activeRef.current;
    if (!id || !cursor || loadingOlder) return;

    setLoadingOlder(true);
    try {
      const page = await listMessages(id, cursor);
      if (activeRef.current !== id) return;
      setMessages((previous) => [...page.messages.slice().reverse(), ...previous]);
      setCursor(page.next_cursor);
    } catch (failure) {
      showToast(errorMessage(failure));
    } finally {
      setLoadingOlder(false);
    }
  }

  async function startWith(person: PublicUser) {
    try {
      const conversation = await createConversation(person.id);
      const known = conversations.find(
        (item) => item.conversation_id === conversation.conversation_id,
      );
      const entry: Conversation =
        known ?? {
          conversation_id: conversation.conversation_id,
          other_user: conversation.other_user,
          last_message: null,
          unread_count: 0,
        };

      setConversations((previous) =>
        previous.some((item) => item.conversation_id === entry.conversation_id)
          ? previous
          : [entry, ...previous],
      );
      setQuery('');
      setResults(null);
      await openConversation(entry);
      await refreshConversations();
    } catch (failure) {
      showToast(errorMessage(failure));
    }
  }

  const activeConversation =
    conversations.find((item) => item.conversation_id === activeId) ?? null;

  return (
    <div className={`app${mobileChat && activeId ? ' chat-open' : ''}`}>
      <Sidebar
        user={user}
        conversations={conversations}
        loading={loadingChats}
        activeId={activeId}
        typingIn={typingIn}
        query={query}
        results={results}
        searching={searching}
        onQuery={setQuery}
        onOpen={(conversation) => void openConversation(conversation)}
        onStartWith={(person) => void startWith(person)}
        onSignOut={onSignOut}
        onOpenBotStudio={onOpenBotStudio}
      />

      <ChatView
        conversation={activeConversation}
        me={user}
        messages={messages}
        typing={typing}
        loading={loadingMessages}
        loadingOlder={loadingOlder}
        cursor={cursor}
        peerReadAt={peerReadAt}
        onBack={() => setMobileChat(false)}
        onLoadOlder={() => void loadOlder()}
        onSend={(text, mediaId) => void send(text, mediaId)}
        onTyping={noteTyping}
        onDelete={(message) => void remove(message)}
        onCallback={(message, data) => void tapCallback(message, data)}
        onError={showToast}
      />

      {toast ? <div className="toast">{toast}</div> : null}
    </div>
  );
}
