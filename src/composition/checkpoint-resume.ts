import type { RunContext } from "../authoring/job";

/**
 * Configuration for checkpoint-resume semantics within a long-running job.
 */
export type CheckpointResumeOptions<TState extends Record<string, unknown>> = {
  readonly initialState: TState;
  readonly checkpointInterval?: number | undefined;
};

/**
 * Wraps a long-running operation with periodic checkpoint persistence.
 *
 * Restores from `lastCheckpoint` when available, otherwise starts from
 * `options.initialState`. Calls `ctx.checkpoint` every
 * `options.checkpointInterval` state updates and once at the end.
 *
 * @param ctx - The run context providing the `checkpoint` method.
 * @param lastCheckpoint - Previously persisted state, or `undefined` for a fresh start.
 * @param fn - The operation to run, receiving the current state and an update callback.
 * @param options - Checkpoint configuration.
 * @returns The result of `fn`.
 */
export const withCheckpointResume = async <
  TState extends Record<string, unknown>,
  TOutput,
>(
  ctx: RunContext,
  lastCheckpoint: TState | undefined,
  fn: (
    state: TState,
    updateState: (newState: TState) => void
  ) => Promise<TOutput>,
  options: CheckpointResumeOptions<TState>
): Promise<TOutput> => {
  let currentState = lastCheckpoint ?? options.initialState;
  const interval = options.checkpointInterval ?? 1;
  let stepCount = 0;

  const updateState = (newState: TState) => {
    currentState = newState;
    stepCount += 1;
    if (stepCount % interval === 0) {
      ctx.checkpoint(currentState).catch(() => undefined);
    }
  };

  const result = await fn(currentState, updateState);

  // Final checkpoint
  await ctx.checkpoint(currentState);

  return result;
};
