/**
 * Triggering a job and waiting for its run to end.
 *
 * @module
 */
import { Effect } from "effect";
import type { Operations, Run, TriggeredJob } from "../client/_generated/types";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { RunId } from "../client/ids";
import type { WaitOptions } from "../client/types";
import { waitForRunWithin, waitTimes } from "./wait";

/** Triggers a job, then reads its run until it ends. A trigger that is held in a window or a batch has no run to wait for. */
export const triggerAndWaitEffect = Effect.fn("triggerAndWait")(function* <R>(
  trigger: (
    input: Operations["trigger-job"]["input"]
  ) => Effect.Effect<TriggeredJob, StraitError, R>,
  getRun: (input: {
    readonly path: { readonly run_id: RunId };
  }) => Effect.Effect<Run, StraitError, R>,
  input: Operations["trigger-job"]["input"],
  options?: WaitOptions
) {
  // Before the trigger: a wrong option starts no run.
  const times = yield* waitTimes(options);
  const triggered = yield* trigger(input);
  if (triggered.id === undefined || triggered.id === "") {
    return yield* straitError(
      "strait.invalid_input",
      `The trigger of job ${input.path.job_id} is held (${triggered.status}) and has no run yet, so there is nothing to wait for. Trigger without a window, batch or debounce key to wait`,
      { field: "body" }
    );
  }
  return yield* waitForRunWithin(getRun, triggered.id, times);
});
