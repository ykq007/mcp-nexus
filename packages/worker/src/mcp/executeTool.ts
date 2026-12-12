import { callTavily } from '../services/tavilyClient.js';
import { braveSearch } from '../services/braveClient.js';
import { withKey, type Pool } from '../services/keyPool.js';
import { ProviderError } from '../services/upstream.js';
import { formatResults } from './braveFormat.js';
import { mergeAndDedupe } from './combinedMerge.js';
import type { ToolCall } from './tools.js';

type ToolResult = { content: { type: 'text'; text: string }[]; isError?: boolean };

function json(value: unknown): ToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(value, null, 2) }] };
}

function failure(text: string): ToolResult {
  return { content: [{ type: 'text', text }], isError: true };
}

function unavailable(error: string): ToolResult {
  return failure(JSON.stringify({ error }));
}

export async function executeTool(pool: Pool, call: ToolCall): Promise<ToolResult> {
  try {
    if (call.provider === 'brave') return await search(pool, call);
    if (call.name === 'tavily_research' && !pool.settings.researchEnabled) {
      return failure('Tavily Research is disabled by the server administrator.');
    }
    const data = await withKey(pool, 'tavily', key => callTavily(key, call, pool.signal), 300_000);
    return data ? json(data) : failure('Error: No Tavily API keys configured. Please add keys in the Admin UI.');
  } catch (err) {
    return failure(err instanceof ProviderError ? `Error: ${err.message}` : 'Error: Unable to complete tool request');
  }
}

async function search(pool: Pool, call: Extract<ToolCall, { provider: 'brave' }>): Promise<ToolResult> {
  const { query, count = 10, offset = 0 } = call.args;
  const tavily = () => withKey(pool, 'tavily', async key => {
    const result = await callTavily(key, {
      name: 'tavily_search', provider: 'tavily', args: { query, max_results: count },
    }, pool.signal);
    return formatResults(result, 'tavily_search');
  });
  const brave = () => withKey(pool, 'brave', async key =>
    formatResults(await braveSearch(key, call, pool.signal), call.name));

  switch (pool.settings.searchSourceMode) {
    case 'tavily_only': {
      const results = await tavily();
      return results ? json(results) : unavailable('No Tavily API keys configured');
    }
    case 'brave_only': {
      const results = await brave();
      return results ? json(results) : unavailable('Brave Search is not configured. Please add a Brave API key.');
    }
    case 'combined': {
      if (offset > 0) {
        const results = await brave();
        return results ? json(results) : unavailable('Brave Search is not configured for pagination.');
      }
      const [t, b] = await Promise.allSettled([tavily(), brave()]);
      const first = t.status === 'fulfilled' ? t.value : null;
      const second = b.status === 'fulfilled' ? b.value : null;
      if (!first && !second) return unavailable('Both Tavily and Brave search failed.');
      return json(mergeAndDedupe({ tavily: first ?? [], brave: second ?? [], count }));
    }
    case 'brave_prefer_tavily_fallback': {
      let primaryError: ProviderError | undefined;
      try {
        const results = await brave();
        if (results) return json(results);
      } catch (error) {
        if (!(error instanceof ProviderError) || error.status === 499) throw error;
        primaryError = error;
      }
      const fallback = await tavily();
      if (fallback) return json(fallback);
      if (primaryError) throw primaryError;
      return unavailable('No API keys configured');
    }
  }
}
