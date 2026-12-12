import type { Env } from '../env.js';
import { isObject, positiveInt } from '../utils/validation.js';

export async function checkLimit(env: Env, key: string, limit: number) {
  const id = env.RATE_LIMITER.idFromName(key);
  const stub = env.RATE_LIMITER.get(id);
  const url = new URL('https://rate-limiter.internal/check');
  url.searchParams.set('limit', String(limit));
  url.searchParams.set('window', '60000');
  const response = await stub.fetch(url.toString(), { method: 'GET' });
  const payload: unknown = await response.json();

  // A broken binding is a server error, not an implicit allowance or a 429.
  if (!isObject(payload) || typeof payload.resetAt !== 'number' || !Number.isFinite(payload.resetAt)
      || typeof payload.allowed !== 'boolean' || response.status !== (payload.allowed ? 200 : 429)) {
    throw new Error('Invalid rate limiter response');
  }
  return { allowed: payload.allowed, retryAfterMs: Math.max(0, payload.resetAt - Date.now()) };
}

export async function checkMcpLimits(env: Env, tokenId: string, override?: number | null) {
  const perClient = override ?? positiveInt(env.MCP_RATE_LIMIT_PER_MINUTE, 60);
  const client = await checkLimit(env, `client:${tokenId}`, perClient);
  if (!client.allowed) return { scope: 'client', retryAfterMs: client.retryAfterMs };

  const global = await checkLimit(env, 'global', positiveInt(env.MCP_GLOBAL_RATE_LIMIT_PER_MINUTE, 600));
  if (!global.allowed) return { scope: 'global', retryAfterMs: global.retryAfterMs };
  return null;
}
