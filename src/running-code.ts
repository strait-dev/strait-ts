/**
 * The functions of the customer that run now. An `AbortSignal` only asks a function to stop, so a call can be over while
 * its code still runs. Who limits how much code runs at once (the slots of a worker) reads it here.
 *
 * @module
 */
import { Context, Predicate } from "effect";

/** Told of the promise of each function of the customer when the function starts. */
export interface RunningCodeService {
  readonly track: (code: Promise<unknown>) => void;
}

/** Where the promises of customer functions go; by default nobody counts them. */
export const RunningCode: Context.Reference<RunningCodeService> =
  Context.Reference<RunningCodeService>("@strait/ts/RunningCode", {
    defaultValue: () => ({ track: () => undefined }),
  });

const RunningCodeKey = Symbol.for("@strait/ts/RunningCode");

/** What to spread into the context of a job, so that `job.run` tells the caller of the code it runs. */
export const withRunningCode = (running: RunningCodeService): object => ({
  [RunningCodeKey]: running,
});

/** Who counts the code of a call, from its context; nobody when the context does not say. */
export const runningCodeOf = (ctx: object): RunningCodeService => {
  const running: unknown = Reflect.get(ctx, RunningCodeKey);
  return Predicate.hasProperty(running, "track")
    ? (running as RunningCodeService)
    : { track: () => undefined };
};
