import { createHash, timingSafeEqual } from 'node:crypto';
import type { PrismaClient } from '@prisma/client';

type InvalidToken = { ok: false; error: string };
type ParsedToken = { ok: true; prefix: string; secret: string };
type ValidToken = { ok: true; clientTokenId: string; prefix: string; allowedTools: unknown; rateLimit: number | null };

export function parseClientToken(raw: string): ParsedToken | InvalidToken {
  const dot = raw.indexOf('.');
  if (dot <= 0 || dot === raw.length - 1) return { ok: false, error: 'Invalid token format' };
  return { ok: true, prefix: raw.slice(0, dot), secret: raw.slice(dot + 1) };
}

// Node HTTP and stdio must apply the same credential, expiry and scope checks.
// Only project the authentication fields. In particular, never load tokenEncrypted.
export async function validateClientToken(prisma: PrismaClient, raw: string): Promise<ValidToken | InvalidToken> {
  const parsed = parseClientToken(raw);
  if (!parsed.ok) return parsed;

  const record = await prisma.clientToken.findUnique({
    where: { tokenPrefix: parsed.prefix },
    select: {
      id: true, tokenPrefix: true, tokenHash: true, revokedAt: true,
      expiresAt: true, allowedTools: true, rateLimit: true
    }
  });

  // Verify the secret before disclosing the token's lifecycle status.
  const actual = createHash('sha256').update(parsed.secret, 'utf8').digest();
  if (!record || record.tokenHash.byteLength !== actual.byteLength || !timingSafeEqual(record.tokenHash, actual)) {
    return { ok: false, error: 'Invalid token' };
  }

  if (record.revokedAt) return { ok: false, error: 'Token revoked' };
  if (record.expiresAt && !(record.expiresAt.getTime() > Date.now())) {
    return { ok: false, error: 'Token expired' };
  }

  return {
    ok: true,
    clientTokenId: record.id,
    prefix: record.tokenPrefix,
    allowedTools: record.allowedTools,
    rateLimit: record.rateLimit
  };
}
