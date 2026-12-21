/**
 * Checks and encodes values with the schemas of a job, as Effects that fail with `strait.invalid_input`. Internal to
 * the Effect side, so the Promise entry carries none of its Effect types.
 *
 * @module
 */
import { Effect, Predicate, Schema } from "effect";
import type { StraitError } from "../client/errors";
import { straitError } from "../client/errors";
import type { StandardIssue, StandardSchemaV1 } from "../standard-schema";
import type { SchemaAdapter, SchemaInput } from "./schema";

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

const invalid = (what: string, label: string, field?: string) =>
  straitError(
    "strait.invalid_input",
    `The ${label} does not match its schema: ${what}`,
    {
      field,
    }
  );

/** The `strait.invalid_input` error of the issues of a Standard Schema. */
export const issuesError = (
  issues: readonly StandardIssue[],
  label: string
): StraitError => {
  const [first] = issues;
  const field = first === undefined ? "" : issuePath(first);
  return invalid(
    issues
      .map((issue) => {
        const path = issuePath(issue);
        return path === "" ? issue.message : `${path}: ${issue.message}`;
      })
      .join("; "),
    label,
    field === "" ? undefined : field
  );
};

/**
 * Checks a value against a schema and gives it typed, or fails with `strait.invalid_input`.
 *
 * @example
 * ```ts
 * const order = yield* decodeWith(Order, raw, "input");
 * ```
 */
export const decodeWith = <A>(
  schema: SchemaInput<A>,
  value: unknown,
  label: string
): Effect.Effect<A, StraitError> => {
  if (Schema.isSchema(schema)) {
    const decoder = schema as unknown as Schema.Codec<A, unknown>;
    return Schema.decodeUnknownEffect(decoder)(value).pipe(
      Effect.mapError((error) => invalid(error.message, label))
    );
  }
  if (isStandard(schema)) {
    const standard = schema as StandardSchemaV1<unknown, A>;
    return Effect.tryPromise({
      try: () => Promise.resolve(standard["~standard"].validate(value)),
      catch: (cause) => invalid(String(cause), label),
    }).pipe(
      Effect.flatMap((result) =>
        result.issues === undefined
          ? Effect.succeed(result.value)
          : Effect.fail(issuesError(result.issues, label))
      )
    );
  }
  if (isAdapter(schema)) {
    const adapter = schema as SchemaAdapter<A>;
    return Effect.tryPromise({
      try: () => adapter.parse(value),
      catch: (cause) =>
        invalid(cause instanceof Error ? cause.message : String(cause), label),
    });
  }
  return Effect.fail(
    straitError(
      "strait.invalid_input",
      `The ${label} schema is not an Effect Schema, a Standard Schema or a SchemaAdapter`
    )
  );
};

/**
 * Turns a value of a schema into what is sent as JSON: an Effect Schema encodes it (a `Date` becomes its string), the
 * others send it as it is.
 *
 * @example
 * ```ts
 * const json = yield* encodeWith(Order, order, "output");
 * ```
 */
export const encodeWith = <A>(
  schema: SchemaInput<A> | undefined,
  value: A,
  label: string
): Effect.Effect<unknown, StraitError> => {
  if (schema !== undefined && Schema.isSchema(schema)) {
    const codec = schema as unknown as Schema.Codec<A, unknown>;
    return Schema.encodeUnknownEffect(codec)(value).pipe(
      Effect.mapError((error) => invalid(error.message, label))
    );
  }
  return Effect.succeed(value);
};
