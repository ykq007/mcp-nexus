import { Hono } from 'hono';

import type { Env } from '../../env.js';
import { D1Client, type TavilyKey } from '../../db/d1.js';
import { decrypt } from '../../crypto/crypto.js';
import { ProviderError, requestJson } from '../../services/upstream.js';
import { isObject, positiveInt } from '../../utils/validation.js';

export const credits = new Hono<{ Bindings: Env }>();

function numberOrNull(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function diffOrNull(limit: number | null, usage: number | null): number | null {
  if (limit === null || usage === null) return null;
  return limit - usage;
}

function sumNonNegative(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  const av = a === null ? 0 : Math.max(0, a);
  const bv = b === null ? 0 : Math.max(0, b);
  return av + bv;
}

function minDefined(a: number | null, b: number | null): number | null {
  if (a === null && b === null) return null;
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

async function fetchTavilyCredits(apiKey: string) {
  const body = await requestJson('Tavily', 'https://api.tavily.com/usage', {
    method: 'GET', headers: { Authorization: `Bearer ${apiKey}` },
  }, 10_000);
  const key = isObject(body.key) ? body.key : {};
  const account = isObject(body.account) ? body.account : {};
  const creditsKeyUsage = numberOrNull(body.credits_key_usage ?? key.usage);
  const creditsKeyLimit = numberOrNull(body.credits_key_limit ?? key.limit);
  const creditsKeyRemaining =
    numberOrNull(body.credits_key_remaining) ?? diffOrNull(creditsKeyLimit, creditsKeyUsage);

  const creditsAccountPlanUsage = numberOrNull(body.credits_account_plan_usage ?? account.plan_usage);
  const creditsAccountPlanLimit = numberOrNull(body.credits_account_plan_limit ?? account.plan_limit);
  const creditsAccountPaygoUsage = numberOrNull(body.credits_account_paygo_usage ?? account.paygo_usage);
  const creditsAccountPaygoLimit = numberOrNull(body.credits_account_paygo_limit ?? account.paygo_limit);

  const planRemaining = diffOrNull(creditsAccountPlanLimit, creditsAccountPlanUsage);
  const paygoRemaining = diffOrNull(creditsAccountPaygoLimit, creditsAccountPaygoUsage);
  const creditsAccountRemaining = numberOrNull(body.credits_account_remaining) ?? sumNonNegative(planRemaining, paygoRemaining);
  const creditsRemaining = numberOrNull(body.credits_remaining) ?? minDefined(creditsKeyRemaining, creditsAccountRemaining);

  return {
    creditsRemaining,
    creditsKeyUsage,
    creditsKeyLimit,
    creditsKeyRemaining,
    creditsAccountPlanUsage,
    creditsAccountPlanLimit,
    creditsAccountPaygoUsage,
    creditsAccountPaygoLimit,
    creditsAccountRemaining
  };
}

async function refresh(db: D1Client, env: Env, key: TavilyKey) {
  const lockMs = positiveInt(env.TAVILY_CREDITS_REFRESH_LOCK_MS, 15_000);
  const lockId = await db.tryAcquireTavilyCreditsRefreshLock(key.id, lockMs);
  if (!lockId) return null;
  try {
    const apiKey = await decrypt(new Uint8Array(key.keyEncrypted), env.KEY_ENCRYPTION_SECRET);
    const snapshot = await fetchTavilyCredits(apiKey);
    await db.updateTavilyKey(key.id, { ...snapshot, creditsCheckedAt: new Date().toISOString() });
    return snapshot;
  } catch (error) {
    if (error instanceof ProviderError && (error.status === 401 || error.status === 403)) {
      await db.updateTavilyKey(key.id, { status: 'invalid' }, true);
    }
    throw error;
  } finally {
    await db.releaseTavilyCreditsRefreshLock(key.id, lockId).catch(() => console.error('Credits lock release failed'));
  }
}

credits.post('/keys/:id/refresh-credits', async c => {
  const db = new D1Client(c.env.DB);
  const key = await db.getTavilyKeyById(c.req.param('id'));
  if (!key) return c.json({ error: 'Key not found' }, 404);
  try {
    const snapshot = await refresh(db, c.env, key);
    if (!snapshot) return c.json({ error: 'Credits refresh already in progress' }, 409);
    return c.json({
      remainingCredits: snapshot.creditsRemaining ?? 0,
      totalCredits: snapshot.creditsKeyLimit ?? 0,
    });
  } catch (error) {
    if (!(error instanceof ProviderError)) return c.json({ error: 'Failed to refresh credits' }, 500);
    return new Response(JSON.stringify({ error: error.message }), {
      status: error.status >= 400 && error.status <= 599 ? error.status : 502,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  }
});

credits.post('/keys/sync-credits', async c => {
  const db = new D1Client(c.env.DB);
  const keys = (await db.getTavilyKeys()).filter(key => key.status === 'active');
  let success = 0;
  // Bound outstanding provider connections. Acquire each short-lived lock
  // only when that key has a slot, and isolate individual D1 failures.
  const batchSize = 4;
  for (let i = 0; i < keys.length; i += batchSize) {
    const results = await Promise.allSettled(keys.slice(i, i + batchSize).map(key => refresh(db, c.env, key)));
    success += results.filter(result => result.status === 'fulfilled' && result.value).length;
  }
  return c.json({ ok: true, total: keys.length, success, failed: keys.length - success });
});
