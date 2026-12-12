import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { parseClientToken, validateClientToken } from '../dist/index.js';

const token = 'mcp_demo.synthetic';
const record = {
  id: 'example', tokenPrefix: 'mcp_demo', tokenHash: createHash('sha256').update('synthetic').digest(),
  revokedAt: null, expiresAt: null, allowedTools: ['tavily_search'], rateLimit: 12
};

function db(result) {
  return {
    clientToken: {
      async findUnique({ where, select }) {
        assert.deepEqual(where, { tokenPrefix: record.tokenPrefix });
        assert.deepEqual(Object.keys(select).sort(), Object.keys(record).sort());
        return result;
      }
    }
  };
}

test('rejects malformed credentials without a lookup', async () => {
  for (const raw of ['', 'prefix', '.secret', 'prefix.']) {
    assert.deepEqual(await validateClientToken({}, raw), { ok: false, error: 'Invalid token format' });
  }
  assert.deepEqual(parseClientToken('prefix.a.b'), { ok: true, prefix: 'prefix', secret: 'a.b' });
});

test('projects only identity, scope and rate limit for a valid token', async () => {
  const result = await validateClientToken(db(record), token);
  assert.deepEqual(result, {
    ok: true, clientTokenId: 'example', prefix: 'mcp_demo', allowedTools: ['tavily_search'], rateLimit: 12
  });
});

test('unknown prefix, invalid hash length and wrong secret give the same result, even on revoked tokens', async () => {
  for (const row of [null, { ...record, tokenHash: new Uint8Array(5) }, { ...record, revokedAt: new Date(0) }]) {
    assert.deepEqual(await validateClientToken(db(row), 'mcp_demo.incorrect'), { ok: false, error: 'Invalid token' });
  }
});

test('checks revocation and expiry including invalid dates before accepting credentials', async () => {
  assert.deepEqual(await validateClientToken(db({ ...record, revokedAt: new Date(0) }), token),
    { ok: false, error: 'Token revoked' });
  for (const expiresAt of [new Date(0), new Date(), new Date(NaN)]) {
    assert.deepEqual(await validateClientToken(db({ ...record, expiresAt }), token),
      { ok: false, error: 'Token expired' });
  }
});
