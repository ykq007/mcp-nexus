type TokenRequest = {
  description: string | null;
  expiresAt: Date | null;
  allowedTools: string[] | undefined;
  rateLimit: number | null;
};

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function isToolList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(name => typeof name === 'string' && name.length > 0 && name.trim() === name);
}

export function parseTokenRequest(input: unknown, now = Date.now()):
  | { ok: true; data: TokenRequest }
  | { ok: false; error: string } {
  if (!isObject(input)) return { ok: false, error: 'Token settings must be an object' };
  const { description, allowedTools, rateLimit, expiresInSeconds, expiresAt } = input;
  if (description != null && typeof description !== 'string') {
    return { ok: false, error: 'description must be text' };
  }
  if (allowedTools != null && !isToolList(allowedTools)) {
    return { ok: false, error: 'allowedTools must be a list of tool names' };
  }

  // The console sends an object. Existing API clients send the integer directly.
  const rpm = isObject(rateLimit) ? rateLimit.requestsPerMinute : rateLimit;
  if (rateLimit != null && (typeof rpm !== 'number' || !Number.isSafeInteger(rpm) || rpm <= 0 || rpm > 2_147_483_647)) {
    return { ok: false, error: 'rateLimit must specify a positive integer requestsPerMinute' };
  }

  let expiry: Date | null = null;
  if (expiresInSeconds != null) {
    if (expiresAt != null || typeof expiresInSeconds !== 'number' || !Number.isSafeInteger(expiresInSeconds) || expiresInSeconds <= 0) {
      return { ok: false, error: 'Provide a positive integer expiresInSeconds or an expiresAt date, not both' };
    }
    expiry = new Date(now + expiresInSeconds * 1000);
  } else if (expiresAt != null) {
    if (typeof expiresAt !== 'string') return { ok: false, error: 'expiresAt must be a date string' };
    expiry = new Date(expiresAt);
  }
  if (expiry && !(expiry.getTime() > now)) return { ok: false, error: 'Expiry must be a valid future date' };

  return {
    ok: true,
    data: {
      description: description ?? null,
      expiresAt: expiry,
      // null/missing = unrestricted. Preserve [] as an explicit deny-all.
      allowedTools: allowedTools ?? undefined,
      rateLimit: typeof rpm === 'number' ? rpm : null
    }
  };
}

export function storedTools(input: unknown): string[] | null {
  if (input == null) return null;
  if (typeof input === 'string') {
    try { input = JSON.parse(input); } catch { return []; }
  }
  return isToolList(input) ? input : [];
}
