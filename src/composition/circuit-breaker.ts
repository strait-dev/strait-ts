import { Schema } from "effect";

/**
 * Error thrown when an operation is rejected because the circuit breaker
 * is in the `open` state.
 */
export class CircuitBreakerOpenError extends Schema.TaggedError<
  CircuitBreakerOpenError,
  { readonly brand: unique symbol }
>()("CircuitBreakerOpenError", {
  message: Schema.String,
  consecutiveFailures: Schema.Number,
  lastFailureAt: Schema.optional(Schema.Number),
}) {}

/**
 * Configuration for {@link createCircuitBreaker}.
 */
export type CircuitBreakerOptions = {
  /**
   * Number of consecutive failures before the circuit opens.
   *
   * @default 5
   */
  readonly failureThreshold?: number | undefined;
  /**
   * Time in milliseconds before the circuit transitions from `open` to
   * `half-open`, allowing a probe request.
   *
   * @default 30_000
   */
  readonly resetTimeoutMs?: number | undefined;
  /**
   * Maximum probe requests allowed in `half-open` state. If all probes
   * fail, the circuit re-opens immediately.
   *
   * @default 1
   */
  readonly halfOpenMaxAttempts?: number | undefined;
};

/** Current state of the circuit breaker. */
export type CircuitBreakerState = "closed" | "half-open" | "open";

/**
 * A circuit breaker that wraps async operations with failure tracking
 * and automatic recovery.
 *
 * Note: This implementation is designed for single-threaded JavaScript
 * runtimes. State transitions are safe across `await` boundaries in
 * Node.js/Bun but are not atomic for truly parallel execution.
 */
export type CircuitBreaker = {
  /** Returns the current circuit state. */
  readonly state: () => CircuitBreakerState;
  /**
   * Executes `fn` if the circuit allows it. Throws
   * {@link CircuitBreakerOpenError} when the circuit is open.
   */
  readonly execute: <T>(fn: () => Promise<T>) => Promise<T>;
  /** Manually resets the circuit to the closed state. */
  readonly reset: () => void;
  /** Returns the number of consecutive failures. */
  readonly failures: () => number;
};

/**
 * Creates a circuit breaker with configurable failure threshold,
 * reset timeout, and half-open probe limits.
 *
 * State transitions:
 * - `closed` -> `open`: after `failureThreshold` consecutive failures
 * - `open` -> `half-open`: after `resetTimeoutMs` elapses
 * - `half-open` -> `closed`: on first success
 * - `half-open` -> `open`: on any failure (immediate)
 *
 * @param options - Circuit breaker configuration.
 * @returns A {@link CircuitBreaker} instance.
 *
 * @example
 * ```ts
 * const breaker = createCircuitBreaker({ failureThreshold: 3, resetTimeoutMs: 10_000 });
 *
 * try {
 *   const result = await breaker.execute(() => fetch("https://api.example.com/data"));
 * } catch (e) {
 *   if (e instanceof CircuitBreakerOpenError) {
 *     // Circuit is open, back off
 *   }
 * }
 * ```
 */
export const createCircuitBreaker = (
  options?: CircuitBreakerOptions
): CircuitBreaker => {
  const failureThreshold = options?.failureThreshold ?? 5;
  const resetTimeoutMs = options?.resetTimeoutMs ?? 30_000;
  const halfOpenMaxAttempts = options?.halfOpenMaxAttempts ?? 1;

  let currentState: CircuitBreakerState = "closed";
  let consecutiveFailures = 0;
  let lastFailureAt: number | undefined;
  let halfOpenAttempts = 0;

  const shouldTransitionToHalfOpen = (): boolean =>
    currentState === "open" &&
    lastFailureAt !== undefined &&
    Date.now() - lastFailureAt >= resetTimeoutMs;

  const maybeTransitionToHalfOpen = () => {
    if (shouldTransitionToHalfOpen()) {
      currentState = "half-open";
      halfOpenAttempts = 0;
    }
  };

  const recordSuccess = () => {
    consecutiveFailures = 0;
    lastFailureAt = undefined;
    halfOpenAttempts = 0;
    currentState = "closed";
  };

  const recordFailure = () => {
    consecutiveFailures += 1;
    lastFailureAt = Date.now();

    if (currentState === "half-open") {
      // Any failure in half-open immediately re-opens the circuit
      currentState = "open";
    } else if (consecutiveFailures >= failureThreshold) {
      currentState = "open";
    }
  };

  return {
    state: () => {
      maybeTransitionToHalfOpen();
      return currentState;
    },

    execute: async <T>(fn: () => Promise<T>): Promise<T> => {
      maybeTransitionToHalfOpen();

      if (currentState === "open") {
        throw new CircuitBreakerOpenError({
          message: `Circuit breaker is open after ${consecutiveFailures} consecutive failures`,
          consecutiveFailures,
          lastFailureAt,
        });
      }

      if (currentState === "half-open") {
        halfOpenAttempts += 1;
        if (halfOpenAttempts > halfOpenMaxAttempts) {
          currentState = "open";
          throw new CircuitBreakerOpenError({
            message: `Circuit breaker re-opened: ${halfOpenAttempts} half-open probes exhausted`,
            consecutiveFailures,
            lastFailureAt,
          });
        }
      }

      try {
        const result = await fn();
        recordSuccess();
        return result;
      } catch (error) {
        recordFailure();
        throw error;
      }
    },

    reset: () => {
      currentState = "closed";
      consecutiveFailures = 0;
      lastFailureAt = undefined;
      halfOpenAttempts = 0;
    },

    failures: () => consecutiveFailures,
  };
};
