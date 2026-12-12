import { ErrorCode, McpError, type CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { isBraveHttpError, isBraveRateGateTimeoutError } from '../brave/errors.js';
import { braveRows, tavilyRows } from '../brave/rows.js';
import type { BraveClient, BraveWebSearchParams, BraveWebSearchResult } from '../brave/types.js';
import type { TavilyClient } from '../tavily/types.js';
import type { SearchSourceMode } from './searchSource.js';
import { requiredText, textResult, toolError } from './toolResults.js';

export type BraveOverflowMode = 'queue' | 'error' | 'fallback_to_tavily';
export type SearchSourceModeProvider = (ctx: unknown) => SearchSourceMode | Promise<SearchSourceMode>;

export type BraveOptions = {
  braveClient?: BraveClient;
  braveOverflow?: BraveOverflowMode;
  braveMaxQueueMs?: number;
  getSearchSourceMode?: SearchSourceModeProvider;
};

type Row = BraveWebSearchResult;
type Search = () => Promise<Row[]>;

function parameters(args: Record<string, unknown>): BraveWebSearchParams {
  const query = requiredText(args.query, 'query');
  const { count, offset } = args;
  if (count !== undefined && (typeof count !== 'number' || !Number.isInteger(count) || count < 1 || count > 20)) {
    throw new McpError(ErrorCode.InvalidParams, 'count must be an integer between 1 and 20.');
  }
  if (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0)) {
    throw new McpError(ErrorCode.InvalidParams, 'offset must be a non-negative integer.');
  }
  return {
    ...args, query,
    ...(count === undefined ? {} : { count }),
    ...(offset === undefined ? {} : { offset })
  };
}

function formatted(rows: Row[]): CallToolResult {
  return textResult(JSON.stringify(rows, null, 2));
}

function merge(tavily: Row[], brave: Row[], count: number): Row[] {
  const seen = new Map<string, Row>();
  for (let i = 0; i < Math.max(tavily.length, brave.length); i++) {
    for (const row of [tavily[i], brave[i]]) {
      if (row?.url && !seen.has(row.url)) seen.set(row.url, row);
      if (seen.size === count) return [...seen.values()];
    }
  }
  return [...seen.values()];
}

async function combined(tavily: Search, brave: Search | undefined, count = 10): Promise<CallToolResult> {
  if (!brave) return formatted(merge(await tavily(), [], count));
  const [first, second] = await Promise.allSettled([tavily(), brave()]);
  if (first.status === 'rejected' && second.status === 'rejected') {
    return toolError('Both Tavily and Brave search failed.');
  }
  return formatted(merge(
    first.status === 'fulfilled' ? first.value : [],
    second.status === 'fulfilled' ? second.value : [],
    count
  ));
}

function isProviderFailure(error: unknown): boolean {
  if (isBraveHttpError(error) || isBraveRateGateTimeoutError(error)) return true;
  if (!(error instanceof Error)) return false;
  return error.message === 'No Brave API keys available' || error.message === 'Invalid API key'
    || /unable to authenticate data|unsupported state/i.test(error.message);
}

export async function braveSearch(
  local: boolean,
  args: Record<string, unknown>,
  tavilyClient: TavilyClient,
  defaults: Record<string, unknown>,
  options: BraveOptions,
  context: unknown
): Promise<CallToolResult> {
  const params = parameters(args);
  const { braveClient, braveOverflow = 'fallback_to_tavily', braveMaxQueueMs = 30_000 } = options;
  const mode = await options.getSearchSourceMode?.(context) ?? 'brave_prefer_tavily_fallback';
  const maxWaitMs = braveOverflow === 'error' ? 1 : braveMaxQueueMs;
  const tavily = async () => tavilyRows(await tavilyClient.search(
    { query: params.query, max_results: params.count }, { defaults }
  ));
  const brave = braveClient && (async () => {
    const result = local
      ? await braveClient.localSearch(params, { defaults, maxWaitMs })
      : await braveClient.webSearch(params, { defaults, maxWaitMs });
    return braveRows(result, local);
  });

  if (mode === 'tavily_only') return formatted(await tavily());
  if (!brave && mode === 'brave_prefer_tavily_fallback') return formatted(await tavily());
  try {
    if (mode === 'combined') {
      // Tavily can't page. Returning its first page again would duplicate results.
      if (!local && (params.offset ?? 0) > 0) {
        return brave ? formatted(await brave()) : toolError('Brave Search is not configured for pagination.');
      }
      return await combined(tavily, brave, params.count);
    }
    if (!brave) {
      return toolError('Brave Search is not configured. Please add a Brave API key or change the search source mode.');
    }
    return formatted(await brave());
  } catch (error) {
    if (!brave) throw error;
    if (mode === 'brave_prefer_tavily_fallback' && braveOverflow === 'fallback_to_tavily' && isProviderFailure(error)) {
      return formatted(await tavily());
    }
    if (isBraveRateGateTimeoutError(error)) return toolError(`Brave API error: request queued too long (maxWaitMs=${error.maxWaitMs})`);
    if (isBraveHttpError(error)) return toolError(`Brave API error: HTTP ${error.status}`);
    if (isProviderFailure(error)) return toolError('Brave API error: No Brave API keys available');
    throw error;
  }
}
