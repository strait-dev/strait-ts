/**
 * The schemas of workflows: one rule for every slot (the input and output of `defineWorkflow`, the data of
 * `defineError`, the `schema` of `step.run`, `step.waitForEvent` and `step.select`). Each takes what `defineJob` takes:
 * an Effect Schema, any Standard Schema or a `SchemaAdapter`, made a Standard Schema by the adapter of jobs.
 *
 * @module
 */
import { Effect, Predicate, Result, Schema, SchemaIssue } from "effect";
import { isStandard } from "../../job/codec";
import type { SchemaInput } from "../../job/schema";
import { toStandardSchema } from "../../job/schema";
import type { StandardIssue, StandardSchemaV1 } from "../../standard-schema";
import { SdkErrorType, WorkflowFailure } from "../errors";
import type { OutputCheck } from "../ports/child-outputs";
import { docsLink } from "../protocol/errors";
import { toJson } from "../protocol/json";

/**
 * Whether a value is a schema a slot of the workflow API takes: an Effect Schema, a Standard Schema or a
 * `SchemaAdapter`.
 *
 * @internal
 */
export const isSchemaInput = (value: unknown): value is SchemaInput<unknown> =>
  Schema.isSchema(value) ||
  isStandard(value) ||
  (Predicate.hasProperty(value, "parse") &&
    Predicate.isFunction(value.parse) &&
    Predicate.hasProperty(value, "kind"));

/** The problems a schema found in a value. */
type Issues = readonly StandardIssue[];

const standards = new WeakMap<object, StandardSchemaV1<unknown, unknown>>();

/** The schema as a Standard Schema, made once per schema. */
const standardOf = (
  schema: SchemaInput<unknown>
): StandardSchemaV1<unknown, unknown> => {
  const known = standards.get(schema);
  if (known !== undefined) {
    return known;
  }
  const standard = toStandardSchema(schema);
  standards.set(schema, standard);
  return standard;
};

const pathOf = (issue: StandardIssue): string =>
  (issue.path ?? [])
    .map((part) => String(Predicate.isObject(part) ? part.key : part))
    .join(".");

/** The issues as one line: each message after the path of its field, when it has one. */
const issuesText = (issues: Issues): string =>
  issues.length === 0
    ? "the schema refused the value"
    : issues
        .map((issue) => {
          const path = pathOf(issue);
          return path === "" ? issue.message : `${path}: ${issue.message}`;
        })
        .join("; ");

/** The field of the first issue, when it names one. */
const fieldOf = (issues: Issues): string | undefined => {
  const [first] = issues;
  const path = first === undefined ? "" : pathOf(first);
  return path === "" ? undefined : path;
};

/** Checks a value against a schema: what the schema gives, or its issues. */
const decode = (
  schema: SchemaInput<unknown>,
  value: unknown
): Effect.Effect<Result.Result<unknown, Issues>> =>
  Effect.gen(function* () {
    const checked = standardOf(schema)["~standard"].validate(value);
    const result =
      checked instanceof Promise
        ? yield* Effect.promise(() => checked)
        : checked;
    return result.issues === undefined
      ? Result.succeed(result.value)
      : Result.fail(result.issues);
  });

const toStandardIssues = SchemaIssue.makeFormatterStandardSchemaV1();

/**
 * Turns a value of the code into what is sent as JSON: an Effect Schema encodes it (a `Date` becomes its string), as a
 * job's output is; any other schema checks it and gives what it gives.
 */
const encode = (
  schema: SchemaInput<unknown>,
  value: unknown
): Effect.Effect<Result.Result<unknown, Issues>> =>
  Schema.isSchema(schema)
    ? Schema.encodeUnknownEffect(
        schema as unknown as Schema.Codec<unknown, unknown>
      )(value).pipe(
        Effect.map((encoded) => Result.succeed(encoded)),
        Effect.catchTag("SchemaError", (error) =>
          Effect.succeed(Result.fail(toStandardIssues(error.issue).issues))
        )
      )
    : decode(schema, value);

/**
 * The `strait.invalid_result` of a value that does not fit the schema it is checked with. `what` names the value and
 * its step.
 */
const invalidResult = (
  issues: string,
  what: string,
  fix: string,
  step: string | undefined
) =>
  new WorkflowFailure({
    type: SdkErrorType.invalidResult,
    message: `${what}: ${issues}. ${fix} See ${docsLink(SdkErrorType.invalidResult)}`,
    retry: false,
    ...(step === undefined ? {} : { step }),
  });

const RESULT_FIX =
  "Change the schema or the step so they agree; a saved result is not run again.";

/**
 * A value of the code as it is saved or sent, with the schema that reads it back: an Effect Schema encodes it, so the
 * code works with the type of the schema and the journal holds its JSON; any other schema checks what JSON makes of
 * it, and the value is saved as it is. A value that JSON cannot hold is left to the rules of strict JSON.
 */
const toSaved = (
  schema: SchemaInput<unknown>,
  value: unknown
): Effect.Effect<Result.Result<unknown, Issues>> => {
  if (Schema.isSchema(schema)) {
    return encode(schema, value);
  }
  const json = toJson(value);
  if (Result.isFailure(json)) {
    return Effect.succeed(Result.succeed(value));
  }
  return decode(schema, json.success).pipe(Effect.map(Result.map(() => value)));
};

/**
 * The result of a step function as it is saved, with the schema of the step: see `toSaved`. A value that does not fit
 * fails the step with `strait.invalid_result`, never tried again.
 *
 * @internal
 */
export const resultToSave = (
  schema: SchemaInput<unknown>,
  value: unknown
): Effect.Effect<unknown, WorkflowFailure> =>
  toSaved(schema, value).pipe(
    Effect.flatMap((result) =>
      Result.isSuccess(result)
        ? Effect.succeed(result.success)
        : Effect.fail(
            invalidResult(
              issuesText(result.failure),
              "The result of the step does not fit the schema of the step",
              RESULT_FIX,
              undefined
            )
          )
    )
  );

/**
 * The data of a declared error as it is sent, with the schema of its class: see `toSaved`. The messages of the issues
 * when it does not fit.
 *
 * @internal
 */
export const dataToSend = (
  schema: SchemaInput<unknown>,
  data: unknown
): Effect.Effect<Result.Result<unknown, string>> =>
  toSaved(schema, data).pipe(Effect.map(Result.mapError(issuesText)));

/**
 * Checks the saved result of a `step.run` against its schema and returns what the schema gives. A value that does not
 * fit is the error `strait.invalid_result`, never tried again: the code changed the schema, or the step returned
 * another shape.
 *
 * @internal
 */
export const checkResult = (
  schema: SchemaInput<unknown>,
  value: unknown,
  name: string,
  step: string
): Effect.Effect<unknown, WorkflowFailure> =>
  decode(schema, value).pipe(
    Effect.flatMap(Effect.fromResult),
    Effect.mapError((issues) =>
      invalidResult(
        issuesText(issues),
        `The saved result of step.run("${name}") does not fit the schema of the step`,
        RESULT_FIX,
        step
      )
    )
  );

/**
 * Checks the payload of an event against the schema of its wait and returns what the schema gives. `wait` says which
 * wait it is. A payload that does not fit is the error `strait.invalid_result`, never tried again: the event is saved.
 *
 * @internal
 */
export const checkPayload = (
  schema: SchemaInput<unknown>,
  payload: unknown,
  wait: string,
  step: string
): Effect.Effect<unknown, WorkflowFailure> =>
  decode(schema, payload).pipe(
    Effect.flatMap(Effect.fromResult),
    Effect.mapError((issues) =>
      invalidResult(
        issuesText(issues),
        `The payload of the event of ${wait} does not fit the schema of the wait`,
        "Send events that fit the schema, or change the schema; the event of this run stays as it was sent.",
        step
      )
    )
  );

/**
 * The check of the output of a child with the output schema of the child, on the JSON its run ended with. It gives what
 * the types of `step.invoke` say: for a job with an Effect Schema, the JSON of the decoded value (a
 * `Schema.NumberFromString` field is a number); for a workflow, or any other schema, the JSON as it came. A child that
 * gave nothing may come back as `null`, so a schema that takes `undefined` takes that too.
 *
 * @internal
 */
export const outputCheck =
  (kind: "job" | "workflow", schema: SchemaInput<unknown>): OutputCheck =>
  (output) =>
    Effect.gen(function* () {
      const result = yield* decode(schema, output);
      if (Result.isFailure(result)) {
        const empty =
          output === null ? yield* decode(schema, undefined) : result;
        return Result.isSuccess(empty)
          ? Result.succeed(output)
          : Result.fail(issuesText(result.failure));
      }
      if (kind === "workflow" || !Schema.isSchema(schema)) {
        return Result.succeed(output);
      }
      return Result.succeed(
        Result.getOrElse(toJson(result.success), () => output)
      );
    });

/**
 * Checks the output of a child and gives what its parent gets. An output that does not fit is the error
 * `strait.invalid_result`, never tried again: the child has ended. `wait` says which step waited for it.
 *
 * @internal
 */
export const checkChildOutput = (
  check: OutputCheck,
  output: unknown,
  wait: string,
  child: string,
  step: string
): Effect.Effect<unknown, WorkflowFailure> =>
  check(output).pipe(
    Effect.flatMap(Effect.fromResult),
    Effect.mapError((issues) =>
      invalidResult(
        issues,
        `The output of the child run of ${wait} does not fit the output schema of "${child}"`,
        "The schema is checked on the JSON of the output, so it must also take what it gives. Change the schema or the child so they agree, and start a new run.",
        step
      )
    )
  );

/**
 * Checks a value against a schema: the output of the schema, or the messages of its issues.
 *
 * @internal
 */
export const validate = (
  schema: SchemaInput<unknown>,
  value: unknown
): Effect.Effect<Result.Result<unknown, string>> =>
  decode(schema, value).pipe(Effect.map(Result.mapError(issuesText)));

/**
 * Checks the input of a run against the input schema of its workflow, at the start of each call and before any step,
 * and gives what the schema gives. An input that does not fit ends the run with `strait.invalid_input`, never tried
 * again: the same input fails on every call.
 *
 * @internal
 */
export const checkInput = (
  schema: SchemaInput<unknown>,
  input: unknown,
  workflow: string
): Effect.Effect<unknown, WorkflowFailure> =>
  Effect.gen(function* () {
    const result = yield* decode(schema, input);
    if (Result.isSuccess(result)) {
      return result.success;
    }
    const field = fieldOf(result.failure);
    return yield* new WorkflowFailure({
      type: SdkErrorType.invalidInput,
      message: `The input of the workflow "${workflow}" does not fit its input schema: ${issuesText(result.failure)}. Start the run with an input that fits the schema. See ${docsLink(SdkErrorType.invalidInput)}`,
      retry: false,
      ...(field === undefined ? {} : { data: { field } }),
    });
  });

/**
 * Checks the value the code of a workflow returned against its output schema, before the run completes, and gives the
 * JSON to send: an Effect Schema encodes it. A value that does not fit ends the run with `strait.invalid_output`,
 * never tried again.
 *
 * @internal
 */
export const checkOutput = (
  schema: SchemaInput<unknown>,
  output: unknown,
  workflow: string
): Effect.Effect<unknown, WorkflowFailure> =>
  Effect.gen(function* () {
    const result = yield* encode(schema, output);
    if (Result.isSuccess(result)) {
      return result.success;
    }
    const field = fieldOf(result.failure);
    return yield* new WorkflowFailure({
      type: SdkErrorType.invalidOutput,
      message: `The output of the workflow "${workflow}" does not fit its output schema: ${issuesText(result.failure)}. Return a value that fits the schema, or change the schema. See ${docsLink(SdkErrorType.invalidOutput)}`,
      retry: false,
      ...(field === undefined ? {} : { data: { field } }),
    });
  });
