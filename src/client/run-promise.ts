/**
 * Runs an Effect of the client as a Promise. Internal: in no entry, so the Promise entry carries no Effect type.
 *
 * @module
 */
import { Cause, Effect, Exit, Stream } from "effect";
import { WorkflowError } from "../workflow/authoring/workflow-error";
import type { Caller } from "./caller";
import { atCaller, callerOf } from "./caller";
import type { StraitError } from "./errors";
import { straitError } from "./errors";

const isStraitError = (error: unknown): boolean =>
  error instanceof Error && "_tag" in error && error._tag === "StraitError";

/** The error to give the caller. A bug of the SDK keeps its own stack. */
const errorFor = (error: unknown, caller: Caller): unknown =>
  isStraitError(error) || error instanceof WorkflowError
    ? atCaller(error, caller)
    : error;

/**
 * Runs an Effect of the client and gives its value, or rejects with its error. The stack of the error starts at
 * `caller`, which a function of the Promise API gives with `callerOf(itself)`; without one, at the line that called
 * `runPromise`.
 *
 * @example
 * ```ts
 * const getRun = (runId: RunId) =>
 *   runPromise(client.runs.get({ path: { run_id: runId } }), callerOf(getRun));
 * ```
 */
export const runPromise = <A>(
  effect: Effect.Effect<A, StraitError | WorkflowError>,
  caller?: Caller
): Promise<A> => {
  const from = caller ?? callerOf(runPromise);
  return Effect.runPromiseExit(effect).then((exit) =>
    Exit.isSuccess(exit)
      ? exit.value
      : Promise.reject(errorFor(Cause.squash(exit.cause), from))
  );
};

/** Runs an Effect of the client at once and gives its value, or throws its error, as {@link runPromise} does. */
export const runSync = <A>(
  effect: Effect.Effect<A, StraitError>,
  caller: Caller
): A => {
  const exit = Effect.runSyncExit(effect);
  if (Exit.isFailure(exit)) {
    throw errorFor(Cause.squash(exit.cause), caller);
  }
  return exit.value;
};

/** Gives the items of a stream of the client; its errors are those of {@link runPromise}. */
export const iterate = <A>(
  stream: Stream.Stream<A, StraitError>,
  caller: Caller
): AsyncIterable<A> => {
  const items = Stream.toAsyncIterable(stream);
  return {
    [Symbol.asyncIterator]: () => {
      const iterator = items[Symbol.asyncIterator]();
      return {
        next: () =>
          iterator
            .next()
            .catch((error: unknown) => Promise.reject(errorFor(error, caller))),
        return: () =>
          iterator.return?.() ??
          Promise.resolve({ done: true, value: undefined }),
      };
    },
  };
};

/** A call of the Promise client as an Effect, for the code that runs in Effect. */
export const fromPromise = <A>(
  promise: () => Promise<A>
): Effect.Effect<A, StraitError> =>
  Effect.tryPromise({
    try: promise,
    catch: (error) =>
      error instanceof Error && "_tag" in error && error._tag === "StraitError"
        ? (error as StraitError)
        : straitError("strait.transport", `A call failed: ${String(error)}`, {
            cause: error,
          }),
  });
