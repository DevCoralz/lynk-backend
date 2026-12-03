import { systemPool } from './db/pool.js';

async function exists(sql: string, params: unknown[]): Promise<boolean> {
  const { rows } = await systemPool.query(sql, params);
  return rows.length > 0;
}

export async function isContact(ownerId: string, otherId: string): Promise<boolean> {
  if (ownerId === otherId) return false;
  return exists(
    'SELECT 1 FROM contacts WHERE owner_id = $1 AND contact_user_id = $2',
    [ownerId, otherId],
  );
}

export async function isMutualContact(a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  const [ab, ba] = await Promise.all([
    isContact(a, b),
    isContact(b, a),
  ]);
  return ab && ba;
}

export async function isBlockedEither(a: string, b: string): Promise<boolean> {
  if (a === b) return false;
  return exists(
    'SELECT 1 FROM blocks WHERE (blocker_id = $1 AND blocked_id = $2) OR (blocker_id = $2 AND blocked_id = $1)',
    [a, b],
  );
}

type PrivacySetting = 'everyone' | 'contacts' | 'nobody' | 'contacts_except' | 'selected';

async function contactCheck(target: string, viewer: string): Promise<boolean> {
  // Single-directional address-book membership of viewer in target's contacts.
  return isContact(target, viewer);
}

export async function canSeeStatus(
  viewer: string,
  author: string,
  audience: string,
  audienceIds: string[] = [],
): Promise<boolean> {
  if (viewer === author) return true;
  const [blocked, contact] = await Promise.all([
    isBlockedEither(viewer, author),
    contactCheck(author, viewer),
  ]);
  if (blocked) return false;
  switch (audience) {
    case 'everyone':
      return true;
    case 'contacts':
      return contact;
    case 'contacts_except':
      return !audienceIds.includes(viewer);
    case 'selected':
      return audienceIds.includes(viewer);
    case 'nobody':
      return false;
    default:
      return false;
  }
}

export async function canSeeLastSeen(
  viewer: string,
  target: string,
  setting: PrivacySetting,
): Promise<boolean> {
  if (viewer === target) return true;
  const [blocked, contact] = await Promise.all([
    isBlockedEither(viewer, target),
    contactCheck(target, viewer),
  ]);
  if (blocked) return false;
  switch (setting) {
    case 'everyone':
      return true;
    case 'contacts':
      return contact;
    case 'nobody':
      return false;
    default:
      return false;
  }
}

export async function canSeeProfilePhoto(
  viewer: string,
  target: string,
  setting: PrivacySetting,
): Promise<boolean> {
  if (viewer === target) return true;
  const [blocked, contact] = await Promise.all([
    isBlockedEither(viewer, target),
    contactCheck(target, viewer),
  ]);
  if (blocked) return false;
  switch (setting) {
    case 'everyone':
      return true;
    case 'contacts':
      return contact;
    case 'nobody':
      return false;
    default:
      return false;
  }
}

export async function canMessage(
  viewer: string,
  target: string,
  setting: PrivacySetting,
): Promise<boolean> {
  if (viewer === target) return true;
  const blocked = await isBlockedEither(viewer, target);
  if (blocked) return false;
  const contact = await contactCheck(target, viewer);
  switch (setting) {
    case 'everyone':
      return true;
    case 'contacts':
      return contact;
    case 'nobody':
      return false;
    default:
      return false;
  }
}

export async function canAddToGroup(
  actor: string,
  target: string,
  setting: PrivacySetting,
): Promise<boolean> {
  if (actor === target) return true;
  const [blocked, contact] = await Promise.all([
    isBlockedEither(actor, target),
    contactCheck(target, actor),
  ]);
  if (blocked) return false;
  switch (setting) {
    case 'everyone':
      return true;
    case 'contacts':
      return contact;
    case 'nobody':
      return false;
    default:
      return false;
  }
}