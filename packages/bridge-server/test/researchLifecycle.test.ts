import { afterEach, describe, expect, it, vi } from 'vitest';
import { setTimeout as sleep } from 'node:timers/promises';
import type { PrismaClient } from '@mcp-nexus/db';
import { requestContext } from '../src/context.js';
import type { TavilyKeyPool } from '../src/tavily/keyPool.js';
import { RotatingTavilyClient } from '../src/tavily/rotatingClient.js';

vi.mock('node:timers/promises', () => ({ setTimeout: vi.fn().mockResolvedValue(undefined) }));

function fixture() {
  vi.stubEnv('TAVILY_USAGE_LOG_MODE', 'none');
  const fetch = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const pool = {
    selectEligibleKey: vi.fn().mockResolvedValue({ id: 'key', apiKey: 'synthetic' }),
    markCooldown: vi.fn(), markInvalid: vi.fn()
  };
  const researchJob = { create: vi.fn(), update: vi.fn(), updateMany: vi.fn().mockResolvedValue({ count: 1 }) };
  const controller = new AbortController();
  const client = new RotatingTavilyClient({
    pool: pool as unknown as TavilyKeyPool, prisma: { researchJob } as unknown as PrismaClient,
    maxRetries: 2, fixedCooldownMs: 1000, signal: controller.signal
  });
  const run = () => requestContext.run({
    clientTokenId: 'token', clientTokenPrefix: 'prefix', allowedTools: null
  }, () => client.research({ input: 'synthetic' }));
  return { run, pool, researchJob, controller, fetch };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe('research lifecycle', () => {
  it.each([401, 429, 503, 404])('never starts another billed job after a %i polling error', async status => {
    const { run, pool, researchJob, fetch } = fixture();
    fetch.mockResolvedValueOnce(Response.json({ request_id: 'job' }))
      .mockResolvedValueOnce(new Response(null, { status }));
    if (status === 404) await expect(run()).resolves.toEqual({ error: 'Research task not found' });
    else await expect(run()).rejects.toThrow();
    expect(pool.selectEligibleKey).toHaveBeenCalledOnce();
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual(['POST', 'GET']);
    expect(researchJob.updateMany).toHaveBeenCalledWith({
      where: { upstreamJobId: 'job', upstreamKeyId: 'key', status: 'running' },
      data: { status: 'failed' }
    });
  });

  it('still allows key rotation before the provider accepts a job', async () => {
    const { run, pool, fetch } = fixture();
    fetch.mockResolvedValueOnce(new Response(null, { status: 429 }))
      .mockResolvedValueOnce(Response.json({ request_id: 'job' }))
      .mockResolvedValueOnce(Response.json({ status: 'completed', content: 'done' }));
    await expect(run()).resolves.toEqual({ content: 'done' });
    expect(pool.selectEligibleKey).toHaveBeenCalledTimes(2);
    expect(pool.markCooldown).toHaveBeenCalledOnce();
  });

  it('stops the polling wait on process shutdown without another request', async () => {
    const { run, fetch, controller } = fixture();
    fetch.mockResolvedValueOnce(Response.json({ request_id: 'job' }));
    vi.mocked(sleep).mockImplementationOnce(async (_ms, _value, options) => {
      expect(options?.signal).toBe(controller.signal);
      controller.abort();
      throw new Error('aborted');
    });
    await expect(run()).rejects.toThrow('aborted');
    expect(fetch).toHaveBeenCalledOnce();
  });
});
