import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { CallToolRequestSchema, ListToolsRequestSchema, ErrorCode, McpError } from '@modelcontextprotocol/sdk/types.js';
import { braveToolsV0100 } from '../brave/tools-v0100.js';
import { isTavilyHttpError } from '../tavily/errors.js';
import { formatCrawlResultsV0216, formatMapResultsV0216, formatResearchResultsV0216, formatResultsV0216 } from '../tavily/format-v0216.js';
import { tavilyToolsV0216 } from '../tavily/tools-v0216.js';
import type { TavilyClient, TavilyDefaultParametersProvider } from '../tavily/types.js';
import { braveSearch, type BraveOptions } from './braveSearch.js';
import { requiredText, textResult, toolError } from './toolResults.js';

export type ProxyOptions = {
  serverName: string;
  serverVersion: string;
  tavilyClient: TavilyClient;
  getDefaultParameters?: TavilyDefaultParametersProvider;
  getAuthToken?: (ctx: unknown) => string | undefined;
  getAllowedTools?: (ctx: unknown) => unknown | Promise<unknown>;
  getResearchEnabled?: () => boolean | Promise<boolean>;
};

// A missing restriction is different from an explicit empty list. A damaged
// stored restriction must never grant access, including to the tools/list path.
async function allowedTools(get: ProxyOptions['getAllowedTools'], context: unknown): Promise<ReadonlySet<string> | null> {
  let value: unknown;
  try {
    value = await get?.(context);
  } catch {
    throw new McpError(ErrorCode.InternalError, 'Cannot verify tool permissions.');
  }
  if (value == null) return null;
  if (typeof value === 'string') {
    try {
      value = JSON.parse(value);
    } catch {
      return new Set();
    }
  }
  return new Set(Array.isArray(value) && value.every(v => typeof v === 'string' && v.trim()) ? value : []);
}

function validateCrawlLimits(args: Record<string, unknown>) {
  for (const field of ['max_depth', 'max_breadth', 'limit']) {
    const value = args[field];
    if (value !== undefined && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)) {
      throw new McpError(ErrorCode.InvalidParams, `${field} must be a positive integer.`);
    }
  }
}

export function createProxyServer(options: ProxyOptions & BraveOptions, profile: 'tavily' | 'combined'): Server {
  const { serverName, serverVersion, tavilyClient, getAuthToken, getAllowedTools, getResearchEnabled } = options;
  const server = new Server({ name: serverName, version: serverVersion }, { capabilities: { tools: {} } });
  const tools = profile === 'combined' ? [...tavilyToolsV0216, ...braveToolsV0100] : tavilyToolsV0216;

  server.setRequestHandler(ListToolsRequestSchema, async (_, extra) => {
    const scope = await allowedTools(getAllowedTools, extra);
    const researchEnabled = await getResearchEnabled?.() ?? true;
    return {
      tools: tools.filter(tool =>
        (!scope || scope.has(tool.name)) && (researchEnabled || tool.name !== 'tavily_research')
      )
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request, extra) => {
    const token = getAuthToken?.(extra) ?? extra.authInfo?.token;
    if (!token?.trim()) {
      throw new McpError(ErrorCode.InvalidRequest,
        'Client token is required. Provide Authorization: Bearer <token> (HTTP) or set TAVILY_BRIDGE_MCP_TOKEN (stdio).');
    }
    const { name, arguments: args = {} } = request.params;
    const scope = await allowedTools(getAllowedTools, extra);
    if (scope && !scope.has(name)) {
      throw new McpError(ErrorCode.InvalidRequest, `Tool '${name}' is not allowed for this token.`);
    }

    const defaults = () => options.getDefaultParameters?.(extra) ?? {};
    try {
      switch (name) {
        case 'tavily_search': {
          const query = requiredText(args.query, 'query');
          const params = { ...args, query, ...(args.country ? { topic: 'general' } : {}) };
          const response = await tavilyClient.search(params, { defaults: defaults() });
          return textResult(formatResultsV0216(response));
        }
        case 'tavily_extract': {
          if (!Array.isArray(args.urls) || !args.urls.length) {
            throw new McpError(ErrorCode.InvalidParams, 'urls must be a non-empty array of strings.');
          }
          args.urls.forEach(url => requiredText(url, 'url'));
          return textResult(formatResultsV0216(await tavilyClient.extract(args)));
        }
        case 'tavily_crawl':
          requiredText(args.url, 'url');
          validateCrawlLimits(args);
          return textResult(formatCrawlResultsV0216(await tavilyClient.crawl(args)));
        case 'tavily_map':
          requiredText(args.url, 'url');
          validateCrawlLimits(args);
          return textResult(formatMapResultsV0216(await tavilyClient.map(args)));
        case 'tavily_research': {
          if (!(await getResearchEnabled?.() ?? true)) {
            return toolError('Tavily Research is disabled by the server administrator.');
          }
          const input = requiredText(args.input, 'input');
          const model = args.model;
          if (model !== undefined && model !== 'mini' && model !== 'pro' && model !== 'auto') {
            throw new McpError(ErrorCode.InvalidParams, 'model must be mini, pro or auto.');
          }
          return textResult(formatResearchResultsV0216(await tavilyClient.research({ ...args, input, model })));
        }
        case 'brave_web_search':
        case 'brave_local_search':
          if (profile === 'combined') {
            return await braveSearch(name === 'brave_local_search', args, tavilyClient, defaults(), options, extra);
          }
      }
      throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
    } catch (error) {
      if (error instanceof McpError) throw error;
      if (isTavilyHttpError(error)) return toolError(`Tavily API error: HTTP ${error.status}`);
      if (error instanceof Error && error.message === 'Usage limit exceeded') return toolError(error.message);
      return toolError('The upstream request failed.');
    }
  });

  return server;
}
