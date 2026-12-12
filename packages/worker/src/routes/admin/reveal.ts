import { decrypt } from '../../crypto/crypto.js';
import { D1Client } from '../../db/d1.js';
import { checkLimit } from '../../rateLimit/check.js';
import { positiveInt } from '../../utils/validation.js';
import type { AdminContext } from './request.js';

type Resource = 'token' | 'tavily' | 'brave';

export async function reveal(c: AdminContext, id: string, resource: Resource) {
  const db = new D1Client(c.env.DB);
  const ip = c.req.header('CF-Connecting-IP') ?? null;
  const userAgent = c.req.header('User-Agent') ?? null;
  const isToken = resource === 'token';
  const eventType = isToken ? 'token.reveal' : 'key.reveal';
  const audit = (outcome: string, details = {}) => db.createAuditLog({
    eventType, outcome, resourceType: isToken ? 'client_token' : `${resource}_key`,
    resourceId: id, ip, userAgent, detailsJson: JSON.stringify(details),
  }).catch(() => console.error('Failed to audit reveal'));

  const limit = positiveInt(c.env.ADMIN_KEY_REVEAL_RATE_LIMIT_PER_MINUTE, 20);
  const { allowed, retryAfterMs } = await checkLimit(c.env, `${eventType}:${ip ?? 'unknown'}`, limit);
  if (!allowed) {
    await audit('rate_limited', { retryAfterMs });
    return c.json({ error: 'Rate limit exceeded', retryAfterMs }, 429);
  }

  const row = isToken ? await db.getClientTokenById(id)
    : resource === 'tavily' ? await db.getTavilyKeyById(id) : await db.getBraveKeyById(id);
  if (!row) {
    await audit('not_found');
    return c.json({ error: isToken ? 'Token not found' : 'Key not found' }, 404);
  }
  const encrypted = 'tokenEncrypted' in row ? row.tokenEncrypted : row.keyEncrypted;
  const details = 'tokenPrefix' in row ? { tokenPrefix: row.tokenPrefix } : {};
  if (!encrypted) {
    await audit('non_recoverable', details);
    return c.json({
      error: 'Token cannot be revealed because it was created before token reveal support existed. Create a new token to enable reveal.',
    }, 409);
  }
  try {
    const value = await decrypt(new Uint8Array(encrypted), c.env.KEY_ENCRYPTION_SECRET);
    await audit('success', details);
    return c.json(isToken ? { token: value } : { apiKey: value });
  } catch {
    await audit('error');
    return c.json({ error: isToken ? 'Failed to reveal token' : 'Failed to decrypt key' }, 500);
  }
}
