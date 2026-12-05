export type Account = {
  identifier: string;
  username: string;
};

const STORAGE_KEY = "lynk-accounts";

function read(): Account[] {
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    return raw ? (JSON.parse(raw) as Account[]) : [];
  } catch {
    return [];
  }
}

export function findAccount(identifier: string): Account | null {
  return read().find((account) => account.identifier === identifier) ?? null;
}

export function saveAccount(account: Account): void {
  try {
    const others = read().filter((entry) => entry.identifier !== account.identifier);
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify([...others, account]));
  } catch {
    // Signing in still works when storage is unavailable.
  }
}
