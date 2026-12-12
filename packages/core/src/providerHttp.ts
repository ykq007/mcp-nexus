export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

// Provider authentication always comes from the selected key, never from
// caller-supplied arguments or the default_parameters header.
export function isCredentialField(key: string): boolean {
  return /^(?:api[_-]?key|authorization|x-subscription-token)$/i.test(key);
}

type ProviderRequest = {
  fetchImpl: typeof fetch;
  timeoutMs: number;
  httpError: (status: number, retryAfter?: string | null) => Error;
};

// Bound the full exchange, including consumption of the body. Never follow
// redirects with a provider key or surface raw error pages to MCP clients.
export async function requestJson(
  url: string,
  init: RequestInit,
  { fetchImpl, timeoutMs, httpError }: ProviderRequest
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetchImpl(url, { ...init, signal: controller.signal, redirect: 'error' })
      .catch(() => { throw httpError(controller.signal.aborted ? 504 : 502); });
    if (!response.ok) {
      void response.body?.cancel().catch(() => {});
      throw httpError(response.status, response.headers.get('Retry-After'));
    }
    const body: unknown = await response.json().catch(() => { throw httpError(controller.signal.aborted ? 504 : 502); });
    if (!isRecord(body)) throw httpError(502);
    return body;
  } finally {
    clearTimeout(timeout);
  }
}
