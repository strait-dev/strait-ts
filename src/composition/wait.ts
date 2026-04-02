import { Duration, Effect, Either } from "effect";

import { TimeoutError } from "../errors";

/**
 * Set of run status values that indicate the run has finished and will
 * not transition further. Used by {@link waitForRun} and
 * `subscribeToRun` to detect completion.
 */
export const terminalRunStatuses = new Set([
  "completed",
  "failed",
  "timed_out",
  "crashed",
  "system_failed",
  "canceled",
  "expired",
  "dead_letter",
]);

/**
 * Polling policy for {@link waitForRun}.
 */
export type WaitForRunOptions = {
  /** Maximum wait time before timing out. */
  readonly timeoutMs?: number;
  /** Initial polling delay in milliseconds. */
  readonly initialDelayMs?: number;
  /** Maximum polling delay in milliseconds. */
  readonly maxDelayMs?: number;
  /** Exponential backoff multiplier for polling delay. */
  readonly factor?: number;
  /** Optional custom terminal-status predicate. */
  readonly isTerminal?: (status: string | undefined) => boolean;
  /** Optional AbortSignal to cancel polling. */
  readonly signal?: AbortSignal;
};

type RunStatusResponse = {
  readonly status?: string;
};

type RunFetcher<TRun extends RunStatusResponse> = (input: {
  readonly pathParams: { readonly runID: string };
}) => Promise<TRun>;

/**
 * Effect-based polling loop that fetches a run until it reaches a terminal
 * status or the timeout elapses.
 */
const waitForRunEffect = <TRun extends RunStatusResponse>(
  getRun: RunFetcher<TRun>,
  runID: string,
  options?: WaitForRunOptions
): Effect.Effect<TRun, TimeoutError> => {
  const timeoutMs = options?.timeoutMs ?? 60_000;
  const factor = options?.factor ?? 1.5;
  const maxDelayMs = options?.maxDelayMs ?? 10_000;
  const initialDelayMs = options?.initialDelayMs ?? 500;

  const poll = (
    delayMs: number,
    startedAt: number
  ): Effect.Effect<TRun, TimeoutError> =>
    Effect.gen(function* () {
      if (options?.signal?.aborted) {
        const reason = options.signal.reason;
        throw reason ?? new Error("waitForRun aborted");
      }

      const run = yield* Effect.tryPromise({
        try: () => getRun({ pathParams: { runID } }),
        catch: (cause) => {
          throw cause;
        },
      });

      const status = run.status;
      const isTerminal =
        options?.isTerminal?.(status) ??
        (status !== undefined && terminalRunStatuses.has(status));

      if (isTerminal) {
        return run;
      }

      const elapsed = Date.now() - startedAt;
      if (elapsed > timeoutMs) {
        return yield* Effect.fail(
          new TimeoutError({
            message: `waitForRun timed out after ${timeoutMs}ms for run ${runID}`,
            runId: runID,
            elapsedMs: elapsed,
          })
        );
      }

      yield* Effect.sleep(Duration.millis(delayMs));
      const nextDelay = Math.min(
        maxDelayMs,
        Math.max(1, Math.round(delayMs * factor))
      );
      return yield* poll(nextDelay, startedAt);
    });

  return poll(initialDelayMs, Date.now());
};

/**
 * Polls `getRun` until the run reaches a terminal status or times out.
 *
 * Terminal statuses: `completed`, `failed`, `timed_out`, `crashed`,
 * `system_failed`, `canceled`, `expired`, `dead_letter`.
 *
 * @param getRun - Function that fetches the run by ID.
 * @param runID - The run identifier to poll.
 * @param options - Polling configuration.
 * @returns The final run state after reaching a terminal status.
 * @throws {TimeoutError} When the timeout elapses before a terminal status.
 *
 * @example
 * ```ts
 * const run = await waitForRun(
 *   (input) => client.getRun(input),
 *   "run_abc123",
 *   { timeoutMs: 30_000 },
 * );
 * console.log(run.status); // "completed"
 * ```
 */
export const waitForRun = async <TRun extends RunStatusResponse>(
  getRun: RunFetcher<TRun>,
  runID: string,
  options?: WaitForRunOptions
): Promise<TRun> => {
  const result = await Effect.runPromise(
    Effect.either(waitForRunEffect(getRun, runID, options))
  );
  if (Either.isLeft(result)) {
    throw result.left;
  }
  return result.right;
};
