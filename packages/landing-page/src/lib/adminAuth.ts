import {
  ADMIN_PREFS_KEY,
  AdminApiError,
  createAdminRequest,
  defaultApiBaseUrl,
  loadAdminToken,
  resolveAdminOrigin
} from '@mcp-nexus/admin-ui/browser';

function readPreferences(): Record<string, unknown> {
  try {
    const raw = localStorage.getItem(ADMIN_PREFS_KEY);
    const saved: unknown = raw && JSON.parse(raw);
    if (saved && typeof saved === 'object' && !Array.isArray(saved)) return { ...saved };
  } catch {
    // Corrupt preferences or blocked storage.
  }
  return {};
}

export function loadRememberAdminTokenPreference(): boolean {
  const { rememberAdminToken } = readPreferences();
  if (typeof rememberAdminToken === 'boolean') return rememberAdminToken;
  return Boolean(loadAdminToken({ session: null }));
}

export function persistRememberAdminTokenPreference(remember: boolean): void {
  try {
    const prefs = { ...readPreferences(), rememberAdminToken: remember };
    localStorage.setItem(ADMIN_PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Preferences are optional. Credential storage is checked separately.
  }
}

export async function verifyAdminToken(token: string, signal: AbortSignal): Promise<void> {
  const { apiBaseUrl } = readPreferences();
  const baseUrl = typeof apiBaseUrl === 'string' ? apiBaseUrl : defaultApiBaseUrl();
  const origin = window.location.origin;
  const destination = resolveAdminOrigin(baseUrl, origin);
  if (!destination) throw new Error('Invalid Admin API base URL.');
  if (destination !== origin && !window.confirm(`Send your admin token to ${destination} to sign in?`)) {
    throw new Error('Sign-in cancelled. No token was sent.');
  }
  const request = createAdminRequest({ baseUrl, adminToken: token });
  try {
    const keys = await request('/admin/api/keys', { signal });
    // A successful status alone may just be the SPA fallback or a proxy page.
    if (!Array.isArray(keys)) throw new Error('Unexpected Admin API response. Check your deployment routing.');
  } catch (error) {
    if (error instanceof AdminApiError) {
      if (error.status === 401) throw new Error('Authentication failed. Check ADMIN_API_TOKEN and try again.');
      if (error.status === 404) throw new Error('Admin API not found at /admin/api. Check your deployment routing.');
    }
    throw error;
  }
}
