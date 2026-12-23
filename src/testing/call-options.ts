/**
 * The options and the input that every call under test has, read as Strait reads them.
 *
 * @module
 * @internal
 */
import { Effect, Result } from "effect";
import type { Duration } from "../duration";
import { LONGEST_TIMER_MS, readDuration } from "../duration";
import type { Json } from "../workflow/protocol/json";
import { toJson } from "../workflow/protocol/json";
import { TestEngineErrorClass } from "./errors";

/** The milliseconds of the `timeout` option, or `undefined` without one. */
export const timeoutMs = (
  timeout: Duration | undefined
): Effect.Effect<number | undefined, TestEngineErrorClass> => {
  if (timeout === undefined) {
    return Effect.succeed(undefined);
  }
  const read = readDuration("timeout", timeout, {
    least: 1,
    most: LONGEST_TIMER_MS,
  });
  return typeof read === "number"
    ? Effect.succeed(read)
    : Effect.fail(
        new TestEngineErrorClass({
          code: "strait.test_invalid_option",
          message: `${read.what}. ${read.fix}.`,
        })
      );
};

/** How a call that its signal canceled ended. */
export const CANCELED = {
  status: "canceled",
  error: { message: "The run was canceled", retryable: false },
} as const;

/** Ends with `"canceled"` when the signal aborts, and never without one. */
export const aborted = (
  signal: AbortSignal | undefined
): Effect.Effect<"canceled"> =>
  signal === undefined
    ? Effect.never
    : Effect.callback<"canceled">((resume) => {
        const cancel = () => resume(Effect.succeed("canceled"));
        if (signal.aborted) {
          cancel();
          return;
        }
        signal.addEventListener("abort", cancel, { once: true });
        return Effect.sync(() => signal.removeEventListener("abort", cancel));
      });

/** The JSON of an input, as its caller sends it. */
export const sentInput = (
  slug: string,
  input: unknown
): Effect.Effect<Json | undefined, TestEngineErrorClass> => {
  const json = toJson(input);
  return Result.isSuccess(json)
    ? Effect.succeed(json.success)
    : Effect.fail(
        new TestEngineErrorClass({
          code: "strait.test_not_json",
          message: `The input of "${slug}" is not JSON: ${json.failure}. Pass an input that JSON can carry, as its caller sends it.`,
        })
      );
};
