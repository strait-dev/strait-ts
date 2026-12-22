/**
 * The functions of the customer that run now. An `AbortSignal` only asks a function to stop, so a call can be over while
 * its code still runs. Who limits how much code runs at once (the slots of a worker) reads it here.
 *
 * @module
 */
import { Context } from "effect";

/** Told of the promise of each function of the customer when the function starts. */
export interface RunningCodeService {
  readonly track: (code: Promise<unknown>) => void;
}

/** Where the promises of customer functions go; by default nobody counts them. */
export const RunningCode: Context.Reference<RunningCodeService> =
  Context.Reference<RunningCodeService>("@strait/ts/RunningCode", {
    defaultValue: () => ({ track: () => undefined }),
  });
