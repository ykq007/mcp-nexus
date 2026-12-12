import { BraveRateGateTimeoutError } from './errors.js';

type Sleep = (ms: number) => Promise<void>;
type Now = () => number;

export class QueuedRateGate {
  private readonly minIntervalMs: number;
  private readonly sleep: Sleep;
  private readonly now: Now;
  private nextStartAtMs = 0;
  private tail: Promise<void> = Promise.resolve();

  constructor(opts: { minIntervalMs: number; sleep?: Sleep; now?: Now }) {
    this.minIntervalMs = Math.max(0, Math.floor(opts.minIntervalMs));
    this.sleep = opts.sleep ?? ((ms) => new Promise(resolve => setTimeout(resolve, ms)));
    this.now = opts.now ?? Date.now;
  }

  async run<T>(fn: () => Promise<T>, opts?: { maxWaitMs?: number }): Promise<T> {
    const previous = this.tail;
    let release!: () => void;
    const done = new Promise<void>(resolve => { release = resolve; });
    // Keep the predecessor in the chain even when this waiter expires first.
    this.tail = previous.then(() => done);
    try {
      await this.waitForSlot(previous, opts?.maxWaitMs);
      this.nextStartAtMs = this.now() + this.minIntervalMs;
      return await fn();
    } finally {
      release();
    }
  }

  private async waitForSlot(previous: Promise<void>, maxWaitMs?: number): Promise<void> {
    const budget = maxWaitMs !== undefined && Number.isFinite(maxWaitMs) ? Math.max(0, Math.floor(maxWaitMs)) : undefined;
    const deadline = budget === undefined ? Infinity : this.now() + budget;
    const expired = () => new BraveRateGateTimeoutError('Brave request queue timeout', { maxWaitMs: budget ?? 0 });
    if (budget === 0) throw expired();

    // The same budget covers both the preceding request and the spacing
    // delay, but not the provider operation once admitted.
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      const timeout = budget === undefined ? undefined : new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(expired()), budget);
      });
      const wait = (work: Promise<void>) => timeout ? Promise.race([work, timeout]) : work;
      await wait(previous);
      if (this.nextStartAtMs >= deadline) throw expired();
      const delay = this.nextStartAtMs - this.now();
      if (delay > 0) await wait(this.sleep(delay));
      if (this.now() >= deadline) throw expired();
    } finally {
      clearTimeout(timer);
    }
  }
}
