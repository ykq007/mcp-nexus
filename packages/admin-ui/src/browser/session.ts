// These persisted keys are a contract between the landing and console bundles.
const SESSION_KEY = 'mcp-nexus.adminUiAdminToken.session.v1';
const LOCAL_KEY = 'mcp-nexus.adminUiAdminToken.local.v1';
export const ADMIN_PREFS_KEY = 'mcp-nexus.adminUiPrefs.v2';

export type StorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Stores = { session?: StorageLike | null; local?: StorageLike | null };

function defaultStorage(name: 'sessionStorage' | 'localStorage'): StorageLike | null {
  try {
    return window[name];
  } catch {
    // Access to the storage object itself can be blocked by browser policy.
    return null;
  }
}

function read(storage: StorageLike | null, key: string): string {
  try {
    return storage?.getItem(key)?.trim() ?? '';
  } catch {
    return '';
  }
}

function remove(storage: StorageLike | null, key: string): void {
  try {
    storage?.removeItem(key);
  } catch {
    // Still try the other store on sign-out.
  }
}

export function loadAdminToken({
  session = defaultStorage('sessionStorage'),
  local = defaultStorage('localStorage')
}: Stores = {}): string {
  return read(session, SESSION_KEY) || read(local, LOCAL_KEY);
}

export function clearAdminToken({
  session = defaultStorage('sessionStorage'),
  local = defaultStorage('localStorage')
}: Stores = {}): void {
  remove(session, SESSION_KEY);
  remove(local, LOCAL_KEY);
}

/** A failed session-only sign-in must never fall back to persistent storage. */
export function persistAdminToken(
  token: string,
  remember: boolean,
  { session = defaultStorage('sessionStorage'), local = defaultStorage('localStorage') }: Stores = {}
): boolean {
  const trimmed = token.trim();
  if (!trimmed) {
    clearAdminToken({ session, local });
    return !loadAdminToken({ session, local });
  }

  const [target, targetKey] = remember ? [local, LOCAL_KEY] : [session, SESSION_KEY];
  const [other, otherKey] = remember ? [session, SESSION_KEY] : [local, LOCAL_KEY];
  if (!target) return false;
  try {
    target.setItem(targetKey, trimmed);
  } catch {
    return false;
  }
  if (read(target, targetKey) !== trimmed) return false;
  remove(other, otherKey);
  if (read(other, otherKey)) {
    remove(target, targetKey);
    return false;
  }
  return true;
}

export function isAdminTokenChange(key: string | null): boolean {
  // Storage.clear() dispatches a storage event with key = null.
  return key === null || key === SESSION_KEY || key === LOCAL_KEY;
}
