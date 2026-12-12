export const ROUTE_PATHS = {
  overview: '/',
  keys: '/keys',
  tokens: '/tokens',
  usage: '/usage',
  playground: '/playground',
  settings: '/settings'
} as const;

/** Allow-list for safe in-app redirects after landing-page sign-in. */
const NEXT_ALLOWED_PATHS_SET = new Set<string>(Object.values(ROUTE_PATHS));

export function sanitizeNext(rawNext: string | null | undefined): string {
  if (!rawNext) return ROUTE_PATHS.overview;
  // Compare the literal path only. Retain the query verbatim for valid routes.
  const [path] = rawNext.split('?', 1);
  return NEXT_ALLOWED_PATHS_SET.has(path) ? rawNext : ROUTE_PATHS.overview;
}
