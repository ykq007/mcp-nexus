import { isNonBlank, isObject } from '../utils/validation.js';

const tools = [
  {
    name: 'tavily_search',
    description: 'Search the web for current information on any topic. Use for news, facts, or data beyond your knowledge cutoff. Returns snippets and source URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        search_depth: { type: 'string', enum: ['basic', 'advanced', 'fast', 'ultra-fast'], default: 'basic', description: "The depth of the search. 'basic' for generic results, 'advanced' for more thorough search, 'fast' for optimized low latency with high relevance, 'ultra-fast' for prioritizing latency above all else" },
        max_results: { type: 'number', default: 10, minimum: 5, maximum: 20, description: 'The maximum number of search results to return' },
        include_images: { type: 'boolean', default: false, description: 'Include a list of query-related images in the response' },
        include_raw_content: { type: 'boolean', default: false, description: 'Include the cleaned and parsed HTML content of each search result' },
        topic: { type: 'string', enum: ['general'], default: 'general', description: 'The category of the search' },
        include_domains: { type: 'array', items: { type: 'string' }, description: 'A list of domains to specifically include in the search results' },
        exclude_domains: { type: 'array', items: { type: 'string' }, description: 'List of domains to specifically exclude' },
        time_range: { type: 'string', enum: ['day', 'week', 'month', 'year'], description: 'The time range back from the current date to include in the search results' },
        country: { type: 'string', description: 'Boost search results from a specific country' },
        include_image_descriptions: { type: 'boolean', default: false, description: 'Include a list of query-related images and their descriptions in the response' },
        include_favicon: { type: 'boolean', default: false, description: 'Whether to include the favicon URL for each result' },
      },
      required: ['query'],
    },
  },
  {
    name: 'tavily_extract',
    description: 'Extract content from URLs. Returns raw page content in markdown or text format.',
    inputSchema: {
      type: 'object',
      properties: {
        urls: { type: 'array', items: { type: 'string' }, description: 'List of URLs to extract content from' },
        extract_depth: { type: 'string', enum: ['basic', 'advanced'], default: 'basic', description: "Use 'advanced' for LinkedIn, protected sites, or tables/embedded content" },
        format: { type: 'string', enum: ['markdown', 'text'], default: 'markdown', description: 'Output format' },
        query: { type: 'string', description: 'Query to rerank content chunks by relevance' },
        include_images: { type: 'boolean', default: false, description: 'Include images from pages' },
        include_favicon: { type: 'boolean', default: false, description: 'Include favicon URLs' },
      },
      required: ['urls'],
    },
  },
  {
    name: 'tavily_crawl',
    description: 'Crawl a website starting from a URL. Extracts content from pages with configurable depth and breadth.',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The root URL to begin the crawl' },
        max_depth: { type: 'integer', default: 1, minimum: 1, description: 'Max depth of the crawl' },
        max_breadth: { type: 'integer', default: 20, minimum: 1, description: 'Max number of links to follow per level' },
        limit: { type: 'integer', default: 50, minimum: 1, description: 'Total number of links the crawler will process' },
        format: { type: 'string', enum: ['markdown', 'text'], default: 'markdown', description: 'The format of the extracted content' },
        extract_depth: { type: 'string', enum: ['basic', 'advanced'], default: 'basic', description: 'Advanced extraction retrieves more data' },
        instructions: { type: 'string', description: 'Natural language instructions for the crawler' },
        allow_external: { type: 'boolean', default: true, description: 'Whether to return external links' },
        include_favicon: { type: 'boolean', default: false, description: 'Whether to include the favicon URL' },
      },
      required: ['url'],
    },
  },
  {
    name: 'tavily_map',
    description: "Map a website's structure. Returns a list of URLs found starting from the base URL.",
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'The root URL to begin the mapping' },
        max_depth: { type: 'integer', default: 1, minimum: 1, description: 'Max depth of the mapping' },
        max_breadth: { type: 'integer', default: 20, minimum: 1, description: 'Max number of links to follow per level' },
        limit: { type: 'integer', default: 50, minimum: 1, description: 'Total number of links the crawler will process' },
        instructions: { type: 'string', description: 'Natural language instructions for the crawler' },
        allow_external: { type: 'boolean', default: true, description: 'Whether to return external links' },
      },
      required: ['url'],
    },
  },
  {
    name: 'tavily_research',
    description: 'Perform comprehensive research on a given topic or question. Use this tool when you need to gather information from multiple sources to answer a question or complete a task. Returns a detailed response based on the research findings.',
    inputSchema: {
      type: 'object',
      properties: {
        input: { type: 'string', description: 'A comprehensive description of the research task' },
        model: { type: 'string', enum: ['mini', 'pro', 'auto'], default: 'auto', description: "Defines the degree of depth of the research. 'mini' is good for narrow tasks with few subtopics. 'pro' is good for broad tasks with many subtopics. 'auto' automatically selects the best model." },
      },
      required: ['input'],
    },
  },
  {
    name: 'brave_web_search',
    description: 'Performs a web search using the Brave Search API. Use for general web searches for information, facts, and current topics. Returns a JSON array of results.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Search query' },
        count: { type: 'number', default: 10, minimum: 1, maximum: 20, description: 'Number of results (1-20)' },
        offset: { type: 'number', default: 0, minimum: 0, maximum: 9, description: 'Pagination offset (0-9)' },
      },
      required: ['query'],
    },
  },
  {
    name: 'brave_local_search',
    description: 'Search for local businesses and places using the Brave Search API. Implementations commonly fall back to web search if local results are unavailable. Returns a JSON array of results.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Local search terms' },
        count: { type: 'number', default: 10, minimum: 1, maximum: 20, description: 'Number of results (1-20)' },
      },
      required: ['query'],
    },
  },
] as const;

type ToolName = typeof tools[number]['name'];
type BraveTool = Extract<ToolName, `brave_${string}`>;
type Property = {
  type: 'string' | 'boolean' | 'number' | 'integer' | 'array';
  enum?: readonly string[];
  minimum?: number;
  maximum?: number;
};

export type ToolCall =
  | { provider: 'tavily'; name: Exclude<ToolName, BraveTool>; args: Record<string, unknown> }
  | { provider: 'brave'; name: BraveTool; args: Record<string, unknown> & { query: string; count?: number; offset?: number } };

export function listTools(scope: string[] | null | undefined, researchEnabled: boolean) {
  return tools.filter(tool =>
    (scope == null || scope.includes(tool.name)) &&
    (researchEnabled || tool.name !== 'tavily_research')
  );
}

// Validate the subset of JSON Schema advertised by tools/list in this runtime.
// Preserve optional upstream fields not represented in the schema.
function matches(property: Property, value: unknown): boolean {
  switch (property.type) {
    case 'string':
      return typeof value === 'string' && (!property.enum || property.enum.includes(value));
    case 'boolean':
      return typeof value === 'boolean';
    case 'array':
      return Array.isArray(value) && value.every(isNonBlank);
    case 'number':
    case 'integer':
      return typeof value === 'number' && Number.isFinite(value)
        && (property.type !== 'integer' || Number.isSafeInteger(value))
        && (property.minimum === undefined || value >= property.minimum)
        && (property.maximum === undefined || value <= property.maximum);
  }
}

type InvalidCall = { code: number; message: string };

export function parseToolCall(params: unknown, scope: string[] | null | undefined): ToolCall | InvalidCall {
  if (!isObject(params) || !isNonBlank(params.name)) {
    return { code: -32602, message: 'Tool name is required' };
  }
  const { name, arguments: args } = params;
  if (scope != null && !scope.includes(name)) {
    return { code: -32600, message: `Tool '${name}' is not allowed for this token. Allowed tools: ${scope.join(', ')}` };
  }
  const tool = tools.find(item => item.name === name);
  if (!tool) return { code: -32601, message: `Unknown tool: ${name}` };
  if (!isObject(args)) return { code: -32602, message: 'Tool arguments must be an object' };

  const invalid = (key: string) => ({ code: -32602, message: `Invalid argument: ${key}` });
  for (const key of tool.inputSchema.required) {
    const value = args[key];
    if (Array.isArray(value) ? !value.length : !isNonBlank(value)) return invalid(key);
  }
  for (const [key, property] of Object.entries(tool.inputSchema.properties)) {
    if (key in args && !matches(property, args[key])) return invalid(key);
  }

  if (tool.name === 'brave_web_search' || tool.name === 'brave_local_search') {
    const { query, count, offset } = args;
    if (!isNonBlank(query)) return invalid('query');
    if (count !== undefined && (typeof count !== 'number' || !Number.isSafeInteger(count))) return invalid('count');
    if (offset !== undefined && (typeof offset !== 'number' || !Number.isSafeInteger(offset) || offset < 0 || offset > 9)) {
      return invalid('offset');
    }
    return { provider: 'brave', name: tool.name, args: { ...args, query, count, offset } };
  }
  return { provider: 'tavily', name: tool.name, args };
}
