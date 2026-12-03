import { messageForCode } from './error-messages';

const API_BASE = ((import.meta.env.VITE_API_URL as string | undefined) ?? '').replace(/\/$/, '');

/** Socket.IO connects to the same origin by default; set VITE_API_URL when separate. */
export const SOCKET_ORIGIN = API_BASE || undefined;

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(message: string, status: number, code = 'ERROR') {
    super(message);
    this.name = 'ApiError';
    this.status = status;
    this.code = code;
  }
}

// Socket.IO acks use the same code-only envelope as REST: { ok, error: { code } }.
export type SocketAck<T = Record<string, unknown>> =
  | ({ ok: true } & T)
  | { ok: false; error: { code: string } };

export function socketAckMessage(ack: { ok: false; error?: { code?: string } } | null | undefined): string {
  return messageForCode(ack?.error?.code);
}

export type Tokens = {
  accessToken: string;
  refreshToken: string;
};

export type Self = {
  id: string;
  name: string;
  email: string;
  emailVerified: boolean;
  role: 'user' | 'admin';
  profilePic: string | null;
  bio: string | null;
  username: string | null;
  dateOfBirth: string | null;
  profileSetupCompleted: boolean;
  isBot: boolean;
  lastSeenAt: string | null;
  createdAt: string;
  updatedAt: string;
};

export type PublicUser = {
  id: string;
  username: string | null;
  name: string;
  bio: string | null;
  profilePic: string | null;
  isBot: boolean;
  lastSeenAt: string | null;
  isOnline: boolean;
  blocked?: boolean;
};

export type ChatUser = {
  id: string;
  username: string | null;
  name: string;
  profilePic: string | null;
  isBot: boolean;
  isOnline: boolean;
  /** Filled in from the public profile when a chat is opened. */
  lastSeenAt?: string | null;
};

export type InlineButton = { text: string; url?: string; callback_data?: string };
export type InlineKeyboard = { inline_keyboard: InlineButton[][] };

export type Message = {
  message_id: string;
  conversation_id: string;
  sender_id: string;
  text: string;
  media_id: string | null;
  created_at: string;
  deleted: boolean;
  reply_markup: InlineKeyboard | null;
};

export type BotCommand = { command: string; description: string };

export type Bot = {
  id: string;
  userId: string;
  username: string;
  name: string;
  description: string | null;
  isBot: true;
  webhookUrl: string | null;
  hasWebhookSecret: boolean;
  commands: BotCommand[];
  pendingUpdates: number;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
};

export type Conversation = {
  conversation_id: string;
  other_user: ChatUser;
  last_message: {
    text: string;
    created_at: string;
    sender_id: string;
    deleted: boolean;
  } | null;
  unread_count: number;
};

export type MessagePage = {
  messages: Message[];
  next_cursor: string | null;
  has_more: boolean;
};

let accessToken: string | null = null;
let refreshing: Promise<boolean> | null = null;

export function getAccessToken(): string | null {
  return accessToken;
}

export function getRefreshToken(): string | null {
  return null;
}

export function storeTokens(tokens: Tokens): void {
  accessToken = tokens.accessToken;
}

export function forgetSession(): void {
  accessToken = null;
}

export function hasStoredSession(): boolean {
  return true;
}

/** Rotates the refresh token once; concurrent 401s share the same attempt. */
export async function refreshSession(): Promise<boolean> {
  if (refreshing) return refreshing;

  refreshing = (async () => {
    try {
      const response = await fetch(`${API_BASE}/api/v1/auth/refresh`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ deviceInfo: 'web' }),
      });
      if (!response.ok) {
        forgetSession();
        return false;
      }
      const payload = (await response.json()) as { tokens: Tokens };
      storeTokens(payload.tokens);
      return true;
    } catch {
      return false;
    } finally {
      refreshing = null;
    }
  })();

  return refreshing;
}

type RequestOptions = {
  method?: string;
  body?: unknown;
  auth?: boolean;
};

async function perform(path: string, options: RequestOptions, token: string | null): Promise<Response> {
  const headers: Record<string, string> = {};
  if (token) headers.authorization = `Bearer ${token}`;

  let body: BodyInit | undefined;
  if (options.body instanceof FormData) {
    body = options.body;
  } else if (options.body !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(options.body);
  }

  const response = await fetch(`${API_BASE}${path}`, {
    method: options.method ?? 'GET',
    headers,
    body,
    credentials: 'include',
  });

  // One retry after refreshing; 401 means the request never ran.
  if (response.status === 401 && options.auth !== false && (await refreshSession())) {
    return perform(path, options, accessToken);
  }

  return response;
}

async function toError(response: Response): Promise<ApiError> {
  const payload = (await response.json().catch(() => null)) as
    | { error?: { code?: string; message?: string } }
    | null;
  const code = payload?.error?.code ?? 'ERROR';
  return new ApiError(
    payload?.error?.message ?? messageForCode(code),
    response.status,
    code,
  );
}

/** Authenticated fetch; resolves 204 and JSON bodies, throws ApiError otherwise. */
export async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const response = await perform(path, options, options.auth === false ? null : accessToken);
  if (!response.ok) throw await toError(response);
  if (response.status === 204) return undefined as T;
  const type = response.headers.get('content-type') ?? '';
  if (type.includes('application/json')) return (await response.json()) as T;
  return (await response.text()) as unknown as T;
}

/** Raw response, used for media bytes. */
export async function raw(path: string, options: RequestOptions = {}): Promise<Response> {
  return perform(path, options, options.auth === false ? null : accessToken);
}

export type AuthResult = {
  user: Self;
  tokens: Tokens;
  requiresEmailVerification: boolean;
};

export async function login(email: string, password: string): Promise<Self> {
  const result = await request<AuthResult>('/api/v1/auth/login', {
    method: 'POST',
    body: { email, password, deviceInfo: 'web' },
    auth: false,
  });
  storeTokens(result.tokens);
  return result.user;
}

export async function register(name: string, email: string, password: string): Promise<Self> {
  const result = await request<AuthResult>('/api/v1/auth/register', {
    method: 'POST',
    body: { name, email, password, deviceInfo: 'web' },
    auth: false,
  });
  storeTokens(result.tokens);
  return result.user;
}

export type AuthStartResult = { challenge_id: string; expires_in: number };
export type AuthVerifyResult =
  | { status: 'authenticated'; user: Self; tokens: Tokens }
  | { status: 'password_required'; ticket: string }
  | { status: 'new_account'; ticket: string };

export async function startAuth(identifier: string, type?: 'email' | 'phone'): Promise<AuthStartResult> {
  const result = await request<AuthStartResult>('/api/v1/auth/start', {
    method: 'POST',
    body: { identifier, type },
    auth: false,
  });
  return result;
}

export async function verifyAuth(challengeId: string, code: string): Promise<AuthVerifyResult> {
  const result = await request<AuthVerifyResult>('/api/v1/auth/verify', {
    method: 'POST',
    body: { challenge_id: challengeId, code },
    auth: false,
  });
  if (result.status === 'authenticated') storeTokens(result.tokens);
  return result;
}

export async function completeAuth(
  ticket: string,
  password?: string,
  name?: string,
): Promise<Self> {
  const result = await request<{ user: Self; tokens: Tokens }>('/api/v1/auth/complete', {
    method: 'POST',
    body: { ticket, password, name },
    auth: false,
  });
  storeTokens(result.tokens);
  return result.user;
}

export async function forgotPassword(email: string): Promise<void> {
  await request('/api/v1/auth/forgot-password', {
    method: 'POST',
    body: { email },
    auth: false,
  });
}

export async function verifyEmail(email: string, code: string): Promise<Self> {
  const result = await request<{ user: Self }>('/api/v1/auth/verify-email', {
    method: 'POST',
    body: { email, code },
    auth: false,
  });
  return result.user;
}

export async function resendVerification(email: string): Promise<void> {
  await request('/api/v1/auth/resend-verification', {
    method: 'POST',
    body: { email },
    auth: false,
  });
}

export async function currentUser(): Promise<Self> {
  const result = await request<{ user: Self }>('/api/v1/auth/me');
  return result.user;
}

export async function logout(): Promise<void> {
  try {
    await request('/api/v1/auth/logout', {
      method: 'POST',
      auth: false,
    });
  } catch {
    // The local session is dropped either way.
  } finally {
    forgetSession();
  }
}

export type SetupPayload = {
  username: string;
  name: string;
  dateOfBirth: string;
  bio?: string | null;
  profilePic?: string | null;
};

export async function setupProfile(payload: SetupPayload): Promise<Self> {
  const result = await request<{ user: Self }>('/api/v1/users/me/setup', {
    method: 'PATCH',
    body: payload,
  });
  return result.user;
}

export async function skipProfileSetup(): Promise<Self> {
  const result = await request<{ user: Self }>('/api/v1/users/me/skip-setup', {
    method: 'POST',
  });
  return result.user;
}

export async function checkUsername(username: string): Promise<{ available: boolean }> {
  return request<{ username: string; available: boolean }>('/api/v1/users/me/check-username', {
    method: 'POST',
    body: { username },
  });
}

export async function getUser(id: string): Promise<PublicUser> {
  const result = await request<{ user: PublicUser }>(`/api/v1/users/${id}`);
  return result.user;
}

export async function searchUsers(query: string): Promise<PublicUser[]> {
  const result = await request<{ results: PublicUser[] }>(
    `/api/v1/users/search?q=${encodeURIComponent(query)}`,
  );
  return result.results;
}

export async function listConversations(): Promise<Conversation[]> {
  const result = await request<{ conversations: Conversation[] }>('/api/v1/conversations');
  return result.conversations;
}

export async function createConversation(
  otherUserId: string,
): Promise<{ conversation_id: string; other_user: ChatUser }> {
  const result = await request<{
    conversation: { conversation_id: string; other_user: ChatUser };
  }>('/api/v1/conversations', { method: 'POST', body: { other_user_id: otherUserId } });
  return result.conversation;
}

export async function listMessages(conversationId: string, cursor?: string): Promise<MessagePage> {
  const suffix = cursor ? `?cursor=${encodeURIComponent(cursor)}&limit=50` : '?limit=50';
  return request<MessagePage>(`/api/v1/conversations/${conversationId}/messages${suffix}`);
}

export async function sendMessage(
  conversationId: string,
  body: { text?: string; media_id?: string },
): Promise<Message> {
  const result = await request<{ message: Message }>(
    `/api/v1/conversations/${conversationId}/messages`,
    { method: 'POST', body },
  );
  return result.message;
}

export async function markRead(conversationId: string): Promise<void> {
  await request(`/api/v1/conversations/${conversationId}/read`, { method: 'PATCH', body: {} });
}

export async function deleteMessage(messageId: string): Promise<void> {
  await request(`/api/v1/messages/${messageId}`, { method: 'DELETE' });
}

/** Delivers an inline button tap to the bot that sent the message. */
export async function sendCallback(messageId: string, data: string): Promise<void> {
  await request(`/api/v1/messages/${messageId}/callback`, {
    method: 'POST',
    body: { data },
  });
}

export async function listBots(): Promise<Bot[]> {
  const result = await request<{ bots: Bot[] }>('/api/v1/bots');
  return result.bots;
}

export async function createBot(input: {
  username: string;
  name: string;
  description?: string | null;
}): Promise<{ bot: Bot; token: string }> {
  return request<{ bot: Bot; token: string }>('/api/v1/bots', {
    method: 'POST',
    body: input,
  });
}

export async function updateBot(
  botId: string,
  patch: { name?: string; description?: string | null; webhookUrl?: string | null },
): Promise<Bot> {
  const result = await request<{ bot: Bot }>(`/api/v1/bots/${botId}`, {
    method: 'PATCH',
    body: patch,
  });
  return result.bot;
}

export async function rotateBotToken(botId: string): Promise<string> {
  const result = await request<{ token: string }>(`/api/v1/bots/${botId}/rotate-token`, {
    method: 'POST',
    body: {},
  });
  return result.token;
}

export async function deleteBot(botId: string): Promise<void> {
  await request(`/api/v1/bots/${botId}`, { method: 'DELETE' });
}

export async function clearBotUpdates(botId: string): Promise<void> {
  await request(`/api/v1/bots/${botId}/clear-updates`, { method: 'POST', body: {} });
}

export type UploadedMedia = {
  media_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
  kind: 'image' | 'video' | 'audio' | 'document';
};

export async function uploadMedia(file: File): Promise<UploadedMedia> {
  const form = new FormData();
  form.append('file', file);
  const result = await request<{ media: UploadedMedia }>('/api/v1/media/upload', {
    method: 'POST',
    body: form,
  });
  return result.media;
}

export type StatusUpdate = {
  id: string;
  author_id: string;
  type: 'text' | 'image' | 'video' | 'voice';
  text: string | null;
  media_id: string | null;
  bg_color: string | null;
  audience: 'contacts' | 'contacts_except' | 'selected';
  audience_ids: string[];
  expires_at: string;
  created_at: string;
  username?: string | null;
  name?: string | null;
  profile_pic?: string | null;
};

export type Channel = {
  id: string;
  owner_id: string;
  name: string;
  username: string | null;
  description: string | null;
  avatar_url: string | null;
  is_public: boolean;
  created_at: string;
  updated_at: string;
  follower_count?: number;
  following?: boolean;
};

export type UserSettings = {
  user_id: string;
  last_seen_visibility: 'everyone' | 'contacts' | 'nobody';
  profile_photo_visibility: 'everyone' | 'contacts' | 'nobody';
  status_visibility: 'contacts' | 'contacts_except' | 'selected' | 'nobody';
  read_receipts: boolean;
  group_add_permission: 'everyone' | 'contacts' | 'nobody';
  updated_at: string;
};

export type MediaBlob = { url: string; mime: string; name: string; size: number };

const mediaCache = new Map<string, Promise<MediaBlob>>();

/** Downloads the bytes once and caches an object URL for this page load. */
export function media(mediaId: string): Promise<MediaBlob> {
  const cached = mediaCache.get(mediaId);
  if (cached) return cached;

  const pending = (async () => {
    const response = await raw(`/api/v1/media/${mediaId}`);
    if (!response.ok) throw await toError(response);
    const blob = await response.blob();
    const disposition = response.headers.get('content-disposition') ?? '';
    const name = /filename="([^"]+)"/.exec(disposition)?.[1] ?? 'attachment';
    return {
      url: URL.createObjectURL(blob),
      mime: response.headers.get('content-type') ?? blob.type,
      name,
      size: blob.size,
    };
  })();

  mediaCache.set(mediaId, pending);
  pending.catch(() => mediaCache.delete(mediaId));
  return pending;
}

export async function listStatuses(): Promise<StatusUpdate[]> {
  const result = await request<{ statuses: StatusUpdate[] }>('/api/v1/status');
  return result.statuses;
}

export async function myStatuses(): Promise<StatusUpdate[]> {
  const result = await request<{ statuses: StatusUpdate[] }>('/api/v1/status/me');
  return result.statuses;
}

export async function createStatus(payload: {
  type: 'text' | 'image' | 'video' | 'voice';
  text?: string;
  media_id?: string;
  bg_color?: string;
  audience?: 'contacts' | 'contacts_except' | 'selected';
  audience_ids?: string[];
  expires_in_hours?: number;
}): Promise<StatusUpdate> {
  const result = await request<{ status: StatusUpdate }>('/api/v1/status', {
    method: 'POST',
    body: payload,
  });
  return result.status;
}

export async function deleteStatus(id: string): Promise<void> {
  await request(`/api/v1/status/${id}`, { method: 'DELETE' });
}

export async function listChannels(q?: string, mine?: boolean): Promise<Channel[]> {
  const params = new URLSearchParams();
  if (q) params.set('q', q);
  if (mine) params.set('mine', 'true');
  const suffix = params.toString() ? `?${params.toString()}` : '';
  const result = await request<{ channels: Channel[] }>(`/api/v1/channels${suffix}`);
  return result.channels;
}

export async function getChannel(id: string): Promise<Channel> {
  const result = await request<{ channel: Channel }>(`/api/v1/channels/${id}`);
  return result.channel;
}

export async function createChannel(payload: {
  name: string;
  username?: string;
  description?: string;
  is_public?: boolean;
}): Promise<Channel> {
  const result = await request<{ channel: Channel }>('/api/v1/channels', {
    method: 'POST',
    body: payload,
  });
  return result.channel;
}

export async function followChannel(id: string): Promise<void> {
  await request(`/api/v1/channels/${id}/follow`, { method: 'POST', body: {} });
}

export async function unfollowChannel(id: string): Promise<void> {
  await request(`/api/v1/channels/${id}/follow`, { method: 'DELETE' });
}

export async function listChannelPosts(id: string): Promise<unknown[]> {
  const result = await request<{ posts: unknown[] }>(`/api/v1/channels/${id}/posts`);
  return result.posts;
}

export async function getUserSettings(): Promise<UserSettings> {
  const result = await request<{ settings: UserSettings }>('/api/v1/settings');
  return result.settings;
}

export async function updateUserSettings(patch: Partial<UserSettings>): Promise<UserSettings> {
  const result = await request<{ settings: UserSettings }>('/api/v1/settings', {
    method: 'PATCH',
    body: patch,
  });
  return result.settings;
}
