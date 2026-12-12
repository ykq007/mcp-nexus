import { createHash } from 'node:crypto';
import { once } from 'node:events';
import type { Server } from 'node:http';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@mcp-nexus/db';
import { createBridgeApp } from '../src/app.js';

// Exercise the real router, SDK and auth code on loopback. No Prisma connection,
// upstream provider, or credentials from the environment are used.
const init = {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2024-11-05', capabilities: {}, clientInfo: { name: 'test', version: '0' } }
};
const list = { jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} };
const key = { id: 'key', label: 'synthetic', keyMasked: 'masked', keyEncrypted: 'private', status: 'active' };
const token = {
  tokenPrefix: 'mcp_a', id: 'token-1', tokenHash: createHash('sha256').update('test').digest(),
  rateLimit: null, allowedTools: null, expiresAt: null, revokedAt: null, createdAt: new Date(0)
};
const db = {
  clientToken: {
    findUnique: vi.fn(), findMany: vi.fn(), create: vi.fn().mockResolvedValue({ id: 'token-2' })
  },
  tavilyKey: { create: vi.fn().mockResolvedValue({ id: 'new-key' }), findMany: vi.fn().mockResolvedValue([key]), findUnique: vi.fn().mockResolvedValue(null) },
  braveKey: { create: vi.fn().mockResolvedValue({ id: 'new-key' }), findMany: vi.fn().mockResolvedValue([key]), count: vi.fn().mockResolvedValue(0) },
  serverSetting: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn() },
  auditLog: { create: vi.fn().mockResolvedValue({}) }
};
let app: ReturnType<typeof createBridgeApp>;
let server: Server;
let base: string;

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubEnv('DATABASE_URL', 'file::memory:');
  vi.stubEnv('KEY_ENCRYPTION_SECRET', 'ab'.repeat(32));
  vi.stubEnv('ADMIN_API_TOKEN', 'admin');
  vi.stubEnv('ADMIN_KEY_REVEAL_RATE_LIMIT_PER_MINUTE', '1');
  vi.stubEnv('ENABLE_QUERY_AUTH', 'false');
  vi.stubEnv('ENABLE_TAVILY_CREDITS_CHECK', 'false');
  db.clientToken.findUnique.mockResolvedValue(token);
  app = createBridgeApp({ host: '127.0.0.1', prisma: db as unknown as PrismaClient });
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP');
  base = 'http://127.0.0.1:' + address.port;
});

afterEach(async () => {
  vi.unstubAllEnvs();
  await app.closeBridge();
  await new Promise<void>(resolve => {
    server.close(() => resolve());
    server.closeAllConnections();
  });
});

function admin(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  return fetch(base + '/admin/' + path, {
    method, headers: { 'Content-Type': 'application/json', Authorization: 'Bearer admin' },
    body: JSON.stringify(body)
  });
}

function mcp(sessionId?: string, method = 'POST', credential = 'mcp_a.test', query = '') {
  return fetch(base + '/mcp' + query, {
    method,
    headers: {
      accept: 'application/json, text/event-stream', 'content-type': 'application/json',
      ...(credential ? { authorization: 'Bearer ' + credential } : {}),
      ...(sessionId ? { 'mcp-session-id': sessionId } : {})
    },
    body: method === 'POST' ? JSON.stringify(sessionId ? list : init) : undefined
  });
}

async function initialize() {
  const res = await mcp();
  expect(res.status).toBe(200);
  expect(await res.text()).toContain('tavily-mcp');
  const id = res.headers.get('mcp-session-id');
  if (!id) throw new Error('Missing session ID');
  return id;
}

describe('HTTP MCP contract', () => {
  it('initializes, lists tools and terminates a session', async () => {
    const id = await initialize();
    const response = await mcp(id);
    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain('tavily_search');
    expect(body).toContain('brave_web_search');
    expect((await mcp(id, 'DELETE')).status).toBe(200);
    expect((await mcp(id)).status).toBe(400);
  });

  it('uses current token scope, not the scope cached at session initialization', async () => {
    const id = await initialize();
    db.clientToken.findUnique.mockResolvedValueOnce({ ...token, allowedTools: ['tavily_map'] });
    const body = await (await mcp(id)).text();
    expect(body).toContain('tavily_map');
    expect(body).not.toContain('tavily_search');
    db.clientToken.findUnique.mockResolvedValueOnce({ ...token, allowedTools: [] });
    expect(await (await mcp(id)).text()).toContain('"tools":[]');
  });

  it.each(['POST', 'GET', 'DELETE'])('does not share %s sessions with a different valid client', async method => {
    const id = await initialize();
    db.clientToken.findUnique.mockResolvedValueOnce({ ...token, id: 'token-2', tokenPrefix: 'mcp_b' });
    expect((await mcp(id, method, 'mcp_b.test')).status).toBe(400);
    expect((await mcp(id)).status).toBe(200);
  });

  it.each(['POST', 'GET', 'DELETE'])('rechecks authentication on %s', async method => {
    const id = await initialize();
    db.clientToken.findUnique.mockResolvedValueOnce({ ...token, revokedAt: new Date() });
    expect((await mcp(id, method)).status).toBe(401);
  });

  it('counts requests with a custom limit across initializations, independently per client', async () => {
    db.clientToken.findUnique.mockResolvedValue({ ...token, rateLimit: 1 });
    const id = await initialize();
    const res = await mcp(id);
    expect(res.status).toBe(429);
    expect(Number(res.headers.get('retry-after'))).toBeGreaterThan(0);
    expect(await res.json()).toMatchObject({ error: 'Rate limit exceeded', retryAfterMs: expect.any(Number) });
    db.clientToken.findUnique.mockResolvedValueOnce({ ...token, id: 'token-2', tokenPrefix: 'mcp_b', rateLimit: 1 });
    expect((await mcp(undefined, 'POST', 'mcp_b.test')).status).toBe(200);
  });

  it('makes query auth opt-in and rejects non-scalar query tokens', async () => {
    expect((await mcp(undefined, 'POST', '', '?token=mcp_a.test')).status).toBe(401);
    vi.stubEnv('ENABLE_QUERY_AUTH', 'true');
    expect((await mcp(undefined, 'POST', '', '?token=mcp_a.test&token=mcp_a.test')).status).toBe(401);
    for (const query of ['?token=mcp_a.test', '?tavilyApiKey=mcp_a.test']) {
      expect((await mcp(undefined, 'POST', '', query)).status).toBe(200);
    }
  });

  it('does not return parser or database error details', async () => {
    const invalid = await fetch(base + '/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: '{"unclosed":'
    });
    expect(invalid.status).toBe(400);
    expect(await invalid.json()).toEqual({ error: 'Invalid request body' });
    db.clientToken.findUnique.mockRejectedValueOnce(new Error('internal detail'));
    const error = await mcp();
    expect(error.status).toBe(500);
    expect(await error.json()).toEqual({ error: 'Internal server error' });
  });
});

describe('Node admin API and legacy aliases', () => {
  it('requires admin auth and exposes only masked keys', async () => {
    expect((await fetch(base + '/admin/api/tokens')).status).toBe(401);
    for (const path of ['api/keys', 'api/brave-keys']) {
      const keys = await (await admin(path)).json();
      expect(keys).toEqual([expect.objectContaining({ maskedKey: 'masked' })]);
      expect(keys[0]).not.toHaveProperty('keyEncrypted');
    }
    expect(await (await admin('api/server-info')).json()).toMatchObject({
      tavilyKeySelectionStrategy: expect.any(String), searchSourceMode: expect.any(String),
      braveSearchEnabled: false, researchEnabled: true
    });
  });

  it.each([
    ['api/keys', 'tavilyKey', 'tvly-'],
    ['api/brave-keys', 'braveKey', 'BSA']
  ] as const)('does not show short key material via %s', async (path, model, prefix) => {
    const res = await admin(path, { label: 'synthetic', apiKey: prefix + 'abcd' });
    expect(res.status).toBe(200);
    expect(db[model].create.mock.calls[0][0].data.keyMasked).toBe(prefix + '...');
    expect((await admin(path, { label: 'synthetic', apiKey: '   ' })).status).toBe(400);
    expect(db[model].create).toHaveBeenCalledOnce();
  });

  it('shares reveal throttling across both admin route aliases', async () => {
    expect((await admin('api/keys/missing/reveal')).status).toBe(404);
    expect((await admin('keys/missing/reveal')).status).toBe(429);
  });

  it('validates settings before writing any part of a patch', async () => {
    const res = await admin('api/server-info', { tavilyKeySelectionStrategy: 'random', researchEnabled: 'no' }, 'PATCH');
    expect(res.status).toBe(400);
    expect(db.serverSetting.upsert).not.toHaveBeenCalled();
  });

  it.each([60, { requestsPerMinute: 60 }])('preserves scope, expiry and RPM for %j', async rateLimit => {
    const before = Date.now();
    const res = await admin('api/tokens', { expiresInSeconds: 300, allowedTools: ['tavily_search'], rateLimit });
    expect(res.status).toBe(200);
    expect(res.headers.get('cache-control')).toBe('no-store');
    const created = await res.json();
    expect(created.token).toMatch(/^mcp_[a-f0-9]{12}\.[a-f0-9]{48}$/);
    const data = db.clientToken.create.mock.calls[0][0].data;
    expect(data).toMatchObject({ allowedTools: ['tavily_search'], rateLimit: 60 });
    expect(data.expiresAt.getTime()).toBeGreaterThanOrEqual(before + 300_000);
    db.clientToken.findMany.mockResolvedValueOnce([{ ...token, ...data }]);
    const [listed] = await (await admin('tokens')).json();
    expect(listed).toMatchObject({ allowedTools: ['tavily_search'], rateLimit: { requestsPerMinute: 60 } });
    expect(listed).not.toHaveProperty('tokenHash');
    expect(listed).not.toHaveProperty('tokenEncrypted');
    expect(listed.expiresAt).toBe(data.expiresAt.toISOString());
  });

  it('distinguishes unrestricted null from deny-all [] both on create and list', async () => {
    await admin('api/tokens', { allowedTools: [] });
    expect(db.clientToken.create.mock.calls[0][0].data.allowedTools).toEqual([]);
    db.clientToken.findMany.mockResolvedValueOnce([token, { ...token, allowedTools: [] }]);
    const [all, none] = await (await admin('api/tokens')).json();
    expect(all).toMatchObject({ rateLimit: null, allowedTools: null });
    expect(none.allowedTools).toEqual([]);
  });

  it.each([
    { rateLimit: {} }, { rateLimit: 0 }, { rateLimit: { requestsPerMinute: 1.5 } },
    { expiresInSeconds: 0 }, { expiresAt: 'not-a-date' }, { expiresInSeconds: 1, expiresAt: '2099-01-01' },
    { allowedTools: 'all' }, { allowedTools: ['tavily_search', 4] }, { allowedTools: [''] }
  ])('rejects malformed token controls instead of granting defaults: %j', async input => {
    expect((await admin('api/tokens', input)).status).toBe(400);
    expect(db.clientToken.create).not.toHaveBeenCalled();
  });
});
