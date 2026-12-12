import { isNonBlank, isObject, isPositiveInt } from '../utils/validation.js';

function isScope(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(isNonBlank);
}

// D1 stores JSON text. Only an unset column grants unrestricted access.
// A damaged value must never widen a token's scope.
export function readToolScope(value: string | null | undefined): string[] | null {
  if (value == null) return null;
  try {
    const tools: unknown = JSON.parse(value);
    return isScope(tools) ? tools : [];
  } catch {
    return [];
  }
}

type TokenInput = {
  description?: string;
  expiresAt?: string;
  rateLimit: number | null;
  allowedTools: string[] | null;
};

// Keep the original Worker input (absolute expiry, numeric rate) alongside the
// Admin Console input (relative expiry, requestsPerMinute). Never silently fall
// back to an unrestricted token when the caller asks for a restriction.
export function parseTokenInput(body: Record<string, unknown>): TokenInput | { error: string } {
  const { description, allowedTools, expiresAt, expiresInSeconds, rateLimit } = body;
  if (description != null && typeof description !== 'string') {
    return { error: 'description must be a string' };
  }
  if (allowedTools != null && !isScope(allowedTools)) {
    return { error: 'allowedTools must be an array of tool names' };
  }
  const rpm = isObject(rateLimit) ? rateLimit.requestsPerMinute : rateLimit;
  if (rateLimit != null && !isPositiveInt(rpm)) {
    return { error: 'rateLimit must be a positive integer' };
  }

  let expiry: string | undefined;
  if (expiresAt != null) {
    if (expiresInSeconds != null || !isNonBlank(expiresAt) || !Number.isFinite(Date.parse(expiresAt))) {
      return { error: 'Provide a valid expiresAt or expiresInSeconds, not both' };
    }
    expiry = expiresAt;
  } else if (expiresInSeconds != null) {
    if (!isPositiveInt(expiresInSeconds)) return { error: 'expiresInSeconds must be a positive integer' };
    const date = new Date(Date.now() + expiresInSeconds * 1000);
    if (!Number.isFinite(date.getTime())) return { error: 'expiresInSeconds is out of range' };
    expiry = date.toISOString();
  }
  return {
    description: description ?? undefined,
    expiresAt: expiry,
    rateLimit: isPositiveInt(rpm) ? rpm : null,
    allowedTools: allowedTools ?? null,
  };
}
