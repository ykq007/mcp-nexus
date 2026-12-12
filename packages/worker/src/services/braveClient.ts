import type { ToolCall } from '../mcp/tools.js';
import { requestJson } from './upstream.js';

export function braveSearch(apiKey: string, call: Extract<ToolCall, { provider: 'brave' }>, signal?: AbortSignal) {
  const { name, args } = call;
  const url = new URL('https://api.search.brave.com/res/v1/web/search');
  url.searchParams.set('q', args.query);
  if (args.count !== undefined) url.searchParams.set('count', String(args.count));
  if (name === 'brave_local_search') {
    url.searchParams.set('result_filter', 'locations');
  } else {
    for (const key of ['offset', 'country', 'search_lang', 'ui_lang', 'safesearch', 'freshness',
      'text_decorations', 'spellcheck', 'result_filter']) {
      const value = args[key];
      if (typeof value === 'string' || typeof value === 'boolean' || typeof value === 'number') {
        url.searchParams.set(key, String(value));
      }
    }
  }
  return requestJson('Brave', url.toString(), {
    method: 'GET',
    headers: { Accept: 'application/json', 'X-Subscription-Token': apiKey },
  }, 20_000, signal);
}
