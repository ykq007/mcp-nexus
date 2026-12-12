import { Hono } from 'hono';

import type { Env } from '../../env.js';
import { D1Client, generateId, type TavilyKey, type BraveKey } from '../../db/d1.js';
import { encrypt, maskApiKey } from '../../crypto/crypto.js';
import { isNonBlank } from '../../utils/validation.js';
import { readBody } from './request.js';
import { reveal } from './reveal.js';

export const keys = new Hono<{ Bindings: Env }>();

export function validStatus(provider: 'brave' | 'tavily', value: unknown): value is string {
  return value === 'active' || value === 'disabled' || value === 'invalid'
    || (provider === 'tavily' && value === 'cooldown');
}

// /keys is the console alias. Keep /tavily-keys and the original PUT route
// working for existing integrations, including their legacy field names.
for (const path of ['/keys', '/tavily-keys', '/brave-keys'] as const) {
  const provider = path === '/brave-keys' ? 'brave' : 'tavily';
  keys.get(path, async c => {
    const db = new D1Client(c.env.DB);
    const rows: (TavilyKey | BraveKey)[] = provider === 'brave' ? await db.getBraveKeys() : await db.getTavilyKeys();
    return c.json(rows.map(k => ({
      id: k.id,
      label: k.label,
      maskedKey: k.keyMasked ?? null,
      status: k.status,
      lastUsedAt: k.lastUsedAt,
      createdAt: k.createdAt,
      ...('creditsRemaining' in k ? {
        cooldownUntil: k.cooldownUntil,
        remainingCredits: k.creditsRemaining,
        totalCredits: k.creditsKeyLimit,
        lastCheckedAt: k.creditsCheckedAt,
      } : {}),
    })));
  });

  keys.post(path, async c => {
    const body = await readBody(c);
    const label = body?.label;
    const apiKey = path === '/keys' ? body?.apiKey : body?.key ?? body?.apiKey;
    if (!isNonBlank(label) || !isNonBlank(apiKey)) {
      return c.json({ error: path === '/keys' ? 'label and apiKey are required' : 'label and key are required' }, 400);
    }
    const db = new D1Client(c.env.DB);
    const keyEncrypted = await encrypt(apiKey, c.env.KEY_ENCRYPTION_SECRET);
    const keyMasked = maskApiKey(apiKey);
    const id = generateId();
    const fields = { id, label, keyEncrypted: keyEncrypted.buffer, keyMasked };
    try {
      if (provider === 'brave') await db.createBraveKey(fields);
      else await db.createTavilyKey(fields);
    } catch (error) {
      if (error instanceof Error && error.message.includes('UNIQUE constraint failed')) {
        return c.json({ error: 'A key with this label already exists' }, 409);
      }
      return c.json({ error: 'Failed to save key to database' }, 500);
    }
    return c.json({ id, label, keyMasked, status: 'active' }, 201);
  });

  keys.delete(`${path}/:id`, async c => {
    const db = new D1Client(c.env.DB);
    const id = c.req.param('id');
    if (provider === 'brave') await db.deleteBraveKey(id);
    else await db.deleteTavilyKey(id);
    return c.json({ success: true });
  });

  if (path !== '/tavily-keys') {
    keys.get(`${path}/:id/reveal`, c => reveal(c, c.req.param('id'), provider));
  }

  const legacy = path === '/tavily-keys';
  keys.on(legacy ? 'PUT' : 'PATCH', `${path}/:id`, async c => {
    const db = new D1Client(c.env.DB);
    const id = c.req.param('id');
    const body = await readBody(c);
    const status = body?.status;
    const label = legacy ? body?.label : undefined;
    if ((label !== undefined && !isNonBlank(label))
        || (status === undefined && label === undefined)
        || (status !== undefined && !validStatus(provider, status))) {
      return c.json({ error: 'Invalid key update' }, 400);
    }
    if (provider === 'brave') {
      if (status === undefined) return c.json({ error: 'Invalid key update' }, 400);
      await db.updateBraveKey(id, { status });
    } else await db.updateTavilyKey(id, { label, status, cooldownUntil: status === 'active' ? null : undefined });
    return c.json({ id, label, status });
  });
}
