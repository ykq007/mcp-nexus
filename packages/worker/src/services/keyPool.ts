import { decrypt } from '../crypto/crypto.js';
import type { D1Client } from '../db/d1.js';
import type { Settings } from './settings.js';
import { ProviderError } from './upstream.js';

export type Pool = { db: D1Client; secret: string; settings: Settings; signal?: AbortSignal };

// All modes (including fallback and combined) apply the same provider-specific
// key policy. A missing key is different from an empty result set.
export async function withKey<T>(
  pool: Pool,
  provider: 'tavily' | 'brave',
  run: (key: string) => Promise<T>,
  cooldownMs = 60_000,
): Promise<T | null> {
  const { db, settings, secret, signal } = pool;
  if (signal?.aborted) throw new ProviderError(499, 'Request cancelled');
  const key = provider === 'tavily'
    ? await db.takeTavilyKey(settings.tavilyKeySelectionStrategy)
    : await db.takeBraveKey();
  if (!key) return null;
  const apiKey = await decrypt(new Uint8Array(key.keyEncrypted), secret);
  try {
    return await run(apiKey);
  } catch (error) {
    if (error instanceof ProviderError) {
      if (error.status === 401 || error.status === 403) {
        if (provider === 'tavily') await db.updateTavilyKey(key.id, { status: 'invalid' }, true);
        else await db.updateBraveKey(key.id, { status: 'invalid' }, true);
      } else if (provider === 'tavily' && error.status === 429) {
        await db.updateTavilyKey(key.id, {
          status: 'cooldown', cooldownUntil: new Date(Date.now() + cooldownMs).toISOString(),
        }, true);
      }
    }
    throw error;
  }
}
