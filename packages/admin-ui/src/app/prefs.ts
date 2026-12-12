import { readJson, writeJson } from '../lib/storage';
import { ADMIN_PREFS_KEY, loadAdminToken, persistAdminToken } from '../browser/session';
import type { SupportedLocale } from '../i18n';

// Admin console supports light + dark, both first-class. Default: light.
export type Theme = 'light' | 'dark';

export type AdminUiPrefs = {
  apiBaseUrl: string;
  theme: Theme;
  rememberAdminToken: boolean;
  sidebarCollapsed: boolean;
  locale: SupportedLocale;
};

const STORAGE_KEY_V1 = 'mcp-nexus.adminUiPrefs.v1';

export function loadPrefs(defaults: Partial<AdminUiPrefs> = {}): AdminUiPrefs {
  const savedV2 = readJson<Partial<AdminUiPrefs>>(ADMIN_PREFS_KEY) ?? null;
  const savedV1 = savedV2 ? null : (readJson<{ apiBaseUrl?: unknown; adminToken?: unknown }>(STORAGE_KEY_V1) ?? null);

  const apiBaseUrl =
    typeof savedV2?.apiBaseUrl === 'string'
      ? savedV2.apiBaseUrl
      : typeof savedV1?.apiBaseUrl === 'string'
        ? savedV1.apiBaseUrl
        : typeof defaults.apiBaseUrl === 'string'
          ? defaults.apiBaseUrl
          : '';

  const theme: Theme =
    savedV2?.theme === 'light' || savedV2?.theme === 'dark'
      ? savedV2.theme
      : defaults.theme === 'light' || defaults.theme === 'dark'
        ? defaults.theme
        : 'light';

  const rememberAdminToken =
    typeof savedV2?.rememberAdminToken === 'boolean'
      ? savedV2.rememberAdminToken
      : typeof defaults.rememberAdminToken === 'boolean'
        ? defaults.rememberAdminToken
        : false;

  const sidebarCollapsed =
    typeof savedV2?.sidebarCollapsed === 'boolean'
      ? savedV2.sidebarCollapsed
      : typeof defaults.sidebarCollapsed === 'boolean'
        ? defaults.sidebarCollapsed
        : false;

  const locale: SupportedLocale =
    savedV2?.locale === 'en' || savedV2?.locale === 'zh-CN'
      ? savedV2.locale
      : defaults.locale === 'en' || defaults.locale === 'zh-CN'
        ? defaults.locale
        : inferLocale();

  const legacyAdminToken = typeof savedV1?.adminToken === 'string' ? savedV1.adminToken : '';
  if (legacyAdminToken.trim() && !loadAdminToken().trim()) {
    persistAdminToken(legacyAdminToken, rememberAdminToken);
  }

  return { apiBaseUrl, theme, rememberAdminToken, sidebarCollapsed, locale };
}

export function savePrefs(next: AdminUiPrefs): void {
  writeJson(ADMIN_PREFS_KEY, next);
}

function inferLocale(): SupportedLocale {
  if (typeof window === 'undefined') return 'en';
  try {
    const stored = localStorage.getItem('mcp-nexus.locale');
    if (stored === 'zh-CN' || stored === 'en') return stored;
  } catch {
    // Use the browser language when localStorage is disabled.
  }
  const browserLang = window.navigator?.language ?? '';
  if (browserLang.startsWith('zh')) return 'zh-CN';
  return 'en';
}
