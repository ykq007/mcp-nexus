import { isCredentialField, requestJson } from '../providerHttp.js';
import { BraveHttpError } from './errors.js';
import type { BraveClient } from './types.js';
import type { QueuedRateGate } from './rateGate.js';

export function createBraveHttpClient(opts: {
  apiKey: string;
  gate: QueuedRateGate;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): BraveClient {
  const transport = {
    fetchImpl: opts.fetchImpl ?? fetch,
    timeoutMs: typeof opts.timeoutMs === 'number' && Number.isFinite(opts.timeoutMs)
      ? Math.max(1, Math.floor(opts.timeoutMs)) : 20_000,
    httpError
  };
  const webSearch: BraveClient['webSearch'] = async (params, callOpts) => {
    const url = buildWebSearchUrl({ ...callOpts?.defaults, ...params });
    return opts.gate.run(() => requestJson(url, {
      method: 'GET',
      headers: { accept: 'application/json', 'X-Subscription-Token': opts.apiKey }
    }, transport), { maxWaitMs: callOpts?.maxWaitMs });
  };

  // The local tool uses the web endpoint on plans that lack a local endpoint.
  return { webSearch, localSearch: webSearch };
}

function buildWebSearchUrl(params: Record<string, unknown>): string {
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.searchParams.set('q', typeof params.query === 'string' ? params.query : '');
  url.searchParams.set('count', String(clampInt(params.count, 10, 1, 20)));
  url.searchParams.set('offset', String(clampInt(params.offset, 0, 0, 9)));

  for (const [key, value] of Object.entries(params)) {
    if (key === 'query' || key === 'q' || key === 'count' || key === 'offset' || isCredentialField(key)) continue;
    const values = Array.isArray(value) ? value : [value];
    const parts = values.filter(v => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean')
      .map(String).filter(s => s.trim());
    if (parts.length) url.searchParams.set(key, parts.join(','));
  }
  return url.toString();
}

function httpError(status: number, retryAfter?: string | null): Error {
  if (status === 401 || status === 403) return new Error('Invalid API key');
  if (status === 429) {
    const seconds = Number(retryAfter);
    const retryAfterMs = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds * 1000) : undefined;
    return new BraveHttpError('Rate limit exceeded', { status, retryAfterMs });
  }
  return new BraveHttpError(`HTTP ${status}`, { status });
}

function clampInt(value: unknown, fallback: number, min: number, max: number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}
