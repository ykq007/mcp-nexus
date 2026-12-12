import { isCredentialField, isRecord, requestJson } from '../providerHttp.js';
import { TavilyHttpError } from './errors.js';
import type { TavilyCrawlResponse, TavilyMapResponse, TavilySearchResponse } from './types.js';

type Payload = Record<string, unknown>;

function encodedBody(payload: Payload): string {
  const entries = Object.entries(payload).filter(([key]) => !isCredentialField(key));
  return JSON.stringify(Object.fromEntries(entries));
}

function httpError(status: number) {
  // The key pools use these two signals for invalidation and cooldown.
  if (status === 401) return new Error('Invalid API key');
  if (status === 429) return new Error('Usage limit exceeded');
  return new TavilyHttpError(`HTTP ${status}`, { status });
}

function results(body: Payload): unknown[] {
  if (!Array.isArray(body.results)) throw httpError(502);
  return body.results;
}

function optionalText(value: unknown) {
  return typeof value === 'string' ? value : undefined;
}

function searchResults(body: Payload): TavilySearchResponse {
  const images: TavilySearchResponse['images'] = [];
  if (Array.isArray(body.images)) {
    for (const image of body.images) {
      if (typeof image === 'string') images.push(image);
      else if (isRecord(image) && typeof image.url === 'string') {
        images.push({ url: image.url, description: optionalText(image.description) });
      }
    }
  }
  return {
    answer: optionalText(body.answer),
    images,
    results: results(body).filter(isRecord).map(row => ({
      title: optionalText(row.title) ?? '',
      url: optionalText(row.url) ?? '',
      content: optionalText(row.content) ?? '',
      raw_content: optionalText(row.raw_content),
      favicon: optionalText(row.favicon)
    }))
  };
}

export function createTavilyHttpClient(apiKey: string, opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}) {
  const transport = {
    fetchImpl: opts.fetchImpl ?? fetch,
    timeoutMs: opts.timeoutMs && Number.isFinite(opts.timeoutMs) && opts.timeoutMs > 0 ? opts.timeoutMs : 120_000,
    httpError
  };
  const request = (path: string, payload?: Payload) => requestJson(`https://api.tavily.com/${path}`, {
    method: payload ? 'POST' : 'GET',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(payload ? { 'content-type': 'application/json' } : {})
    },
    body: payload ? encodedBody(payload) : undefined
  }, transport);

  return {
    search: (payload: Payload) => request('search', payload).then(searchResults),
    extract: (payload: Payload) => request('extract', payload).then(searchResults),
    async crawl(payload: Payload): Promise<TavilyCrawlResponse> {
      const body = await request('crawl', payload);
      return {
        base_url: optionalText(body.base_url) ?? '',
        results: results(body).filter(isRecord).map(row => ({
          url: optionalText(row.url) ?? '',
          raw_content: optionalText(row.raw_content),
          favicon: optionalText(row.favicon)
        }))
      };
    },
    async map(payload: Payload): Promise<TavilyMapResponse> {
      const body = await request('map', payload);
      return {
        base_url: optionalText(body.base_url) ?? '',
        results: results(body).filter((value): value is string => typeof value === 'string')
      };
    },
    async researchStart(payload: Payload) {
      const body = await request('research', payload);
      return { request_id: optionalText(body.request_id) };
    },
    async researchPoll(requestId: string) {
      const body = await request(`research/${encodeURIComponent(requestId)}`);
      return { status: optionalText(body.status), content: optionalText(body.content) };
    }
  };
}
