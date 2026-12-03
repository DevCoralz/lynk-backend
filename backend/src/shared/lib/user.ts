export type UserRow = {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  email_verified: boolean;
  role: 'user' | 'admin';
  profile_pic: string | null;
  bio: string | null;
  username: string | null;
  date_of_birth: string | null;
  profile_setup_completed: boolean;
  last_seen_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

/** Columns safe to return about the authenticated user (never password_hash). */
export const SELF_COLUMNS =
  'id, name, email, email_verified, role, profile_pic, bio, username, date_of_birth, ' +
  'profile_setup_completed, is_bot, last_seen_at, created_at, updated_at';

/** Columns safe to expose about anyone else. No email, no date of birth. */
export const PUBLIC_COLUMNS =
  'id, username, name, bio, profile_pic, is_bot, last_seen_at, created_at';

/** Discovery results: the minimum needed to render a person row. */
export const SEARCH_COLUMNS = 'id, username, name, profile_pic, bio, is_bot';

/** Author info attached to conversations and messages. */
export const CHAT_USER_COLUMNS = 'id, username, name, profile_pic, is_bot, last_seen_at';

/** pg hands DATE back as a string (see pool.ts), but guard against a Date anyway. */
function toDateString(value: unknown): string | null {
  if (!value) return null;
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  return String(value);
}

export function serializeSelf(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.email_verified,
    role: row.role,
    profilePic: row.profile_pic ?? null,
    bio: row.bio ?? null,
    username: row.username ?? null,
    dateOfBirth: toDateString(row.date_of_birth),
    profileSetupCompleted: Boolean(row.profile_setup_completed),
    isBot: Boolean(row.is_bot),
    lastSeenAt: row.last_seen_at ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function serializePublic(row: Record<string, unknown>, isOnline = false) {
  return {
    id: row.id,
    username: row.username ?? null,
    name: row.name,
    bio: row.bio ?? null,
    profilePic: row.profile_pic ?? null,
    isBot: Boolean(row.is_bot),
    lastSeenAt: row.last_seen_at ?? null,
    isOnline,
  };
}

export function serializeChatUser(row: Record<string, unknown>, isOnline = false) {
  return {
    id: row.id,
    username: row.username ?? null,
    name: row.name,
    profilePic: row.profile_pic ?? null,
    isBot: Boolean(row.is_bot),
    isOnline,
  };
}
