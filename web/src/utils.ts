import { ApiError } from './api';

const PALETTE = [
  'linear-gradient(135deg, #e17076 0%, #c95f6a 100%)',
  'linear-gradient(135deg, #faa774 0%, #e89460 100%)',
  'linear-gradient(135deg, #a695e7 0%, #8f7fd4 100%)',
  'linear-gradient(135deg, #7bc862 0%, #6ab552 100%)',
  'linear-gradient(135deg, #6ec9cb 0%, #5bb8ba 100%)',
  'linear-gradient(135deg, #65aadd 0%, #5299cc 100%)',
  'linear-gradient(135deg, #ee7aae 0%, #d9689c 100%)',
];

const DAY_MS = 86_400_000;

function startOfDay(date: Date): number {
  return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
}

function dayDiff(iso: string): number {
  return Math.round((startOfDay(new Date()) - startOfDay(new Date(iso))) / DAY_MS);
}

export function initials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '?';
  return parts
    .slice(0, 2)
    .map((part) => part.charAt(0).toUpperCase())
    .join('');
}

/** A stable colour per person, like Telegram's avatar palette. */
export function avatarColor(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) >>> 0;
  }
  return PALETTE[hash % PALETTE.length]!;
}

export function formatTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function formatDay(iso: string): string {
  const days = dayDiff(iso);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'long' });
}

export function sameDay(a: string, b: string): boolean {
  return startOfDay(new Date(a)) === startOfDay(new Date(b));
}

export function formatListTime(iso: string): string {
  const days = dayDiff(iso);
  if (days === 0) return formatTime(iso);
  if (days === 1) return 'Yesterday';
  return new Date(iso).toLocaleDateString(undefined, {
    day: '2-digit',
    month: '2-digit',
    year: '2-digit',
  });
}

export function lastSeenText(iso: string | null): string {
  if (!iso) return 'last seen recently';
  const days = dayDiff(iso);
  if (days === 0) return `last seen at ${formatTime(iso)}`;
  if (days === 1) return 'last seen yesterday';
  return `last seen ${new Date(iso).toLocaleDateString(undefined, {
    day: 'numeric',
    month: 'short',
  })}`;
}

export function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function errorMessage(error: unknown): string {
  if (error instanceof ApiError) return error.message;
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong. Please try again.';
}
