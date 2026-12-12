import type { ToolCall } from '../mcp/tools.js';
import { isNonBlank } from '../utils/validation.js';
import { ProviderError, requestJson } from './upstream.js';

const BASE = 'https://api.tavily.com';
const endpoints = {
  tavily_search: '/search',
  tavily_extract: '/extract',
  tavily_crawl: '/crawl',
  tavily_map: '/map',
  tavily_research: '/research',
};

export async function callTavily(
  apiKey: string,
  { name, args }: Extract<ToolCall, { provider: 'tavily' }>,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  const url = BASE + endpoints[name];
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` };
  const deadline = Date.now() + (args.model === 'mini' ? 300_000 : 900_000);
  const data = await requestJson('Tavily', url, {
    method: 'POST', headers, body: JSON.stringify(args),
  }, 120_000, signal);
  if (name !== 'tavily_research') return data;

  if (!isNonBlank(data.request_id)) throw new ProviderError(502, 'No request_id returned from research endpoint');
  const pollUrl = `${url}/${encodeURIComponent(data.request_id)}`;
  let interval = 2_000;
  // Include the POST and each GET in the deadline. Never poll after expiry.
  while (Date.now() < deadline) {
    await sleep(Math.min(interval, deadline - Date.now()), signal);
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    const poll = await requestJson('Tavily', pollUrl, { method: 'GET', headers }, Math.min(30_000, remaining), signal);
    if (poll.status === 'completed') return { content: poll.content ?? '', sources: poll.sources };
    if (poll.status === 'failed') throw new ProviderError(502, 'Research task failed');
    interval = Math.min(interval * 1.5, 10_000);
  }
  throw new ProviderError(504, 'Research task timed out');
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    function abort() {
      clearTimeout(timer);
      reject(new ProviderError(499, 'Request cancelled'));
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort);
      resolve();
    }, ms);
    if (signal?.aborted) abort();
    else signal?.addEventListener('abort', abort, { once: true });
  });
}
