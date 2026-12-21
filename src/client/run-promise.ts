/**
 * Runs an Effect of the client as a Promise. Internal: in no entry, so the Promise entry carries no Effect type.
 *
 * @module
 */
import { Cause, Effect, Exit } from "effect";
import type { StraitError } from "./errors";

/**
 * Runs an Effect of the client and gives its value, or rejects with its error.
 *
 * @example
 * ```ts
 * const run = await runPromise(client.runs.get({ path: { run_id: runId } }));
 * ```
 */
export const runPromise = <A>(
  effect: Effect.Effect<A, StraitError>
): Promise<A> =>
  Effect.runPromiseExit(effect).then((exit) =>
    Exit.isSuccess(exit) ? exit.value : Promise.reject(Cause.squash(exit.cause))
  );
