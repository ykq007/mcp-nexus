import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { callTavily } from '../src/services/tavilyClient.js';
import { requestJson } from '../src/services/upstream.js';
import { buildQueryMetadata } from '../src/utils/usageLog.js';

const fetchMock = vi.fn<typeof fetch>();

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
});

describe('Provider request lifecycle', () => {
  it('rejects redirects, cancels unread bodies and never returns the upstream text', async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    fetchMock.mockResolvedValueOnce(new Response(body, { status: 302 }));
    await expect(requestJson('Tavily', 'https://example.org', {}, 500)).rejects.toMatchObject({ status: 302 });
    expect(fetchMock).toHaveBeenCalledWith('https://example.org', expect.objectContaining({ redirect: 'manual' }));
    expect(cancel).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps the timeout active through response body consumption', async () => {
    fetchMock.mockImplementationOnce(async (_, init) => new Response(new ReadableStream({
      start(controller) {
        init?.signal?.addEventListener('abort', () => controller.error(new Error('fixture')));
      },
    })));
    const request = requestJson('Brave', 'https://example.org', {}, 500);
    const assertion = expect(request).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(500);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each(['null', 'not JSON', '[1,2]'])('does not forward an invalid provider body: %s', async text => {
    fetchMock.mockResolvedValueOnce(new Response(text));
    await expect(requestJson('Brave', 'https://example.org', {}, 500)).rejects.toMatchObject({
      status: 502, message: 'Invalid Brave response',
    });
    expect(vi.getTimerCount()).toBe(0);
  });

  it('stops research during backoff when the caller cancels', async () => {
    const controller = new AbortController();
    fetchMock.mockResolvedValueOnce(Response.json({ request_id: 'synthetic' }));
    const request = callTavily('test', { provider: 'tavily', name: 'tavily_research', args: { input: 'fixture' } }, controller.signal);
    const assertion = expect(request).rejects.toMatchObject({ status: 499 });
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await assertion;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('polls an accepted job, handles empty 202s, and returns a completed result', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ request_id: 'id/1' }))
      .mockResolvedValueOnce(new Response(null, { status: 202 }))
      .mockResolvedValueOnce(Response.json({ status: 'completed', content: 'complete' }));
    const request = callTavily('test', { provider: 'tavily', name: 'tavily_research', args: { input: 'fixture' } });
    await vi.advanceTimersByTimeAsync(5_000);
    expect(await request).toMatchObject({ content: 'complete' });
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.tavily.com/research/id%2F1');
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('counts the original request latency toward the research deadline', async () => {
    fetchMock.mockImplementationOnce(async () => {
      await new Promise(resolve => setTimeout(resolve, 60_000));
      return Response.json({ request_id: 'synthetic' });
    }).mockImplementation(async () => Response.json({ status: 'pending' }));
    const request = callTavily('test', { provider: 'tavily', name: 'tavily_research', args: { input: 'fixture', model: 'mini' } });
    const assertion = expect(request).rejects.toMatchObject({ status: 504 });
    await vi.advanceTimersByTimeAsync(300_000);
    await assertion;
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe('Usage privacy', () => {
  it('uses HMAC only with an explicit secret, preserves hash mode and redacts previews', async () => {
    const query = 'foo?token=small&tavilyApiKey=short';
    const hash = await buildQueryMetadata(query, 'hash');
    expect(hash.queryHash).toHaveLength(64);
    expect(hash.queryPreview).toBeUndefined();
    const keyed = await buildQueryMetadata(query, 'preview', 'one');
    expect(keyed.queryHash).not.toBe(hash.queryHash);
    expect(keyed.queryHash).not.toBe((await buildQueryMetadata(query, 'hash', 'two')).queryHash);
    expect(keyed.queryPreview).toBe('foo?token=<redacted>&tavilyApiKey=<redacted>');
    expect(await buildQueryMetadata(query, 'none')).toEqual({});
  });
});
