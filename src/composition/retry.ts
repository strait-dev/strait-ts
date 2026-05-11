import { Effect, Either, Schedule } from "effect";

/**
 * Retry policy for {@link withRetry}.
 */
export type RetryOptions<TError = unknown> = {
  /** Number of total attempts including the first call. */
  readonly attempts?: number;
  /** Initial retry delay in milliseconds. */
  readonly delayMs?: number;
  /** Exponential backoff multiplier applied after each failed attempt. */
  readonly factor?: number;
  /** Upper bound for backoff delay in milliseconds. */
  readonly maxDelayMs?: number;
  /**
   * Jitter strategy applied to retry delays.
   *
   * - `"full"` -- randomizes delay between 0 and the computed backoff value
   *   to prevent thundering herd when many clients retry simultaneously.
   * - `"none"` -- uses the exact computed backoff value with no randomization.
   *
   * @default "full"
   */
  readonly jitter?: "full" | "none";
  /** Predicate to decide whether a failure should be retried. */
  readonly shouldRetry?: (
    error: TError,
    context: { readonly attempt: number; readonly maxAttempts: number }
  ) => boolean;
  /** Optional AbortSignal to cancel retries. */
  readonly signal?: AbortSignal;
};

/**
 * Builds an Effect retry schedule from the provided options.
 *
 * Combines exponential backoff, jitter, attempt limits, and a
 * caller-supplied `shouldRetry` predicate into a single
 * {@link Schedule.Schedule}.
 *
 * Exported so the HTTP client can reuse the same schedule shape for
 * `TransportError` retry without re-deriving the primitives.
 */
export const buildRetrySchedule = <TError>(
  options?: RetryOptions<TError>
): Schedule.Schedule<number, TError> => {
  const maxAttempts = Math.max(1, options?.attempts ?? 3);
  const retries = maxAttempts - 1;
  const delayMs = options?.delayMs ?? 250;
  const factor = options?.factor ?? 2;
  const maxDelayMs = options?.maxDelayMs ?? 30_000;
  const jitter = options?.jitter ?? "full";

  const baseSchedule = Schedule.exponential(`${delayMs} millis`, factor).pipe(
    Schedule.either(Schedule.spaced(`${maxDelayMs} millis`)),
    Schedule.map(() => 0 as number)
  );

  const cappedSchedule = Schedule.intersect(
    baseSchedule,
    Schedule.recurs(retries)
  ).pipe(Schedule.map(([, n]) => n));

  const jitteredSchedule =
    jitter === "full" ? Schedule.jittered(cappedSchedule) : cappedSchedule;

  if (options?.shouldRetry) {
    const predicate = options.shouldRetry;
    let attempt = 0;
    return jitteredSchedule.pipe(
      Schedule.whileInput((error: TError) => {
        attempt++;
        return predicate(error, { attempt, maxAttempts });
      })
    );
  }

  return jitteredSchedule;
};

/**
 * Wraps an effectful operation with retry logic using the provided
 * {@link RetryOptions}.
 *
 * The Effect-based internal uses `Schedule.exponential` for backoff,
 * `Schedule.jittered` for thundering-herd prevention, and
 * `Schedule.whileInput` for the `shouldRetry` predicate.
 */
const retryEffect = <TOutput, TError>(
  operation: () => Promise<TOutput>,
  options?: RetryOptions<TError>
): Effect.Effect<TOutput, TError> => {
  const attempt = Effect.tryPromise({
    try: () => {
      if (options?.signal?.aborted) {
        throw (options.signal.reason as Error) ?? new Error("retry aborted");
      }
      return operation();
    },
    catch: (error) => error as TError,
  });

  return attempt.pipe(Effect.retry(buildRetrySchedule(options)));
};

/**
 * Executes an async operation with exponential backoff retries.
 *
 * Throws the last observed error when retries are exhausted or when
 * `shouldRetry` returns `false`.
 *
 * @param operation - The async function to execute and potentially retry.
 * @param options - Retry policy configuration.
 * @returns The successful result of `operation`.
 *
 * @example
 * ```ts
 * const data = await withRetry(
 *   () => fetch("https://api.example.com/data").then((r) => r.json()),
 *   { attempts: 5, delayMs: 500, factor: 2, jitter: "full" },
 * );
 * ```
 */
export const withRetry = async <TOutput, TError = unknown>(
  operation: () => Promise<TOutput>,
  options?: RetryOptions<TError>
): Promise<TOutput> => {
  const result = await Effect.runPromise(
    Effect.either(retryEffect(operation, options))
  );
  if (Either.isLeft(result)) {
    throw result.left;
  }
  return result.right;
};
