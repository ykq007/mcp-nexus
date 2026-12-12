/**
 * Reveal — shared secret-reveal affordance.
 *
 * Two variants:
 *   - "key"   → masked → reveal → cleartext in mono well + copy; auto-hide
 *               after 15s or on blur/tab-hidden.
 *   - "token" → same as key PLUS a 30s countdown bar + aria-live region +
 *               auto-clear on blur/hidden/timeout. Used in the token reveal
 *               flow (table row button → modal/inline reveal).
 *
 * Public API is kept stable so KeyRevealCell and TokensPage call it directly.
 */

import { useEffect, useRef, useState } from 'react';
import { CopyButton } from './CopyButton';
import { IconButton } from './IconButton';
import { IconEye, IconEyeOff } from './icons';
import { openSecretWindow } from './secretWindow';

type LoadSecret = (signal: AbortSignal) => Promise<string>;
type RevealState = 'idle' | 'loading' | 'revealed';

function useSecretReveal(load: LoadSecret, durationMs: number, countdown = false) {
  const [state, setState] = useState<RevealState>('idle');
  const [cleartext, setCleartext] = useState<string | null>(null);
  const [remaining, setRemaining] = useState(0);
  const dispose = useRef<(() => void) | null>(null);

  useEffect(() => () => dispose.current?.(), []);

  function clearReveal() {
    dispose.current?.();
    dispose.current = null;
    setState('idle');
    setCleartext(null);
  }

  function handleReveal() {
    dispose.current?.();
    setState('loading');
    dispose.current = openSecretWindow(load, durationMs, (secret) => {
      setCleartext(secret);
      setRemaining(Math.ceil(durationMs / 1000));
      setState('revealed');
    }, clearReveal, countdown ? setRemaining : undefined);
  }

  return { state, cleartext, remaining, clearReveal, handleReveal };
}

/* -------------------------------------------------------------------------- */
/*  Key reveal (inline table cell)                                             */
/* -------------------------------------------------------------------------- */

interface KeyRevealProps {
  /** Currently masked key string (e.g. "tvly-****…****") */
  maskedValue: string;
  /** Called when the user requests reveal; must return the cleartext. */
  onReveal: LoadSecret;
  /** Auto-hide after N ms. Defaults to 15 000 (15s). */
  autoHideMs?: number;
  /** Accessible label for the copy action */
  copyLabel?: string;
}

export function KeyReveal({ maskedValue, onReveal, autoHideMs = 15_000, copyLabel = 'Copy key' }: KeyRevealProps) {
  const { state, cleartext, clearReveal, handleReveal } = useSecretReveal(onReveal, autoHideMs);
  const revealed = state === 'revealed';

  return (
    <div className="keyReveal">
      <div className="keyRevealValue" data-revealed={revealed}>
        <span className="keyReveal__text mono">
          {revealed && cleartext ? cleartext : maskedValue}
        </span>
      </div>
      <div className="keyReveal__actions">
        {/* CopyButton is always rendered (disabled/hidden when not revealed)
            so tests and screen-readers see a stable DOM. */}
        <span
          style={{
            visibility: revealed && cleartext ? 'visible' : 'hidden',
            pointerEvents: revealed && cleartext ? 'auto' : 'none'
          }}
        >
          <CopyButton
            text={cleartext ?? ''}
            variant="primary"
            label={copyLabel}
            disabled={!revealed || !cleartext}
            className="btn--icon btn--sm"
          />
        </span>
        <IconButton
          icon={revealed ? <IconEyeOff /> : <IconEye />}
          onClick={revealed ? clearReveal : handleReveal}
          loading={state === 'loading'}
          size="sm"
          aria-label={revealed ? 'Hide key' : 'Reveal key'}
          title={revealed ? 'Hide key' : 'Reveal key'}
        />
      </div>
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  Token reveal (30s countdown variant)                                       */
/* -------------------------------------------------------------------------- */

interface TokenRevealProps {
  /** Called to get the cleartext token. */
  onReveal: LoadSecret;
  /** Window duration in seconds. Defaults to 30. */
  windowSecs?: number;
  /** Label for the reveal button trigger. */
  triggerLabel?: string;
  /** Label for the copy button. */
  copyLabel?: string;
  /** Called when cleartext was copied. */
  onCopied?: () => void;
}

export function TokenReveal({
  onReveal,
  windowSecs = 30,
  triggerLabel = 'Reveal token',
  copyLabel = 'Copy token',
  onCopied
}: TokenRevealProps) {
  const { state, cleartext, remaining, clearReveal, handleReveal } =
    useSecretReveal(onReveal, windowSecs * 1000, true);

  if (state === 'idle' || state === 'loading') {
    return (
      <button
        type="button"
        className="btn btn--sm"
        onClick={handleReveal}
        disabled={state === 'loading'}
      >
        <IconEye />
        {state === 'loading' ? 'Revealing…' : triggerLabel}
      </button>
    );
  }

  const pct = (remaining / windowSecs) * 100;

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 'var(--space-2)' }}>
      {/* Token text announced once when revealed; no per-second spam */}
      <div className="tokenWell" aria-live="polite" aria-label="Revealed token">
        {cleartext}
      </div>

      {/* Countdown bar — progressbar role gives value, no aria-live on ticking text */}
      <div className="revealCountdown">
        <div
          className="revealCountdownBar"
          role="progressbar"
          aria-valuenow={remaining}
          aria-valuemin={0}
          aria-valuemax={windowSecs}
          aria-label={`Token visible for ${remaining} more seconds`}
        >
          <div
            className="revealCountdownFill"
            style={{ width: `${pct}%` }}
          />
        </div>
        {/* Plain text — not aria-live so it doesn't announce every second */}
        <span className="revealCountdownLabel" aria-hidden="true">{remaining}s</span>
      </div>

      <div style={{ display: 'flex', gap: 'var(--space-2)', alignItems: 'center' }}>
        <CopyButton
          text={cleartext ?? ''}
          variant="primary"
          label={copyLabel}
          buttonText={copyLabel}
          onCopied={onCopied}
        />
        <button type="button" className="btn btn--sm btn--ghost" onClick={clearReveal}>
          <IconEyeOff />
          Hide
        </button>
      </div>
    </div>
  );
}
