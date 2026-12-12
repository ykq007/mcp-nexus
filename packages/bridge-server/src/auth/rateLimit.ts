type Bucket = { count: number; resetAtMs: number };

export function configuredLimit(raw: string | undefined, fallback: number): number {
  const limit = Number(raw);
  return Number.isSafeInteger(limit) && limit > 0 ? limit : fallback;
}

export class FixedWindowRateLimiter {
  private readonly buckets = new Map<string, Bucket>();
  private nextSweep = 0;

  constructor(private readonly options: { maxPerWindow: number; windowMs: number }) {}

  // Overrides share the original bucket, even when a limit changes mid-window.
  check(key: string, now = Date.now(), limit = this.options.maxPerWindow): { ok: true } | { ok: false; retryAfterMs: number } {
    if (now >= this.nextSweep) {
      for (const [id, bucket] of this.buckets) {
        if (bucket.resetAtMs <= now) this.buckets.delete(id);
      }
      this.nextSweep = now + this.options.windowMs;
    }
    let bucket = this.buckets.get(key);
    if (!bucket || now >= bucket.resetAtMs) {
      bucket = { count: 0, resetAtMs: now + this.options.windowMs };
      this.buckets.set(key, bucket);
    }
    if (bucket.count >= limit) return { ok: false, retryAfterMs: bucket.resetAtMs - now };
    bucket.count += 1;
    return { ok: true };
  }

  tryAcquire(key: string): boolean {
    return this.check(key).ok;
  }
}
