import { describe, expect, it } from 'vitest';
import { clearAdminToken, loadAdminToken, persistAdminToken, type StorageLike } from '../browser/session';

function createMemoryStorage(): StorageLike & { _dump: () => Record<string, string> } {
  const map = new Map<string, string>();
  return {
    getItem: (key) => (map.has(key) ? map.get(key)! : null),
    setItem: (key, value) => map.set(key, value),
    removeItem: (key) => map.delete(key),
    _dump: () => Object.fromEntries(map.entries())
  };
}

describe('adminAuth', () => {
  it('stores session-only by default and prefers session on load', () => {
    const session = createMemoryStorage();
    const local = createMemoryStorage();

    persistAdminToken('  abc  ', false, { session, local });
    expect(loadAdminToken({ session, local })).toBe('abc');
    expect(Object.keys(local._dump()).length).toBe(0);
  });

  it('stores persistently when remember=true and clears session', () => {
    const session = createMemoryStorage();
    const local = createMemoryStorage();

    persistAdminToken('abc', false, { session, local });
    persistAdminToken('abc', true, { session, local });

    expect(loadAdminToken({ session, local })).toBe('abc');
    expect(Object.keys(session._dump()).length).toBe(0);
    expect(Object.keys(local._dump()).length).toBe(1);
  });

  it('clears token from both storages', () => {
    const session = createMemoryStorage();
    const local = createMemoryStorage();

    persistAdminToken('abc', true, { session, local });
    clearAdminToken({ session, local });
    expect(loadAdminToken({ session, local })).toBe('');
  });

  it('persistAdminToken with empty token clears both storages', () => {
    const session = createMemoryStorage();
    const local = createMemoryStorage();

    persistAdminToken('abc', false, { session, local });
    persistAdminToken('', false, { session, local });
    expect(loadAdminToken({ session, local })).toBe('');
    expect(Object.keys(session._dump()).length).toBe(0);
    expect(Object.keys(local._dump()).length).toBe(0);
  });
});


describe('admin credential storage policy', () => {
  it('keeps a session token private to its tab even when a different token was remembered', () => {
    const session = createMemoryStorage();
    const local = createMemoryStorage();
    persistAdminToken('tab-session', false, { session, local: null });
    persistAdminToken('other-tab', true, { session: null, local });
    expect(loadAdminToken({ session, local })).toBe('tab-session');
    expect(loadAdminToken({ session: null, local })).toBe('other-tab');
  });

  it('reports blocked storage instead of silently upgrading a session-only login', () => {
    const local = createMemoryStorage();
    const session = { ...createMemoryStorage(), setItem() { throw new Error('denied'); } };
    expect(persistAdminToken('session-only', false, { session, local })).toBe(false);
    expect(local._dump()).toEqual({});
    expect(persistAdminToken('session-only', false, { session: null, local })).toBe(false);
  });

  it('reports a failed removal and never logs in as a different token', () => {
    const session = createMemoryStorage();
    persistAdminToken('previous', false, { session, local: null });
    const locked = { ...session, removeItem() { throw new Error('denied'); } };
    const local = createMemoryStorage();
    expect(persistAdminToken('new', true, { session: locked, local })).toBe(false);
    expect(local._dump()).toEqual({});
  });

  it('still clears the second store if the first is blocked', () => {
    const local = createMemoryStorage();
    persistAdminToken('old', true, { local, session: null });
    const session = { ...createMemoryStorage(), removeItem() { throw new Error('denied'); } };
    clearAdminToken({ session, local });
    expect(local._dump()).toEqual({});
  });
});
