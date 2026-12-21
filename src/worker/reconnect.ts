/** Backoff configuration for the reconnect loop. */
export type BackoffConfig = {
  readonly initialDelayMs: number;
  readonly maxDelayMs: number;
  readonly multiplier: number;
  readonly jitter: number;
  /**
   * Maximum reconnect attempts before giving up.
   *
   * `undefined` means retry forever (the historical behavior). Set this
   * to bound recovery from a long control-plane outage and surface a
   * permanent-failure signal to the caller.
   */
  readonly maxAttempts?: number | undefined;
};

/** Default exponential-backoff curve: 1s, 2s, 4s, 8s, ..., capped at 30s. */
export const DEFAULT_BACKOFF: BackoffConfig = {
  initialDelayMs: 1000,
  maxDelayMs: 30_000,
  multiplier: 2,
  jitter: 0.25,
};

/**
 * Computes the delay (ms) for `attempt` (0-indexed). Applies exponential
 * growth, caps at `maxDelayMs`, and adds symmetric jitter `jitter` (e.g.
 * 0.25 → ±25%) so reconnecting workers don't thunder.
 *
 * @param attempt - Reconnect attempt count, starting at 0 for the first
 *   reconnect after a connection loss.
 * @param config - Backoff curve. Defaults to {@link DEFAULT_BACKOFF}.
 */
export const computeBackoffMs = (
  attempt: number,
  config: BackoffConfig = DEFAULT_BACKOFF,
  random: () => number = Math.random
): number => {
  const safeAttempt = Math.max(0, attempt);
  const raw = config.initialDelayMs * config.multiplier ** safeAttempt;
  const capped = Math.min(raw, config.maxDelayMs);
  const jitterRange = capped * config.jitter;
  const offset = (random() * 2 - 1) * jitterRange;
  return Math.max(0, Math.round(capped + offset));
};
