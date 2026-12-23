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
import type { WaitOptions } from "../client/types";
import { LONGEST_TIMER_MS, readDuration } from "../duration";
import { renamedOption } from "../renamed";

/** The options of a wait, checked, in milliseconds. */
export interface WaitTimes {
  readonly pollMs: number;
  readonly timeoutMs: number;
}

/** Checks the options of a wait. Fails with `strait.invalid_input`, which names the option. */
export const waitTimes = Effect.fn("waitTimes")(function* (
  options: WaitOptions | undefined
) {
  const renamed = renamedOption("wait", options, "A wait for a run");
  if (renamed !== undefined) {
    return yield* straitError(
      "strait.invalid_input",
      `${renamed.what}. ${renamed.fix}`,
      { field: renamed.old }
    );
  }
  const read = Effect.fnUntraced(function* (
    field: keyof WaitOptions,
    value: unknown,
    most?: number
  ) {
    const ms = readDuration(field, value, most === undefined ? {} : { most });
    return typeof ms === "number"
      ? ms
      : yield* straitError("strait.invalid_input", `${ms.what}. ${ms.fix}`, {
          field,
        });
  });
  const times: WaitTimes = {
    pollMs: yield* read(
      "pollInterval",
      options?.pollInterval ?? "1s",
      LONGEST_TIMER_MS
    ),
    timeoutMs: yield* read("timeout", options?.timeout ?? "5m"),
  };
  return times;
});

/**
 * Reads a run until its status has ended, then gives it. The last read is at the timeout; a run that has not ended by
 * then fails with `strait.timeout`.
 */
export const waitForRunWithin = Effect.fn("waitForRun")(function* <R>(
  getRun: (input: {
    readonly path: { readonly run_id: RunId };
  }) => Effect.Effect<Run, StraitError, R>,
  runId: RunId,
  { pollMs, timeoutMs }: WaitTimes
) {
  const started = yield* Clock.currentTimeMillis;
  while (true) {
    const run = yield* getRun({ path: { run_id: runId } });
    if (isRunEnded(run.status)) {
      return run;
    }
    const left = started + timeoutMs - (yield* Clock.currentTimeMillis);
    if (left <= 0) {
      return yield* straitError(
        "strait.timeout",
        `Run ${runId} did not end within ${timeoutMs} ms (it is ${run.status})`
      );
    }
    yield* Effect.sleep(Duration.millis(Math.min(pollMs, left)));
  }
});

/** {@link waitForRunWithin} with the options of a user. */
export const waitForRunEffect = <R>(
  getRun: (input: {
    readonly path: { readonly run_id: RunId };
  }) => Effect.Effect<Run, StraitError, R>,
  runId: RunId,
  options?: WaitOptions
): Effect.Effect<Run, StraitError, R> =>
  Effect.flatMap(waitTimes(options), (times) =>
    waitForRunWithin(getRun, runId, times)
  );
