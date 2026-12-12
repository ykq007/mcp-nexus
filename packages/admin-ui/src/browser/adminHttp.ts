export function normalizeBaseUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, '');
}

export function defaultApiBaseUrl(): string {
  const raw = import.meta.env.VITE_ADMIN_API_BASE;
  return typeof raw === 'string' ? normalizeBaseUrl(raw) : '';
}

// Empty and root-relative bases use the current origin. Other bases must
// explicitly name an HTTP(S) server, without credentials, a query or a hash.
export function resolveAdminOrigin(raw: string, sameOrigin: string): string | null {
  const value = raw.trim();
  if (!value) return sameOrigin;
  if (/[\\\s?#]/.test(value)) return null;
  if (/^\/(?!\/)/.test(value)) return sameOrigin;
  if (!/^https?:\/\/[^/]/i.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.username || url.password) return null;
    return url.origin;
  } catch {
    return null;
  }
}

export function buildAdminUrl(baseUrl: string, path: string): string {
  if (!path.startsWith('/') || path.startsWith('//')) {
    throw new Error(`path must start with '/': ${path}`);
  }
  return baseUrl + path;
}

export class AdminApiError extends Error {
  readonly status: number;

  constructor(message: string, opts: { status: number }) {
    super(message);
    this.name = 'AdminApiError';
    this.status = opts.status;
  }
}

type RequestOptions = {
  method?: 'GET' | 'POST' | 'PATCH' | 'DELETE';
  body?: string;
  signal?: AbortSignal;
};

function parseAdminResponse(response: Response, text: string): object {
  const { status } = response;
  const contentType = response.headers.get('content-type') ?? '';
  if (/text\/html/i.test(contentType) || /^\s*<(?:!doctype html|html)/i.test(text)) {
    throw new AdminApiError(
      `Server returned an HTML error page (HTTP ${status}). Check the Admin API routing and server logs.`,
      { status }
    );
  }

  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    // Never echo a proxy page, partial JSON, or the raw response into the UI.
  }
  if (response.ok) {
    if (body && typeof body === 'object') return body;
    throw new AdminApiError('Invalid JSON response from Admin API.', { status });
  }

  if (body && typeof body === 'object') {
    if ('error' in body && typeof body.error === 'string') throw new AdminApiError(body.error, { status });
    if ('message' in body && typeof body.message === 'string') throw new AdminApiError(body.message, { status });
  }
  throw new AdminApiError(response.statusText || `HTTP ${status}`, { status });
}

/** Shared transport. The landing bundle never imports the console endpoint table. */
export function createAdminRequest(
  config: { baseUrl: string; adminToken: string },
  opts: { fetchImpl?: typeof fetch; onAuthFailure?: () => void } = {}
) {
  const fetchImpl = opts.fetchImpl ?? fetch;
  const baseUrl = normalizeBaseUrl(config.baseUrl);
  const validBase = resolveAdminOrigin(config.baseUrl, '') !== null;

  return async function requestJson<T = unknown>(
    path: string,
    { method = 'GET', body, signal }: RequestOptions = {}
  ): Promise<T> {
    if (!validBase) throw new AdminApiError('Invalid Admin API base URL.', { status: 0 });
    const url = buildAdminUrl(baseUrl, path);
    let response: Response;
    let text: string;
    try {
      response = await fetchImpl(url, {
        method,
        signal,
        body,
        cache: 'no-store',
        headers: {
          authorization: `Bearer ${config.adminToken}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' })
        }
      });
      text = await response.text();
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new AdminApiError('Network error: could not reach Admin API. Check your connection and Admin API base URL.', { status: 0 });
    }

    signal?.throwIfAborted();
    if (response.status === 401) {
      try {
        opts.onAuthFailure?.();
      } catch {
        // A failed notification must not hide the authentication error.
      }
      throw new AdminApiError('Unauthorized (401): token must match server ADMIN_API_TOKEN', { status: 401 });
    }
    if (response.status === 404) {
      throw new AdminApiError('Not found (404): check Admin API base URL and that /admin/api routes exist', { status: 404 });
    }
    return parseAdminResponse(response, text) as T;
  };
}
