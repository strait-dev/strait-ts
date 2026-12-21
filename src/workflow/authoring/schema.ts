import { Effect, Result } from "effect";
import { SdkErrorType, WorkflowFailure } from "../errors";
import { docsLink } from "../protocol/errors";
import type { StandardResult, StandardSchema } from "./types";

const issuesOf = (result: StandardResult<unknown>): string =>
  "issues" in result && result.issues !== undefined
    ? result.issues.map((issue) => issue.message).join("; ")
    : "the schema refused the value";

/**
 * Checks the result of a step against its schema and returns what the schema gives. A value that does not fit is the
 * error `strait.invalid_result`, never tried again: the code changed the schema, or the step returned another shape.
 *
 * @internal
 */
export const checkResult = (
  schema: StandardSchema<unknown, unknown>,
  value: unknown,
  step: string | undefined
): Effect.Effect<unknown, WorkflowFailure> =>
  Effect.gen(function* () {
    const checked = schema["~standard"].validate(value);
    const result =
      checked instanceof Promise
        ? yield* Effect.promise(() => checked)
        : checked;
    if ("issues" in result && result.issues !== undefined) {
      return yield* new WorkflowFailure({
        type: SdkErrorType.invalidResult,
        message: `The result of the step does not fit the schema of the step: ${issuesOf(result)}. Change the schema or the step so they agree; a saved result is not run again. See ${docsLink(SdkErrorType.invalidResult)}`,
        retry: false,
        ...(step === undefined ? {} : { step }),
      });
    }
    return result.value;
  });

/**
 * Checks a value against a schema: the output of the schema, or the messages of its issues.
 *
 * @internal
 */
export const validate = (
  schema: StandardSchema<unknown, unknown>,
  value: unknown
): Effect.Effect<Result.Result<unknown, string>> =>
  Effect.gen(function* () {
    const checked = schema["~standard"].validate(value);
    const result =
      checked instanceof Promise
        ? yield* Effect.promise(() => checked)
        : checked;
    if ("issues" in result && result.issues !== undefined) {
      return Result.fail(issuesOf(result));
    }
    return Result.succeed(result.value);
  });
