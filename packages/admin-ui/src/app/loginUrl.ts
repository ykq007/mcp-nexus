import { sanitizeNext } from '../browser/routes';

export function buildLandingLoginUrl(next: string | null | undefined): string {
  const safeNext = sanitizeNext(next);
  return `/?login=1&next=${encodeURIComponent(safeNext)}`;
}
