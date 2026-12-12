import { describe, it, expect } from 'vitest';
import { configuredLimit, FixedWindowRateLimiter } from '../src/auth/rateLimit.js';

describe('fixed-window quota', () => {
  it('counts overrides in one window and expires each client independently', () => {
    const limiter = new FixedWindowRateLimiter({ maxPerWindow: 10, windowMs: 60 });
    expect(limiter.check('a', 10, 2)).toEqual({ ok: true });
    expect(limiter.check('a', 20, 1)).toEqual({ ok: false, retryAfterMs: 50 });
    expect(limiter.check('a', 25, 2)).toEqual({ ok: true });
    expect(limiter.check('b', 50, 1)).toEqual({ ok: true });
    expect(limiter.check('a', 70, 1)).toEqual({ ok: true });
    expect(limiter.check('b', 70, 1)).toEqual({ ok: false, retryAfterMs: 40 });
  });

  it('does not disable quotas on malformed configuration', () => {
    for (const value of ['NaN', '-1', '0', '', '0.5', 'infinity', undefined]) {
      expect(configuredLimit(value, 60)).toBe(60);
    }
    expect(configuredLimit('27', 60)).toBe(27);
  });
});
