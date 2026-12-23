/**
 * Checks and encodes values with the schemas of a job, as Effects that fail with `strait.invalid_input`. Internal to
 * the Effect side, so the Promise entry carries none of its Effect types.
 *
 * @module
 */
import { Effect, Predicate, Result, Schema } from "effect";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { AnySchema } from "../definition/carried";
import type { StandardIssue, StandardSchemaV1 } from "../standard-schema";
import type { SchemaAdapter } from "./schema";
import { outputToSend } from "./two-way";

/** Whether a value is a Standard Schema. */
export const isStandard = (
  value: unknown
): value is StandardSchemaV1<unknown, unknown> =>
  Predicate.hasProperty(value, "~standard") &&
  Predicate.hasProperty(value["~standard"], "validate") &&
  Predicate.isFunction(value["~standard"].validate);

const isAdapter = (value: unknown): value is SchemaAdapter<unknown> =>
  Predicate.hasProperty(value, "parse") &&
  Predicate.isFunction(value.parse) &&
  Predicate.hasProperty(value, "kind");

const issuePath = (issue: StandardIssue): string =>
  (issue.path ?? [])
    .map((part) => String(Predicate.isObject(part) ? part.key : part))
    .join(".");

/** The `strait.invalid_input` error of the issues of a Standard Schema. */
export const issuesError = (
  issues: readonly StandardIssue[],
  label: string
): StraitError => {
  const [first] = issues;
  const field = first === undefined ? "" : issuePath(first);
  const what = issues
    .map((issue) => {
      const path = issuePath(issue);
      return path === "" ? issue.message : `${path}: ${issue.message}`;
    })
    .join("; ");
  return straitError(
    "strait.invalid_input",
    `The ${label} does not match its schema: ${what}`,
    { field: field === "" ? undefined : field }
  );
};

type Checked<A> = Result.Result<A, readonly StandardIssue[]>;

const refused = (message: string): Checked<never> => Result.fail([{ message }]);

/** Checks a value against a schema: what the schema gives, or its issues. */
const checkWith = <A>(
  schema: AnySchema<A>,
  value: unknown
): Effect.Effect<Checked<A>> => {
  if (Schema.isSchema(schema)) {
    const decoder = schema as unknown as Schema.Codec<A, unknown>;
    return Schema.decodeUnknownEffect(decoder)(value).pipe(
      Effect.map((decoded): Checked<A> => Result.succeed(decoded)),
      Effect.catch((error) => Effect.succeed(refused(error.message)))
    );
  }
  if (isStandard(schema)) {
    const standard = schema as StandardSchemaV1<unknown, A>;
    return Effect.tryPromise({
      try: () => Promise.resolve(standard["~standard"].validate(value)),
      catch: String,
    }).pipe(
      Effect.map(
        (result): Checked<A> =>
          result.issues === undefined
            ? Result.succeed(result.value)
            : Result.fail(result.issues)
      ),
      Effect.catch((message) => Effect.succeed(refused(message)))
    );
  }
  if (isAdapter(schema)) {
    const adapter = schema as SchemaAdapter<A>;
    return Effect.tryPromise({
      try: () => adapter.parse(value),
      catch: (cause) =>
        cause instanceof Error ? cause.message : String(cause),
    }).pipe(
      Effect.map((parsed): Checked<A> => Result.succeed(parsed)),
      Effect.catch((message) => Effect.succeed(refused(message)))
    );
  }
  return Effect.succeed(
    refused("it is not an Effect Schema, a Standard Schema or a SchemaAdapter")
  );
};

const orInvalid =
  (label: string) =>
  <A>(checked: Checked<A>): Effect.Effect<A, StraitError> =>
    Result.isSuccess(checked)
      ? Effect.succeed(checked.success)
      : Effect.fail(issuesError(checked.failure, label));

/**
 * Checks a value against a schema and gives it typed, or fails with `strait.invalid_input`.
 *
 * @example
 * ```ts
 * const order = yield* decodeWith(Order, raw, "input");
 * ```
 */
export const decodeWith = <A>(
  schema: AnySchema<A>,
  value: unknown,
  label: string
): Effect.Effect<A, StraitError> =>
  Effect.flatMap(checkWith(schema, value), orInvalid(label));

/**
 * The output of a job as it is sent, checked with its schema as a reader will check it. See `./two-way`.
 *
 * @example
 * ```ts
 * const json = yield* outputWith(Receipt, receipt);
 * ```
 */
export const outputWith = (
  schema: AnySchema,
  value: unknown
): Effect.Effect<unknown, StraitError> =>
  outputToSend(
    schema,
    value,
    (given) =>
      Schema.encodeUnknownEffect(
        schema as unknown as Schema.Codec<unknown, unknown>
      )(given).pipe(
        Effect.map((encoded): Checked<unknown> => Result.succeed(encoded)),
        Effect.catch((error) => Effect.succeed(refused(error.message)))
      ),
    (given) => checkWith(schema, given)
  ).pipe(Effect.flatMap(orInvalid("output")));
