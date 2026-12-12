import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_PREFS_KEY, isAdminTokenChange } from '@mcp-nexus/admin-ui/browser';
import { loadRememberAdminTokenPreference, persistRememberAdminTokenPreference, verifyAdminToken } from './adminAuth';
import { buildAdminDashboardUrl, shouldAutoOpenLoginModal } from './adminRouting';

describe('landing → admin handoff', () => {
  const request = vi.fn<typeof fetch>();
  const confirm = vi.fn<(message: string) => boolean>();
  const signal = new AbortController().signal;

  beforeEach(() => {
    const storage = new Map<string, string>();
    const local = {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => storage.set(key, value)
    };
    vi.stubGlobal('localStorage', local);
    vi.stubGlobal('window', { localStorage: local, location: { origin: 'https://console.example' }, confirm });
    vi.stubGlobal('fetch', request);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.resetAllMocks();
  });

  it('allows an authenticated empty key pool and sends the expected request', async () => {
    request.mockResolvedValueOnce(Response.json([]));
    await verifyAdminToken('fixture', signal);
    expect(request).toHaveBeenCalledWith('/admin/api/keys', expect.objectContaining({
      method: 'GET', cache: 'no-store', signal, headers: { authorization: 'Bearer fixture' }
    }));
    expect(confirm).not.toHaveBeenCalled();
  });

  it.each([
    [new Response('<html>landing page</html>', { headers: { 'content-type': 'text/html' } }), /HTML/],
    [new Response('not JSON'), /Invalid JSON/],
    [Response.json({ ok: true }), /Unexpected/],
    [Response.json({}, { status: 401 }), /Authentication failed/],
    [new Response('', { status: 404 }), /not found/]
  ] as const)('rejects a non-key-list response %#', async (response, message) => {
    request.mockResolvedValueOnce(response);
    await expect(verifyAdminToken('fixture', signal)).rejects.toThrow(message);
    expect(localStorage.getItem(ADMIN_PREFS_KEY)).toBeNull();
  });

  it('does not issue a credentialed request when a saved off-origin server is declined', async () => {
    localStorage.setItem(ADMIN_PREFS_KEY, JSON.stringify({ apiBaseUrl: 'https://dev.example/prefix/' }));
    confirm.mockReturnValueOnce(false);
    await expect(verifyAdminToken('fixture', signal)).rejects.toThrow(/cancelled/);
    expect(confirm).toHaveBeenCalledWith(expect.stringContaining('https://dev.example'));
    expect(request).not.toHaveBeenCalled();
  });

  it('uses the same configured server as the console after confirmation', async () => {
    localStorage.setItem(ADMIN_PREFS_KEY, JSON.stringify({ apiBaseUrl: 'http://127.0.0.1:8787/' }));
    confirm.mockReturnValueOnce(true);
    request.mockResolvedValueOnce(Response.json([]));
    await verifyAdminToken('fixture', signal);
    expect(request).toHaveBeenCalledWith('http://127.0.0.1:8787/admin/api/keys', expect.anything());
  });

  it('retains unrelated settings and heals invalid JSON on the next preference write', () => {
    localStorage.setItem(ADMIN_PREFS_KEY, '{');
    expect(loadRememberAdminTokenPreference()).toBe(false);
    persistRememberAdminTokenPreference(true);
    expect(loadRememberAdminTokenPreference()).toBe(true);
    localStorage.setItem(ADMIN_PREFS_KEY, JSON.stringify({ theme: 'dark' }));
    persistRememberAdminTokenPreference(false);
    expect(JSON.parse(localStorage.getItem(ADMIN_PREFS_KEY)!)).toEqual({ theme: 'dark', rememberAdminToken: false });
  });

  it('preserves an allowed deep link and shares the console allowlist', () => {
    expect(buildAdminDashboardUrl('/tokens?setup=1')).toBe('/admin/#/tokens?setup=1');
    expect(buildAdminDashboardUrl('//example.org')).toBe('/admin/#/');
    expect(buildAdminDashboardUrl('/unknown')).toBe('/admin/#/');
    for (const query of ['next=%2Fusage', 'adminLogin=true', 'login=1']) {
      expect(shouldAutoOpenLoginModal(new URLSearchParams(query))).toBe(true);
    }
    expect(shouldAutoOpenLoginModal(new URLSearchParams('login=false'))).toBe(false);
    expect(isAdminTokenChange(null)).toBe(true);
    expect(isAdminTokenChange('unrelated')).toBe(false);
  });
});
