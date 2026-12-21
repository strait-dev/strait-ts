/**
 * Waiting for a run to end, by reading it again until its status has ended.
 *
 * @module
 */
import { Clock, Duration, Effect } from "effect";
import type { Run } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { RunId } from "../client/ids";
import { isRunEnded } from "../client/status";

/**
 * How {@link waitForRunEffect} polls.
 *
 * @example
 * ```ts
 * import type { WaitOptions } from "@strait/ts";
 *
 * const options: WaitOptions = { intervalMs: 500, timeoutMs: 60_000 };
 * ```
 */
export interface WaitOptions {
  /** The time between two reads, in milliseconds. Default 1000. */
  readonly intervalMs?: number | undefined;
  /** How long to wait in all, in milliseconds. Default 300000. */
  readonly timeoutMs?: number | undefined;
}

/** Reads a run until its status has ended, then gives it. Fails with `strait.timeout` when it waits too long. */
export const waitForRunEffect = Effect.fn("waitForRun")(function* <R>(
  getRun: (input: {
    readonly path: { readonly run_id: RunId };
  }) => Effect.Effect<Run, StraitError, R>,
  runId: RunId,
  options?: WaitOptions
) {
  const interval = options?.intervalMs ?? 1000;
  const timeout = options?.timeoutMs ?? 300_000;
  const started = yield* Clock.currentTimeMillis;
  while (true) {
    const run = yield* getRun({ path: { run_id: runId } });
    if (isRunEnded(run.status)) {
      return run;
    }
    const now = yield* Clock.currentTimeMillis;
    if (now - started + interval > timeout) {
      return yield* straitError(
        "strait.timeout",
        `Run ${runId} did not end within ${timeout} ms (it is ${run.status})`
      );
    }
    yield* Effect.sleep(Duration.millis(interval));
  }
});
