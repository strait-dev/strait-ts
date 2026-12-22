import type { Effect, Result } from "effect";
import { Context } from "effect";
import type { StepId } from "../protocol/key";

/** Checks an output of a child as it is on the wire: what its parent gets, or why the schema of the child refuses it. @internal */
export type OutputCheck = (
  output: unknown
) => Effect.Effect<Result.Result<unknown, string>>;

/** The shape of the ChildOutputs port. @internal */
export interface ChildOutputsService {
  /** A step waits for a child whose output has a schema. `label` is the wait of a select. */
  readonly awaited: (
    step: StepId,
    label: string | undefined,
    check: OutputCheck
  ) => void;
}

/**
 * Where a call says how it will check the output of each child it waits for. Nobody listens by default; the test
 * engine does, so a test that ends a child with an output its schema refuses fails there.
 *
 * @internal
 */
export const ChildOutputs: Context.Reference<ChildOutputsService> =
  Context.Reference<ChildOutputsService>("@strait/ts/workflow/ChildOutputs", {
    defaultValue: () => ({ awaited: () => undefined }),
  });
