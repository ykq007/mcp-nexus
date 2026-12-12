import { once } from 'node:events';
import { createHash } from 'node:crypto';
import { PassThrough } from 'node:stream';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@mcp-nexus/db';
import { startLocalServer } from '../src/server.js';

const record = {
  id: 'test', tokenPrefix: 'mcp_test', tokenHash: createHash('sha256').update('synthetic').digest(),
  allowedTools: ['tavily_search'], rateLimit: null, revokedAt: null, expiresAt: null
};
const config = { token: 'mcp_test.synthetic', searchSourceMode: 'tavily_only' } as const;

function fixture() {
  const db = {
    clientToken: { findUnique: vi.fn().mockResolvedValue(record) },
    tavilyKey: { findMany: vi.fn().mockResolvedValue([]) },
    $disconnect: vi.fn().mockResolvedValue(undefined)
  };
  const input = new PassThrough();
  const output = new PassThrough();
  const start = () => startLocalServer(config, db as unknown as PrismaClient, input, output);
  let id = 0;
  async function request(method: string, params: Record<string, unknown> = {}) {
    const response = once(output, 'data');
    input.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n');
    const [data] = await response;
    return JSON.parse(data.toString());
  }
  return { db, input, start, request };
}

beforeEach(() => {
  vi.stubEnv('KEY_ENCRYPTION_SECRET', 'cd'.repeat(32));
  vi.stubEnv('BRAVE_API_KEY', '');
  vi.stubEnv('TAVILY_USAGE_LOG_MODE', 'none');
});
afterEach(() => vi.unstubAllEnvs());

describe('local stdio server', () => {
  it('enforces and refreshes stored scopes and revocation on a running connection', async () => {
    const { db, start, request } = fixture();
    const { close } = await start();
    try {
      const init = await request('initialize', {
        protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' }
      });
      expect(init.result.serverInfo.name).toBe('tavily-mcp');
      const listed = await request('tools/list');
      expect(listed.result.tools.map((t: { name: string }) => t.name)).toEqual(['tavily_search']);
      db.clientToken.findUnique.mockResolvedValue({ ...record, allowedTools: [] });
      expect((await request('tools/list')).result.tools).toEqual([]);
      const denied = await request('tools/call', { name: 'tavily_search', arguments: { query: 'test' } });
      expect(denied.error.message).toContain('not allowed');
      db.clientToken.findUnique.mockResolvedValue({ ...record, revokedAt: new Date() });
      expect((await request('tools/call', { name: 'tavily_search', arguments: { query: 'test' } })).error).toBeDefined();
      expect(db.tavilyKey.findMany).not.toHaveBeenCalled();
    } finally {
      await close();
    }
  });

  it('disconnects once on EOF and releases stream listeners', async () => {
    const { db, input, start } = fixture();
    const { close } = await start();
    input.end();
    await vi.waitFor(() => expect(db.$disconnect).toHaveBeenCalledOnce());
    await Promise.all([close(), close()]);
    expect(db.$disconnect).toHaveBeenCalledOnce();
    for (const event of ['end', 'data', 'close', 'error']) expect(input.listenerCount(event)).toBe(0);
  });

  it('disconnects after a failed authentication or configuration check', async () => {
    const { db, input, start } = fixture();
    db.clientToken.findUnique.mockResolvedValueOnce(null);
    await expect(start()).rejects.toThrow('Invalid token');
    vi.stubEnv('KEY_ENCRYPTION_SECRET', '');
    await expect(start()).rejects.toThrow('KEY_ENCRYPTION_SECRET');
    expect(db.$disconnect).toHaveBeenCalledTimes(2);
    expect(input.listenerCount('data')).toBe(0);
  });
});
