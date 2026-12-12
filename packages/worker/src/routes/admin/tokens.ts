import { Hono } from 'hono';

import type { Env } from '../../env.js';
import { D1Client, generateId } from '../../db/d1.js';
import { encrypt, generateToken } from '../../crypto/crypto.js';
import { parseTokenInput, readToolScope } from '../../middleware/tokenPolicy.js';
import { readBody } from './request.js';
import { reveal } from './reveal.js';

export const tokens = new Hono<{ Bindings: Env }>();

tokens.get('/tokens', async c => {
  const rows = await new D1Client(c.env.DB).getClientTokens();
  return c.json(rows.map(t => ({
    id: t.id,
    description: t.description,
    tokenPrefix: t.tokenPrefix,
    scopesJson: t.scopesJson,
    allowedTools: readToolScope(t.allowedTools),
    rateLimit: t.rateLimit == null ? null : { requestsPerMinute: t.rateLimit },
    expiresAt: t.expiresAt,
    revokedAt: t.revokedAt,
    createdAt: t.createdAt,
  })));
});

tokens.post('/tokens', async c => {
  const body = await readBody(c);
  if (!body) return c.json({ error: 'Invalid request parameters' }, 400);
  const input = parseTokenInput(body);
  if ('error' in input) return c.json(input, 400);

  const { description, expiresAt, allowedTools, rateLimit } = input;
  const token = generateToken(32);
  const tokenPrefix = token.substring(0, 8);
  const id = generateId();
  const tokenHash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token));
  const tokenEncrypted = await encrypt(token, c.env.KEY_ENCRYPTION_SECRET);

  await new D1Client(c.env.DB).createClientToken({
    id, description, tokenPrefix, tokenHash, tokenEncrypted: tokenEncrypted.buffer,
    expiresAt, rateLimit, allowedTools: allowedTools === null ? null : JSON.stringify(allowedTools),
  });
  return c.json({ id, token, tokenPrefix, description, expiresAt }, 201);
});

tokens.get('/tokens/:id/reveal', c => reveal(c, c.req.param('id'), 'token'));

for (const [method, path] of [['DELETE', '/tokens/:id'], ['POST', '/tokens/:id/revoke']] as const) {
  tokens.on(method, path, async c => {
    await new D1Client(c.env.DB).revokeClientToken(c.req.param('id'));
    return c.json({ success: true });
  });
}
