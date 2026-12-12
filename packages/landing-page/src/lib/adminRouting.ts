import { sanitizeNext } from '@mcp-nexus/admin-ui/browser';

export function buildAdminDashboardUrl(next: string | null | undefined): string {
  const safeNext = sanitizeNext(next);
  return `/admin/#${safeNext}`;
}

export function shouldAutoOpenLoginModal(searchParams: URLSearchParams): boolean {
  const login = searchParams.get('login') ?? searchParams.get('adminLogin');
  if (searchParams.has('next')) return true;
  if (login == null) return false;
  if (login === '' || login === '1') return true;
  return login.toLowerCase() === 'true';
}
