export type UserRow = {
  id: string;
  name: string;
  email: string;
  password_hash: string;
  email_verified: boolean;
  role: 'user' | 'admin';
  profile_pic: string | null;
  bio: string | null;
  created_at: Date;
  updated_at: Date;
};

/** Columns safe to return about the authenticated user (never password_hash). */
export const SELF_COLUMNS =
  'id, name, email, email_verified, role, profile_pic, bio, created_at, updated_at';

/** Columns safe to expose about anyone else. */
export const PUBLIC_COLUMNS = 'id, name, bio, profile_pic, created_at';

export function serializeSelf(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    email: row.email,
    emailVerified: row.email_verified,
    role: row.role,
    profilePic: row.profile_pic ?? null,
    bio: row.bio ?? null,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function serializePublic(row: Record<string, unknown>) {
  return {
    id: row.id,
    name: row.name,
    bio: row.bio ?? null,
    profilePic: row.profile_pic ?? null,
    createdAt: row.created_at,
  };
}
