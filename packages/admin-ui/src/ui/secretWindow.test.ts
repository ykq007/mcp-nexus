import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openSecretWindow } from './secretWindow';

describe('temporary secret disclosure', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal('window', new EventTarget());
    vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each(['blur', 'pagehide', 'visibilitychange'])('discards a late result after %s', async (event) => {
    let finish!: (secret: string) => void;
    const pending = new Promise<string>((resolve) => { finish = resolve; });
    const show = vi.fn();
    const hide = vi.fn();
    const load = vi.fn((_signal: AbortSignal) => pending);
    openSecretWindow(load, 15_000, show, hide);

    if (event === 'visibilitychange') {
      Object.assign(document, { hidden: true });
      document.dispatchEvent(new Event(event));
      Object.assign(document, { hidden: false });
    } else {
      window.dispatchEvent(new Event(event));
    }
    finish('synthetic');
    await pending;
    expect(load.mock.calls[0][0].aborted).toBe(true);
    expect(show).not.toHaveBeenCalled();
    expect(hide).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('ticks only while visible and expires at the deadline', async () => {
    const show = vi.fn();
    const hide = vi.fn();
    const tick = vi.fn();
    openSecretWindow(async () => 'synthetic', 30_000, show, hide, tick);
    await vi.advanceTimersByTimeAsync(29_999);
    expect(show).toHaveBeenCalledWith('synthetic');
    expect(tick).toHaveBeenLastCalledWith(1);
    expect(hide).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    window.dispatchEvent(new Event('blur'));
    expect(hide).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('drops timers and listeners when the row is unmounted', async () => {
    const hide = vi.fn();
    const dispose = openSecretWindow(async () => 'synthetic', 15_000, vi.fn(), hide);
    await vi.advanceTimersByTimeAsync(1);
    dispose();
    window.dispatchEvent(new Event('blur'));
    await vi.advanceTimersByTimeAsync(15_000);
    expect(hide).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('closes after a failed load without exposing a value', async () => {
    const show = vi.fn();
    const hide = vi.fn();
    openSecretWindow(async () => { throw new Error('unavailable'); }, 15_000, show, hide);
    await vi.advanceTimersByTimeAsync(0);
    expect(hide).toHaveBeenCalledOnce();
    expect(show).not.toHaveBeenCalled();
  });
});
