import { isObject } from '../utils/validation.js';

// Only internally authored messages go back to clients and usage logs.
export class ProviderError extends Error {
  constructor(public readonly status: number, message: string) {
    super(message);
    this.name = 'ProviderError';
  }
}

export async function requestJson(
  provider: 'Tavily' | 'Brave',
  url: string,
  init: RequestInit,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const controller = new AbortController();
  const abort = () => controller.abort();
  if (signal?.aborted) throw new ProviderError(499, 'Request cancelled');
  signal?.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, timeoutMs);
  try {
    const response = await fetch(url, { ...init, redirect: 'manual', signal: controller.signal });
    if (!response.ok) {
      await response.body?.cancel().catch(() => {});
      const message = response.status === 401 || response.status === 403 ? 'Invalid API key'
        : response.status === 429 ? 'Rate limit exceeded'
        : `${provider} request failed (HTTP ${response.status})`;
      throw new ProviderError(response.status, message);
    }
    const text = await response.text();
    if (response.status === 202 && !text.trim()) return { status: 'pending' };
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new ProviderError(502, `Invalid ${provider} response`);
    }
    if (!isObject(data)) throw new ProviderError(502, `Invalid ${provider} response`);
    return data;
  } catch (error) {
    if (error instanceof ProviderError) throw error;
    if (signal?.aborted) throw new ProviderError(499, 'Request cancelled');
    if (controller.signal.aborted) throw new ProviderError(504, `${provider} request timed out`);
    throw new ProviderError(502, `${provider} request failed`);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
