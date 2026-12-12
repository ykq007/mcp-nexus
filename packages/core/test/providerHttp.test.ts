import { afterEach, describe, expect, it, vi } from 'vitest';
import { createTavilyHttpClient } from '../src/tavily/httpClient.js';

afterEach(() => vi.useRealTimers());

function response(body: unknown, status = 200) {
  return vi.fn<typeof fetch>(async () => Response.json(body, { status }));
}

describe('Tavily HTTP boundary', () => {
  it('sends claims only to the configured provider and maps search/extract results', async () => {
    const fetchImpl = response({
      results: [{ url: 'site', raw_content: 'raw' }], images: ['plain', null, { url: 'image' }]
    });
    const client = createTavilyHttpClient('demo', { fetchImpl });
    const result = await client.extract({ urls: ['site'] });
    expect(fetchImpl).toHaveBeenCalledWith('https://api.tavily.com/extract', expect.objectContaining({
      method: 'POST', redirect: 'error', headers: { Authorization: 'Bearer demo', 'content-type': 'application/json' },
      body: '{"urls":["site"]}'
    }));
    expect(result.results).toEqual([{ url: 'site', raw_content: 'raw', title: '', content: '' }]);
    expect(result.images).toEqual(['plain', { url: 'image' }]);
  });

  it('preserves crawl, map and research payloads, escaping the poll ID as one path component', async () => {
    const fetchImpl = response({});
    const client = createTavilyHttpClient('demo', { fetchImpl });
    fetchImpl.mockResolvedValueOnce(Response.json({ base_url: 'site', results: [{ url: 'page', raw_content: 'raw' }] }))
      .mockResolvedValueOnce(Response.json({ base_url: 'site', results: ['page'] }))
      .mockResolvedValueOnce(Response.json({ request_id: 'one/two' }))
      .mockResolvedValueOnce(Response.json({ status: 'completed', content: 'ok' }));
    expect((await client.crawl({})).results[0]).toEqual({ url: 'page', raw_content: 'raw' });
    expect((await client.map({})).results).toEqual(['page']);
    expect((await client.researchStart({ input: 'question' })).request_id).toBe('one/two');
    expect(await client.researchPoll('one/two')).toEqual({ status: 'completed', content: 'ok' });
    expect(fetchImpl).toHaveBeenLastCalledWith('https://api.tavily.com/research/one%2Ftwo',
      expect.objectContaining({ method: 'GET', redirect: 'error', body: undefined }));
  });

  it.each([[401, 'Invalid API key'], [429, 'Usage limit exceeded'], [404, 'HTTP 404']] as const)(
    'preserves the rotation/status signal for %i, not the upstream payload', async (status, message) => {
      const client = createTavilyHttpClient('demo', { fetchImpl: response({ message: 'private' }, status) });
      await expect(client.researchPoll('id')).rejects.toMatchObject({ message });
    }
  );

  it.each(['<html>', 'null', '{"results":{}}'])('rejects malformed success: %s', async text => {
    const client = createTavilyHttpClient('demo', { fetchImpl: async () => new Response(text) });
    await expect(client.search({})).rejects.toMatchObject({ name: 'TavilyHttpError', status: 502 });
  });

  it('aborts stalled responses and clears the timeout after every request', async () => {
    vi.useFakeTimers();
    const fetchImpl: typeof fetch = async (_, init) => new Promise((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
    });
    const client = createTavilyHttpClient('demo', { fetchImpl, timeoutMs: 100 });
    const done = expect(client.search({})).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(100);
    await done;
    await createTavilyHttpClient('demo', { fetchImpl: response({ results: [] }) }).search({});
    expect(vi.getTimerCount()).toBe(0);
  });
});
