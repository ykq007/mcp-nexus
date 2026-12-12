import { describe, expect, it, vi } from 'vitest';

import { QueuedRateGate } from '../src/brave/rateGate.js';

describe('QueuedRateGate', () => {
  it('enforces a minimum interval between starts', async () => {
    vi.useFakeTimers();
    try {
      const gate = new QueuedRateGate({ minIntervalMs: 1000 });
      const starts: number[] = [];

      const p1 = gate.run(async () => {
        starts.push(Date.now());
        return 1;
      });
      const p2 = gate.run(async () => {
        starts.push(Date.now());
        return 2;
      });
      const p3 = gate.run(async () => {
        starts.push(Date.now());
        return 3;
      });

      await vi.runAllTimersAsync();
      await expect(Promise.all([p1, p2, p3])).resolves.toEqual([1, 2, 3]);

      expect(starts).toHaveLength(3);
      expect(starts[1]! - starts[0]!).toBeGreaterThanOrEqual(1000);
      expect(starts[2]! - starts[1]!).toBeGreaterThanOrEqual(1000);
    } finally {
      vi.useRealTimers();
    }
  });

  it('fails when maxWaitMs is exceeded', async () => {
    vi.useFakeTimers();
    try {
      const gate = new QueuedRateGate({ minIntervalMs: 1000 });

      const p1 = gate.run(async () => {
        await new Promise((r) => setTimeout(r, 10_000));
        return 'ok';
      });

      const p2 = gate.run(async () => 'late', { maxWaitMs: 500 });
      const p2Expectation = expect(p2).rejects.toMatchObject({ name: 'BraveRateGateTimeoutError' });

      await vi.advanceTimersByTimeAsync(600);
      await p2Expectation;

      // Ensure the queue still drains.
      await vi.runAllTimersAsync();
      await expect(p1).resolves.toBe('ok');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('QueuedRateGate lifetimes', () => {
  it('rejects work that cannot clear the spacing delay within its budget', async () => {
    let now = 0;
    const sleep = vi.fn(async (ms: number) => { now += ms; });
    const gate = new QueuedRateGate({ minIntervalMs: 100, now: () => now, sleep });
    await gate.run(async () => undefined);
    const late = vi.fn(async () => 'late');
    await expect(gate.run(late, { maxWaitMs: 10 })).rejects.toMatchObject({ maxWaitMs: 10 });
    expect(late).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
    await expect(gate.run(async () => 'ok', { maxWaitMs: 101 })).resolves.toBe('ok');
    expect(sleep).toHaveBeenCalledTimes(1);
    expect(sleep).toHaveBeenCalledWith(100);
  });

  it('releases the next waiter when a delay rejects or an admitted request throws', async () => {
    const sleep = vi.fn(async () => {}).mockRejectedValueOnce(new Error('delay interrupted'));
    const gate = new QueuedRateGate({ minIntervalMs: 100, now: () => 0, sleep });
    await expect(gate.run(async () => { throw new Error('provider'); })).rejects.toThrow('provider');
    await expect(gate.run(async () => 'never')).rejects.toThrow('delay interrupted');
    await expect(gate.run(async () => 'next')).resolves.toBe('next');
  });

  it('expiring the middle of the queue cannot let its successor jump the active request', async () => {
    vi.useFakeTimers();
    try {
      const gate = new QueuedRateGate({ minIntervalMs: 0 });
      const first = gate.run(async () => new Promise<void>(resolve => setTimeout(resolve, 100)));
      const middle = expect(gate.run(async () => 'late', { maxWaitMs: 5 })).rejects.toMatchObject({ maxWaitMs: 5 });
      const last = vi.fn(async () => 'last');
      const done = gate.run(last, { maxWaitMs: 150 });
      await vi.advanceTimersByTimeAsync(10);
      await middle;
      expect(last).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(90);
      await first;
      await expect(done).resolves.toBe('last');
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});
