import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { ErrorCode } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCombinedProxyServer, createTavilyProxyServer, TavilyHttpError, type TavilyClient
} from '../src/index.js';

const clients: Client[] = [];
afterEach(async () => { await Promise.all(clients.splice(0).map(client => client.close())); });

async function connect(overrides: Partial<Parameters<typeof createCombinedProxyServer>[0]> = {}, tavilyOnly = false) {
  const tavily = {
    search: vi.fn<TavilyClient['search']>(async () => ({ results: [] })),
    extract: vi.fn<TavilyClient['extract']>(async () => ({ results: [] })),
    crawl: vi.fn<TavilyClient['crawl']>(async () => ({ base_url: '', results: [] })),
    map: vi.fn<TavilyClient['map']>(async () => ({ base_url: '', results: [] })),
    research: vi.fn<TavilyClient['research']>(async () => ({ content: 'answer' }))
  };
  const create = tavilyOnly ? createTavilyProxyServer : createCombinedProxyServer;
  const server = create({
    serverName: 'test', serverVersion: '1', tavilyClient: tavily, getAuthToken: () => 'test', ...overrides
  });
  const [downstream, upstream] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: 'test-client', version: '1' });
  clients.push(client);
  await server.connect(upstream);
  await client.connect(downstream);
  return {
    tavily,
    list: async () => (await client.listTools()).tools.map(tool => tool.name),
    call: (name: string, args: Record<string, unknown>) => client.callTool({ name, arguments: args })
  };
}

describe('MCP scope and dispatch via SDK transports', () => {
  it.each([undefined, null])('treats %s as unrestricted', async value => {
    const { list } = await connect({ getAllowedTools: () => value });
    expect(await list()).toHaveLength(7);
  });

  it.each([
    { value: [] }, { value: '[]' }, { value: 'not JSON' }, { value: 'null' },
    { value: { search: true } }, { value: ['tavily_search', 1] }, { value: ['tavily_search', ''] }
  ])('denies calls and discovery for an empty or malformed scope: $value', async ({ value }) => {
    const { list, call, tavily } = await connect({ getAllowedTools: () => value });
    expect(await list()).toEqual([]);
    await expect(call('tavily_search', { query: 'q' })).rejects.toMatchObject({ code: ErrorCode.InvalidRequest });
    expect(tavily.search).not.toHaveBeenCalled();
  });

  it('rechecks a changed scope, including serialized lists, on each call', async () => {
    let scope: unknown = '["tavily_search"]';
    const { list, call, tavily } = await connect({ getAllowedTools: () => scope });
    expect(await list()).toEqual(['tavily_search']);
    await call('tavily_search', { query: 'ok' });
    scope = ['brave_local_search'];
    expect(await list()).toEqual(['brave_local_search']);
    await expect(call('tavily_search', { query: 'blocked' })).rejects.toMatchObject({ code: ErrorCode.InvalidRequest });
    expect(tavily.search).toHaveBeenCalledTimes(1);
  });

  it('keeps standalone Tavily separate, preserving defaults, country normalization and the research gate', async () => {
    const { list, call, tavily } = await connect({
      getDefaultParameters: () => ({ lang: 'en' }), getResearchEnabled: async () => false
    }, true);
    expect(await list()).toEqual(['tavily_search', 'tavily_extract', 'tavily_crawl', 'tavily_map']);
    await call('tavily_search', { query: 'ok', country: 'MY', topic: 'news' });
    expect(tavily.search).toHaveBeenCalledWith({ query: 'ok', country: 'MY', topic: 'general' }, { defaults: { lang: 'en' } });
    await expect(call('tavily_research', { input: 'q' })).resolves.toMatchObject({ isError: true });
    expect(tavily.research).not.toHaveBeenCalled();
    await expect(call('brave_web_search', { query: 'q' })).rejects.toMatchObject({ code: ErrorCode.MethodNotFound });
  });

  it('treats unavailable permissions as an error, not an unrestricted grant', async () => {
    const { list, call, tavily } = await connect({ getAllowedTools: async () => { throw new Error('sensitive'); } });
    await expect(list()).rejects.toThrow('Cannot verify tool permissions');
    await expect(call('tavily_search', { query: 'q' })).rejects.toMatchObject({ code: ErrorCode.InternalError });
    expect(tavily.search).not.toHaveBeenCalled();
  });

  it('requires a token before provider dispatch', async () => {
    const { call, tavily } = await connect({ getAuthToken: () => undefined });
    await expect(call('tavily_search', { query: 'q' })).rejects.toMatchObject({ code: ErrorCode.InvalidRequest });
    expect(tavily.search).not.toHaveBeenCalled();
  });

  it.each([
    ['tavily_search', { query: ' ' }], ['tavily_extract', { urls: [] }], ['tavily_extract', { urls: ['ok', 42] }],
    ['tavily_crawl', { url: 'site', max_depth: -1 }], ['tavily_map', { url: 'site', limit: 1.5 }],
    ['tavily_crawl', {}], ['tavily_map', { url: false }], ['tavily_research', { input: 'q', model: 'other' }],
    ['brave_local_search', { query: 'q', count: 1.1 }], ['brave_web_search', { query: 'q', offset: -1 }]
  ] as const)('rejects invalid %s arguments before dispatch', async (name, args) => {
    const { call, tavily } = await connect();
    await expect(call(name, args)).rejects.toMatchObject({ code: ErrorCode.InvalidParams });
    for (const method of Object.values(tavily)) expect(method).not.toHaveBeenCalled();
  });

  it('merges local aliases with Tavily results in provider order, skipping duplicates', async () => {
    const { call, tavily } = await connect({
      getSearchSourceMode: () => 'combined',
      braveClient: {
        webSearch: async () => { throw new Error('unexpected'); },
        localSearch: async () => ({ local: { results: [{ name: 'A', website: 'a' }, { name: 'C', website: 'c' }] } })
      }
    });
    tavily.search.mockResolvedValue({ results: [
      { title: 'First', url: 'a', content: 'text' }, { title: 'B', url: 'b', content: '' }
    ] });
    const result = await call('brave_local_search', { query: 'coffee' });
    expect(result.content).toEqual([{ type: 'text', text: JSON.stringify([
      { title: 'First', url: 'a', description: 'text' }, { title: 'B', url: 'b' }, { title: 'C', url: 'c' }
    ], null, 2) }]);
  });

  it('does not turn a failed sole provider into an empty success or disclose raw errors', async () => {
    const { call, tavily } = await connect({ getSearchSourceMode: () => 'combined' });
    tavily.search.mockRejectedValueOnce(new TavilyHttpError('private', { status: 503, tavilyMessage: 'private' }))
      .mockRejectedValueOnce(new Error('private'));
    for (const name of ['brave_web_search', 'tavily_search']) {
      const result = await call(name, { query: 'q' });
      expect(result.isError).toBe(true);
      expect(JSON.stringify(result)).not.toContain('private');
    }
  });
});
