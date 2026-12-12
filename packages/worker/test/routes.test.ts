import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { app } from '../src/app.js';
import { encrypt } from '../src/crypto/crypto.js';
import { D1Client, type ClientToken } from '../src/db/d1.js';
import type { Env } from '../src/env.js';

const token = 'synthetic-client';
const secret = '01'.repeat(32);
const db = D1Client.prototype;
let client: ClientToken;
const pending: Promise<unknown>[] = [];
const auth = { Authorization: `Bearer ${token}` };
const requestLimit = vi.fn(async (_url: string) => Response.json({ allowed: true, resetAt: Date.now() + 60_000 }));
const session = vi.fn(async (_req: Request) => new Response('connected'));
const upstream = vi.fn<typeof fetch>();

const env = {
  ADMIN_API_TOKEN: 'synthetic-admin',
  KEY_ENCRYPTION_SECRET: secret,
  RATE_LIMITER: { idFromName: vi.fn(name => name), get: () => ({ fetch: requestLimit }) },
  MCP_SESSION: { idFromName: vi.fn(name => name), get: () => ({ fetch: session }) },
  TAVILY_USAGE_LOG_MODE: 'preview', BRAVE_USAGE_LOG_MODE: 'preview',
} as unknown as Env;

function admin(path: string, body?: unknown, method = body === undefined ? 'GET' : 'POST') {
  return app.request('/admin/api/' + path, {
    method, headers: { Authorization: 'Bearer synthetic-admin' }, body: JSON.stringify(body),
  }, env);
}

async function rpc(method: string, params?: unknown) {
  const response = await app.request('/mcp', {
    method: 'POST', headers: auth, body: JSON.stringify({ jsonrpc: '2.0', id: 17, method, params }),
  }, env, { waitUntil: promise => { pending.push(promise); }, passThroughOnException() {}, props: {} });
  await Promise.all(pending);
  return { status: response.status, body: await response.json() };
}

function call(name: string, args: unknown = { query: 'test' }) {
  return rpc('tools/call', { name, arguments: args });
}

function resultsOf(body: unknown): unknown {
  expect(body).toMatchObject({ result: { content: [{ type: 'text', text: expect.any(String) }] } });
  return JSON.parse((body as { result: { content: [{ text: string }] } }).result.content[0].text);
}

function setting(key: string, value: string) {
  vi.mocked(db.getServerSettings).mockResolvedValue([{ key, value, createdAt: '', updatedAt: '' }]);
}

beforeEach(async () => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.stubGlobal('fetch', upstream);
  client = {
    id: 'client', tokenPrefix: token.slice(0, 8), tokenEncrypted: null,
    tokenHash: await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)),
    allowedTools: null, rateLimit: null, expiresAt: null, revokedAt: null,
    description: null, scopesJson: '[]', createdAt: new Date().toISOString(),
  };
  vi.spyOn(db, 'getClientTokenByPrefix').mockResolvedValue(client);
  vi.spyOn(db, 'getServerSettings').mockResolvedValue([]);
  vi.spyOn(db, 'takeBraveKey').mockResolvedValue(null);
  vi.spyOn(db, 'takeTavilyKey').mockResolvedValue(null);
  vi.spyOn(db, 'insertUsageLog').mockResolvedValue();
});

afterEach(() => {
  pending.length = 0;
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.clearAllMocks();
  upstream.mockReset();
});

describe('Authenticated Worker routes', () => {
  it.each(['keys', 'tokens', 'brave-keys', 'keys/export', 'server-info', 'usage', 'metrics'])(
    'protects the mounted admin route %s', async path => {
      const response = await app.request('/admin/api/' + path, { headers: auth }, env);
      expect(response.status).toBe(401);
    },
  );

  it('accepts the console token policy, hashes and encrypts the secret, and lists only safe fields', async () => {
    const save = vi.spyOn(db, 'createClientToken').mockResolvedValue();
    const start = Date.now();
    const scope = ['brave_web_search'];
    const rateLimit = { requestsPerMinute: 27 };
    const response = await admin('tokens', { expiresInSeconds: 90, allowedTools: scope, rateLimit });
    expect(response.status).toBe(201);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    const created = await response.json<{ token: string }>();
    const row = save.mock.calls[0][0];
    expect(row.rateLimit).toBe(27);
    expect(row.allowedTools).toBe(JSON.stringify(scope));
    expect(Date.parse(row.expiresAt!)).toBeGreaterThanOrEqual(start + 90_000);
    expect(row.tokenHash).toEqual(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(created.token)));
    expect(row.tokenEncrypted?.byteLength).toBeGreaterThan(created.token.length);
    vi.spyOn(db, 'getClientTokens').mockResolvedValue([{ ...client, ...row }]);
    const [listed] = await (await admin('tokens')).json<Record<string, unknown>[]>();
    expect(listed).toMatchObject({ allowedTools: scope, rateLimit, expiresAt: row.expiresAt });
    for (const key of ['tokenEncrypted', 'tokenHash', 'token']) expect(listed).not.toHaveProperty(key);
  });

  it('retains the legacy Worker representation and preserves explicit deny-all', async () => {
    const save = vi.spyOn(db, 'createClientToken').mockResolvedValue();
    const expiresAt = '2035-01-01T00:00:00.000Z';
    expect((await admin('tokens', { expiresAt, rateLimit: 4, allowedTools: [] })).status).toBe(201);
    expect(save).toHaveBeenCalledWith(expect.objectContaining({ expiresAt, rateLimit: 4, allowedTools: '[]' }));
  });

  it.each([
    null, { rateLimit: {} }, { rateLimit: 0 }, { rateLimit: 1.5 }, { rateLimit: { requestsPerMinute: '2' } },
    { allowedTools: [''] }, { allowedTools: 'all' }, { expiresInSeconds: -1 }, { expiresAt: 'bad' },
    { expiresAt: '2030-01-01', expiresInSeconds: 1 },
  ])('rejects malformed token policy %j before storage', async payload => {
    const save = vi.spyOn(db, 'createClientToken');
    expect((await admin('tokens', payload)).status).toBe(400);
    expect(save).not.toHaveBeenCalled();
  });

  it.each(['keys', 'tokens', 'brave-keys'])('rate-limits %s reveals before decryption and logs the refusal', async path => {
    const audit = vi.spyOn(db, 'createAuditLog').mockResolvedValue();
    requestLimit.mockResolvedValueOnce(Response.json({ allowed: false, resetAt: Date.now() + 3000 }, { status: 429 }));
    const response = await admin(path + '/1/reveal');
    expect(response.status).toBe(429);
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    expect(audit).toHaveBeenCalledWith(expect.objectContaining({ outcome: 'rate_limited' }));
  });

  it('supports console and legacy Brave key inputs and never returns plaintext on creation', async () => {
    const save = vi.spyOn(db, 'createBraveKey').mockResolvedValue();
    for (const field of ['apiKey', 'key']) {
      const response = await admin('brave-keys', { label: 'primary', [field]: 'synthetic-key' });
      expect(response.status).toBe(201);
      expect(await response.text()).not.toContain('synthetic-key');
    }
    expect(save).toHaveBeenCalledTimes(2);
  });

  it('validates the complete settings patch before any write', async () => {
    const save = vi.spyOn(db, 'saveSettings').mockResolvedValue();
    expect((await admin('server-info', { tavilyKeySelectionStrategy: 'random', researchEnabled: 1 }, 'PATCH')).status).toBe(400);
    expect(save).not.toHaveBeenCalled();
    vi.spyOn(db, 'getBraveKeys').mockResolvedValue([]);
    setting('researchEnabled', 'false');
    const response = await admin('server-info', { researchEnabled: false }, 'PATCH');
    expect(await response.json()).toMatchObject({ ok: true, researchEnabled: false, braveSearchEnabled: false });
    expect(save).toHaveBeenCalledWith([['researchEnabled', 'false']]);
  });

  it('handles bad import rows and duplicates without returning secret values', async () => {
    vi.spyOn(db, 'getTavilyKeys').mockResolvedValue([]);
    vi.spyOn(db, 'getBraveKeys').mockResolvedValue([]);
    const create = vi.spyOn(db, 'createTavilyKey').mockRejectedValueOnce(new Error('UNIQUE constraint failed: TavilyKey.label')).mockResolvedValue();
    const item = { label: 'test', apiKey: 'demo-private' };
    const response = await admin('keys/import', { schemaVersion: 1, tavily: [null, item, item], brave: [] });
    const body = await response.json();
    expect(body).toMatchObject({ summary: { total: 3, failed: 1, imported: 1, skipped: 1, renamed: 1 } });
    expect(create).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(body)).not.toContain(item.apiKey);
  });

  it('forwards an authenticated SSE connection without secrets or browser headers', async () => {
    const response = await app.request('/mcp/sse?token=synthetic', { headers: { ...auth, Cookie: 'synthetic' } }, env);
    expect(response.status).toBe(200);
    expect(env.MCP_SESSION.idFromName).toHaveBeenCalledWith('client:client');
    const [forwarded] = session.mock.calls[0];
    expect(forwarded.url).toBe('http://localhost/sse');
    expect([...forwarded.headers]).toEqual([]);
  });

  it('rejects expired and invalid expiry records', async () => {
    for (const expiresAt of ['not-a-date', new Date().toISOString()]) {
      client.expiresAt = expiresAt;
      expect((await rpc('initialize')).status).toBe(401);
    }
    expect(requestLimit).not.toHaveBeenCalled();
  });

  it('checks the token hash before disclosing the revocation state', async () => {
    client.revokedAt = new Date().toISOString();
    client.tokenHash = new ArrayBuffer(32);
    const { status, body } = await rpc('initialize');
    expect(status).toBe(401);
    expect(body).toMatchObject({ error: { message: 'Invalid client token' } });
  });

  it('enforces token then global limits, with an explicit scope and stable request ID', async () => {
    client.rateLimit = 12;
    requestLimit.mockResolvedValueOnce(Response.json({ allowed: true, resetAt: Date.now() + 1000 }))
      .mockResolvedValueOnce(Response.json({ allowed: false, resetAt: Date.now() + 3000 }, { status: 429 }));
    const { status, body } = await rpc('initialize');
    expect(status).toBe(429);
    expect(body).toMatchObject({ id: 17, error: { code: -32029, data: { scope: 'global' } } });
    expect(new URL(requestLimit.mock.calls[0][0]).searchParams.get('limit')).toBe('12');
    expect(new URL(requestLimit.mock.calls[1][0]).searchParams.get('limit')).toBe('600');
  });

  it('treats malformed limiter responses as errors without reflecting the payload', async () => {
    requestLimit.mockResolvedValueOnce(Response.json({ allowed: 'bad-value', resetAt: 123 }));
    const { status, body } = await rpc('tools/list');
    expect(status).toBe(500);
    expect(body).toMatchObject({ id: 17, error: { code: -32603, message: 'Internal error' } });
  });
});

describe('Worker tool routing', () => {
  it.each(['[]', 'null', 'not-json', '{}', '[3]', '["tavily_search", ""]'])(
    'rejects calls and hides tools for empty or malformed stored scope %s', async value => {
      client.allowedTools = value;
      expect((await rpc('tools/list')).body).toMatchObject({ result: { tools: [] } });
      expect((await call('tavily_search')).body).toMatchObject({ error: { code: -32600 } });
      expect(db.takeTavilyKey).not.toHaveBeenCalled();
    },
  );

  it('applies the same research setting to discovery and execution', async () => {
    client.allowedTools = '["brave_web_search","tavily_research"]';
    setting('researchEnabled', 'false');
    const { body } = await rpc('tools/list');
    expect(body).toMatchObject({ result: { tools: [{ name: 'brave_web_search' }] } });
    expect((await call('tavily_research', { input: 'test' })).body).toMatchObject({ result: { isError: true } });
    expect(db.takeTavilyKey).not.toHaveBeenCalled();
    expect(db.insertUsageLog).toHaveBeenCalledWith('tavily', expect.objectContaining({ outcome: 'error' }));
  });

  it.each([
    ['brave_web_search', { query: ' ' }], ['tavily_extract', { urls: [2] }],
    ['tavily_crawl', { url: 'https://example.org', max_depth: -1 }], ['tavily_map', null],
    ['tavily_research', { input: 'topic', model: 'unknown' }], ['brave_web_search', { query: 'q', count: 21 }],
    ['tavily_search', { query: 'q', include_images: 1 }],
  ])('validates %s arguments without selecting a key', async (name, args) => {
    expect((await call(name, args)).body).toMatchObject({ error: { code: -32602 } });
    expect(db.takeTavilyKey).not.toHaveBeenCalled();
    expect(db.takeBraveKey).not.toHaveBeenCalled();
  });

  it('rejects unknown tool names before provider dispatch', async () => {
    expect((await call('brave_unknown')).body).toMatchObject({ error: { code: -32601 } });
    expect(db.takeBraveKey).not.toHaveBeenCalled();
  });

  it('keeps a sole Brave result in combined mode and excludes Tavily from pagination', async () => {
    setting('searchSourceMode', 'combined');
    vi.mocked(db.takeBraveKey).mockResolvedValue({ id: 'key', keyEncrypted: (await encrypt('test', secret)).buffer });
    upstream.mockImplementation(async () => Response.json({ web: { results: [{ title: 'ok', url: 'https://example.org' }] } }));
    const { body } = await call('brave_web_search');
    expect(resultsOf(body)).toEqual([{ title: 'ok', url: 'https://example.org' }]);
    await call('brave_web_search', { query: 'q', offset: 1 });
    expect(db.takeTavilyKey).toHaveBeenCalledTimes(1);
    expect(db.takeBraveKey).toHaveBeenCalledTimes(2);
  });

  it('marks both keys on provider errors without leaking their responses or recording success', async () => {
    setting('searchSourceMode', 'combined');
    const keyEncrypted = (await encrypt('test', secret)).buffer;
    vi.mocked(db.takeTavilyKey).mockResolvedValue({ id: 't', keyEncrypted });
    vi.mocked(db.takeBraveKey).mockResolvedValue({ id: 'b', keyEncrypted });
    const t = vi.spyOn(db, 'updateTavilyKey').mockResolvedValue();
    const b = vi.spyOn(db, 'updateBraveKey').mockResolvedValue();
    upstream.mockImplementation(async url => new Response('private upstream detail', { status: String(url).includes('brave') ? 401 : 429 }));
    const { body } = await call('brave_web_search');
    expect(body).toMatchObject({ result: { isError: true } });
    expect(t).toHaveBeenCalledWith('t', expect.objectContaining({ status: 'cooldown' }), true);
    expect(b).toHaveBeenCalledWith('b', { status: 'invalid' }, true);
    expect(db.insertUsageLog).toHaveBeenCalledWith('brave', expect.objectContaining({ outcome: 'error' }));
    expect(JSON.stringify([body, vi.mocked(db.insertUsageLog).mock.calls])).not.toContain('private upstream detail');
  });

  it('reports missing providers as a tool error, not empty success', async () => {
    setting('searchSourceMode', 'combined');
    expect((await call('brave_web_search')).body).toMatchObject({ result: { isError: true } });
    expect(upstream).not.toHaveBeenCalled();
  });

  it('falls back once on transport failure and preserves the Brave response format', async () => {
    const keyEncrypted = (await encrypt('test', secret)).buffer;
    vi.mocked(db.takeTavilyKey).mockResolvedValue({ id: 't', keyEncrypted });
    vi.mocked(db.takeBraveKey).mockResolvedValue({ id: 'b', keyEncrypted });
    upstream.mockRejectedValueOnce(new Error('private network error'))
      .mockResolvedValueOnce(Response.json({ results: [{ title: 'ok', content: 'body', url: 'https://example.org' }] }));
    const { body } = await call('brave_web_search');
    expect(resultsOf(body)).toEqual([{ title: 'ok', description: 'body', url: 'https://example.org' }]);
    expect(upstream).toHaveBeenCalledTimes(2);
  });
});
