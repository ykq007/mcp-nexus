import { PassThrough } from 'node:stream';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteSession } from '../src/remote.js';
import { startStdioHttpBridge } from '../src/bridge.js';

function stubEndpoint() {
  const counts = { starts: 0, lists: 0, deletes: 0 };
  const settings = { rejectInit: false, fail: 'none' as 'none' | 'stale' | 'always' | 'temporary' };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    if (req.method === 'GET') return new Response(null, { status: 405 });
    if (req.method === 'DELETE') {
      counts.deletes++;
      return new Response(null, { status: 200 });
    }
    const { id, method, params } = await req.json();
    const json = (result: unknown, headers: Record<string, string> = {}) => new Response(
      JSON.stringify({ jsonrpc: '2.0', id, result }),
      { status: 200, headers: { 'content-type': 'application/json', ...headers } }
    );
    if (method === 'initialize') {
      counts.starts++;
      if (settings.rejectInit) return new Response('Unavailable', { status: 503 });
      return json({
        protocolVersion: params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: 'loopback', version: '1' }
      }, { 'mcp-session-id': 'session-' + counts.starts });
    }
    if (method === 'notifications/initialized') return new Response(null, { status: 202 });
    if (method === 'tools/list') {
      counts.lists++;
      if (settings.fail === 'temporary') return new Response('Unavailable', { status: 503 });
      if (settings.fail === 'always' || (settings.fail === 'stale' && req.headers.get('mcp-session-id') === 'session-1')) {
        return new Response('Bad Request: No valid session ID provided', { status: 400 });
      }
      return json({ tools: [] });
    }
    throw new Error('unexpected request');
  });
  return { counts, settings };
}

afterEach(() => vi.unstubAllGlobals());

describe('remote MCP lifecycle', () => {
  it('shares one reconnect across concurrent expired-session responses', async () => {
    const { counts, settings } = stubEndpoint();
    const remote = new RemoteSession(new URL('https://bridge.test/mcp'), {});
    settings.fail = 'stale';
    try {
      const results = await Promise.all([remote.run(c => c.listTools()), remote.run(c => c.listTools())]);
      expect(results).toEqual([{ tools: [] }, { tools: [] }]);
      expect(counts).toEqual({ starts: 2, lists: 4, deletes: 0 });
    } finally {
      await remote.close();
    }
    expect(counts.deletes).toBe(1);
  });

  it('retries stale sessions once, but never replays an ambiguous or application failure', async () => {
    const { counts, settings } = stubEndpoint();
    const remote = new RemoteSession(new URL('https://bridge.test/mcp'), {});
    try {
      settings.fail = 'always';
      await expect(remote.run(c => c.listTools())).rejects.toThrow('No valid session ID');
      expect(counts.lists).toBe(2);
      settings.fail = 'temporary';
      await expect(remote.run(c => c.listTools())).rejects.toThrow('Unavailable');
      expect(counts.lists).toBe(3);
      const tool = vi.fn().mockRejectedValue(new Error('Invalid or missing session ID'));
      await expect(remote.run(tool)).rejects.toThrow('Invalid or missing');
      expect(tool).toHaveBeenCalledOnce();
    } finally {
      await remote.close();
    }
    await expect(remote.run(c => c.listTools())).rejects.toThrow('closed');
  });

  it('closes on stdin EOF and releases listeners, even if manually closed again', async () => {
    const { counts } = stubEndpoint();
    const stdin = new PassThrough();
    const bridge = await startStdioHttpBridge({
      stdin, stdout: new PassThrough(), mcpUrl: 'https://bridge.test/mcp', token: 'synthetic'
    });
    stdin.end();
    await vi.waitFor(() => expect(counts.deletes).toBe(1));
    await Promise.all([bridge.close(), bridge.close()]);
    expect(counts.deletes).toBe(1);
    for (const event of ['end', 'data', 'close', 'error']) expect(stdin.listenerCount(event)).toBe(0);
  });

  it('releases startup listeners when initialization fails', async () => {
    const { settings } = stubEndpoint();
    settings.rejectInit = true;
    const stdin = new PassThrough();
    await expect(startStdioHttpBridge({
      stdin, stdout: new PassThrough(), mcpUrl: 'https://bridge.test/mcp', token: 'synthetic'
    })).rejects.toThrow();
    for (const event of ['end', 'data', 'close', 'error']) expect(stdin.listenerCount(event)).toBe(0);
  });
});
