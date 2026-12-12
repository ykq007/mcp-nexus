import { Hono } from 'hono';

import type { Env } from '../../env.js';
import { D1Client, generateId } from '../../db/d1.js';
import { decrypt, encrypt, maskApiKey } from '../../crypto/crypto.js';
import { isNonBlank, isObject } from '../../utils/validation.js';
import { readBody } from './request.js';
import { validStatus } from './keys.js';

export const transfer = new Hono<{ Bindings: Env }>();

type Provider = 'tavily' | 'brave';

transfer.get('/keys/export', async (c) => {
  const ip = c.req.header('CF-Connecting-IP') ?? null;
  const userAgent = c.req.header('User-Agent') ?? null;
  const db = new D1Client(c.env.DB);

  try {
    const [tavilyKeys, braveKeys] = await Promise.all([
      db.getTavilyKeys(),
      db.getBraveKeys()
    ]);

    const decryptErrors: Array<{ provider: Provider; id: string; label: string; error: string }> = [];

    // Decrypt per-key so a single bad row doesn't break the entire export.
    // If decryption fails, the key is omitted (and recorded in decryptErrors).
    const tavilySettled = await Promise.allSettled(
      tavilyKeys.map(async (k) => {
        const apiKey = await decrypt(new Uint8Array(k.keyEncrypted), c.env.KEY_ENCRYPTION_SECRET);
        return {
          id: k.id,
          label: k.label,
          apiKey,
          maskedKey: k.keyMasked,
          status: k.status,
          cooldownUntil: k.cooldownUntil,
          lastUsedAt: k.lastUsedAt,
          failureScore: k.failureScore,
          creditsRemaining: k.creditsRemaining,
          creditsCheckedAt: k.creditsCheckedAt,
          createdAt: k.createdAt,
          updatedAt: k.updatedAt
        };
      })
    );

    const tavily = tavilySettled.flatMap((res, idx) => {
      if (res.status === 'fulfilled') return [res.value];
      decryptErrors.push({
        provider: 'tavily',
        id: tavilyKeys[idx]?.id ?? '',
        label: tavilyKeys[idx]?.label ?? '',
        error: 'Failed to decrypt key'
      });
      return [];
    });

    const braveSettled = await Promise.allSettled(
      braveKeys.map(async (k) => {
        const apiKey = await decrypt(new Uint8Array(k.keyEncrypted), c.env.KEY_ENCRYPTION_SECRET);
        return {
          id: k.id,
          label: k.label,
          apiKey,
          maskedKey: k.keyMasked,
          status: k.status,
          lastUsedAt: k.lastUsedAt,
          failureScore: k.failureScore,
          createdAt: k.createdAt,
          updatedAt: k.updatedAt
        };
      })
    );

    const brave = braveSettled.flatMap((res, idx) => {
      if (res.status === 'fulfilled') return [res.value];
      decryptErrors.push({
        provider: 'brave',
        id: braveKeys[idx]?.id ?? '',
        label: braveKeys[idx]?.label ?? '',
        error: 'Failed to decrypt key'
      });
      return [];
    });

    const exportData = {
      schemaVersion: 1,
      exportedAt: new Date().toISOString(),
      tavily,
      brave,
      decryptErrors
    };

    const outcome = decryptErrors.length > 0 ? 'partial' : 'success';
    await db.createAuditLog({
      eventType: 'keys.export',
      outcome,
      ip,
      userAgent,
      detailsJson: JSON.stringify({ tavilyCount: tavily.length, braveCount: brave.length, decryptErrorCount: decryptErrors.length })
    }).catch(() => {});

    return c.json(exportData, 200, {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8'
    });
  } catch {
    await db.createAuditLog({
      eventType: 'keys.export',
      outcome: 'error',
      ip,
      userAgent,
      detailsJson: JSON.stringify({ error: 'Failed to export keys' })
    }).catch(() => {});
    return c.json({ error: 'Failed to export keys' }, 500);
  }
});

transfer.post('/keys/import', async (c) => {
  const ip = c.req.header('CF-Connecting-IP') ?? null;
  const userAgent = c.req.header('User-Agent') ?? null;
  const db = new D1Client(c.env.DB);

  const body = await readBody(c);

  // Validate payload
  if (body?.schemaVersion !== 1) {
    return c.json({ error: 'Invalid import file', details: 'schemaVersion must be 1' }, 400);
  }

  if (!Array.isArray(body.tavily) || !Array.isArray(body.brave)) {
    return c.json({ error: 'Invalid import file', details: 'tavily and brave must be arrays' }, 400);
  }

  const tavilyItems = body.tavily;
  const braveItems = body.brave;

  const summary = {
    tavily: { total: tavilyItems.length, imported: 0, failed: 0, renamed: 0, skipped: 0 },
    brave: { total: braveItems.length, imported: 0, failed: 0, renamed: 0, skipped: 0 },
    total: 0,
    imported: 0,
    failed: 0,
    renamed: 0,
    skipped: 0
  };

  const renamed: Array<{ provider: Provider; from: string; to: string }> = [];
  const errors: Array<{ provider: Provider; index: number; label: string; error: string }> = [];
  const skipped: Array<{ provider: Provider; label: string; reason: string }> = [];

  for (const provider of ['tavily', 'brave'] as const) {
    const existing = provider === 'tavily' ? await db.getTavilyKeys() : await db.getBraveKeys();
    const seen = new Set<string>();
    for (const row of existing) {
      try {
        seen.add(await decrypt(new Uint8Array(row.keyEncrypted), c.env.KEY_ENCRYPTION_SECRET));
      } catch {
        console.error('Failed to decrypt an existing key during import');
      }
    }
    const items: unknown[] = provider === 'tavily' ? tavilyItems : braveItems;
    const counts = summary[provider];
    for (const [index, item] of items.entries()) {
      const label = isObject(item) && isNonBlank(item.label) ? item.label.trim() : '';
      if (!label || !isObject(item) || !isNonBlank(item.apiKey)) {
        errors.push({ provider, index, label, error: label ? 'apiKey is required' : 'label is required' });
        counts.failed++;
        continue;
      }
      if (seen.has(item.apiKey)) {
        counts.skipped++;
        skipped.push({ provider, label, reason: 'API key already exists' });
        continue;
      }
      const status = item.status ?? 'active';
      if (!validStatus(provider, status)) {
        errors.push({ provider, index, label, error: 'Invalid key status' });
        counts.failed++;
        continue;
      }
      const cooldownUntil = status === 'cooldown' && isNonBlank(item.cooldownUntil) ? item.cooldownUntil : null;
      try {
        const used = await importKey(db, c.env, provider, label, item.apiKey, status, cooldownUntil);
        counts.imported++;
        seen.add(item.apiKey);
        if (used !== label) {
          counts.renamed++;
          renamed.push({ provider, from: label, to: used });
        }
      } catch {
        counts.failed++;
        errors.push({ provider, index, label, error: 'Failed to import key' });
      }
    }
  }

  summary.total = summary.tavily.total + summary.brave.total;
  summary.imported = summary.tavily.imported + summary.brave.imported;
  summary.failed = summary.tavily.failed + summary.brave.failed;
  summary.renamed = summary.tavily.renamed + summary.brave.renamed;
  summary.skipped = summary.tavily.skipped + summary.brave.skipped;

  const outcome = summary.failed > 0 ? 'partial' : 'success';
  await db.createAuditLog({
    eventType: 'keys.import',
    outcome,
    ip,
    userAgent,
    detailsJson: JSON.stringify({ summary, renamedCount: renamed.length, skippedCount: skipped.length, errorCount: errors.length })
  }).catch(() => {});

  return c.json({
    ok: true,
    summary,
    renamed,
    skipped,
    errors
  });
});

async function importKey(
  db: D1Client, env: Env, provider: Provider, label: string, apiKey: string, status: string, cooldownUntil: string | null,
): Promise<string> {
  const encrypted = await encrypt(apiKey, env.KEY_ENCRYPTION_SECRET);
  const fields = {
    id: generateId(), keyEncrypted: encrypted.buffer, keyMasked: maskApiKey(apiKey), status,
  };
  for (let attempt = 1; attempt <= 100; attempt++) {
    const candidate = attempt === 1 ? label : `${label} (import ${attempt})`;
    try {
      if (provider === 'tavily') await db.createTavilyKey({ ...fields, label: candidate, cooldownUntil });
      else await db.createBraveKey({ ...fields, label: candidate });
      return candidate;
    } catch (error) {
      if (!(error instanceof Error && error.message.includes('UNIQUE constraint failed') && error.message.includes('label'))) {
        throw error;
      }
    }
  }
  throw new Error('Too many label conflicts');
}
