// One lifetime starts *before* the request. Leaving the tab during a slow
// reveal must be just as effective as hiding an already visible value.
export function openSecretWindow(
  load: (signal: AbortSignal) => Promise<string>,
  durationMs: number,
  show: (secret: string) => void,
  hide: () => void,
  tick?: (seconds: number) => void
): () => void {
  const controller = new AbortController();
  const { signal } = controller;
  let timeout: ReturnType<typeof setTimeout> | undefined;
  let countdown: ReturnType<typeof setInterval> | undefined;

  function dispose() {
    controller.abort();
    clearTimeout(timeout);
    clearInterval(countdown);
  }

  function close() {
    if (signal.aborted) return;
    dispose();
    hide();
  }

  window.addEventListener('blur', close, { signal });
  window.addEventListener('pagehide', close, { signal });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) close();
  }, { signal });

  async function reveal() {
    try {
      if (document.hidden) return close();
      const secret = await load(signal);
      if (signal.aborted) return;
      if (document.hidden || !secret) return close();
      const deadline = Date.now() + durationMs;
      show(secret);
      timeout = setTimeout(close, durationMs);
      if (tick) {
        countdown = setInterval(() => {
          const seconds = Math.ceil((deadline - Date.now()) / 1000);
          if (seconds <= 0) close();
          else tick(seconds);
        }, 1000);
      }
    } catch {
      close();
    }
  }

  void reveal();
  return dispose;
}
