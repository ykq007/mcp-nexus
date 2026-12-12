import type { Env } from '../env.js';
import type { D1Client } from '../db/d1.js';
import { parseSearchSourceMode } from '../mcp/searchSource.js';

export async function getSettings(db: D1Client, env: Env) {
  const values = new Map((await db.getServerSettings()).map(row => [row.key, row.value]));
  return {
    tavilyKeySelectionStrategy: (values.get('tavilyKeySelectionStrategy') || env.TAVILY_KEY_SELECTION_STRATEGY) === 'random'
      ? 'random' as const : 'round_robin' as const,
    searchSourceMode: parseSearchSourceMode(values.get('searchSourceMode') || env.SEARCH_SOURCE_MODE),
    researchEnabled: env.TAVILY_RESEARCH_ENABLED !== 'false' && values.get('researchEnabled') !== 'false',
  };
}

export type Settings = Awaited<ReturnType<typeof getSettings>>;
