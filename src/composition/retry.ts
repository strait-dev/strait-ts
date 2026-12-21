import { Effect, Result, Schedule } from "effect";

/**
 * Retry policy for {@link withRetry}.
 */
export type RetryOptions<TError = unknown> = {
  /** Number of total attempts including the first call. */
  readonly attempts?: number | undefined;
  /** Initial retry delay in milliseconds. */
  readonly delayMs?: number | undefined;
  /** Exponential backoff multiplier applied after each failed attempt. */
  readonly factor?: number | undefined;
  /** Upper bound for backoff delay in milliseconds. */
  readonly maxDelayMs?: number | undefined;
  /**
   * Jitter strategy applied to retry delays.
   *
   * - `"full"` -- randomizes delay between 0 and the computed backoff value
   *   to prevent thundering herd when many clients retry simultaneously.
   * - `"none"` -- uses the exact computed backoff value with no randomization.
   *
   * @default "full"
   */
  readonly jitter?: "full" | "none" | undefined;
  /** Predicate to decide whether a failure should be retried. */
  readonly shouldRetry?: (
    error: TError,
    context: { readonly attempt: number; readonly maxAttempts: number }
  ) => boolean;
  /** Optional AbortSignal to cancel retries. */
  readonly signal?: AbortSignal | undefined;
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

  const baseSchedule = Schedule.min([
    Schedule.exponential(`${delayMs} millis`, factor),
    Schedule.spaced(`${maxDelayMs} millis`),
  ]);

  const cappedSchedule = Schedule.max([
    baseSchedule,
    Schedule.recurs(retries),
  ]).pipe(Schedule.map(({ attempt }) => attempt));

  const jitteredSchedule = (
    jitter === "full" ? Schedule.jittered(cappedSchedule) : cappedSchedule
  ).pipe(Schedule.setInputType<TError>());

  if (options?.shouldRetry) {
    const predicate = options.shouldRetry;
    return jitteredSchedule.pipe(
      Schedule.while(({ input, attempt }) =>
        predicate(input, { attempt, maxAttempts })
      )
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
 * `Schedule.while` for the `shouldRetry` predicate.
 */
const retryEffect = <TOutput, TError>(
  operation: () => Promise<TOutput>,
  options?: RetryOptions<TError>
): Effect.Effect<TOutput, TError> => {
  const attempt = Effect.tryPromise({
    try: () => {
      if (options?.signal?.aborted) {
        throw (
          (options.signal.reason as Error | undefined) ??
          new Error("retry aborted")
        );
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
    Effect.result(retryEffect(operation, options))
  );
  if (Result.isFailure(result)) {
    throw result.failure;
  }
  return result.success;
};
