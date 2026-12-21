import { Cause, Effect, Exit, Option, Schema } from "effect";
import type { StandardSchemaV1 } from "effect/StandardSchema";

import type { JsonSchemaLike, SchemaAdapter } from "../authoring/types";
import { inputJsonSchema } from "../tools/schema";

const Issue = Schema.Struct({
  message: Schema.String,
  path: Schema.optional(Schema.Array(Schema.Unknown)),
});

/**
 * A Standard Schema check failed. `issues` holds every problem, with the path of its field.
 *
 * @example
 * ```ts
 * import { standardSchema, StandardSchemaValidationError } from "@strait/ts";
 * import { z } from "zod";
 *
 * const adapter = standardSchema(z.object({ sku: z.string() }));
 * await adapter.parse({ sku: 1 }).catch((error) => {
 *   if (error instanceof StandardSchemaValidationError) console.log(error.issues);
 * });
 * ```
 */
export class StandardSchemaValidationError extends Schema.TaggedError<
  StandardSchemaValidationError,
  { readonly brand: unique symbol }
>()("StandardSchemaValidationError", {
  message: Schema.String,
  issues: Schema.Array(Issue),
}) {}

/**
 * Checks whether a value implements Standard Schema v1, as Zod, Valibot, ArkType and Effect Schema
 * (through `Schema.toStandardSchemaV1`) do.
 *
 * @example
 * ```ts
 * import { isStandardSchema } from "@strait/ts";
 * import { z } from "zod";
 *
 * isStandardSchema(z.string()); // true
 * isStandardSchema({ parse: (input: unknown) => input }); // false
 * ```
 */
export const isStandardSchema = (value: unknown): value is StandardSchemaV1 => {
  if (typeof value !== "object" || value === null || !("~standard" in value)) {
    return false;
  }
  const standard = (value as { readonly "~standard": unknown })["~standard"];
  return (
    typeof standard === "object" &&
    standard !== null &&
    (standard as { readonly version?: unknown }).version === 1 &&
    typeof (standard as { readonly validate?: unknown }).validate === "function"
  );
};

/** Runs an Effect at the Promise edge of an adapter; a failure rejects with the error itself. */
const runAdapter = <A, E>(effect: Effect.Effect<A, E>): Promise<A> =>
  Effect.runPromiseExit(effect).then((exit) =>
    Exit.isSuccess(exit) ? exit.value : Promise.reject(Cause.squash(exit.cause))
  );

/** Checks a value with a Standard Schema; fails with every issue. */
const validateWith = Effect.fn("validateWith")(function* <O>(
  schema: StandardSchemaV1<unknown, O>,
  input: unknown
) {
  const pending = schema["~standard"].validate(input);
  const result =
    pending instanceof Promise ? yield* Effect.promise(() => pending) : pending;
  if (result.issues === undefined) {
    return result.value;
  }
  return yield* StandardSchemaValidationError.make({
    message: `Validation failed: ${result.issues.map((issue) => issue.message).join("; ")}`,
    issues: result.issues.map((issue) => ({
      message: issue.message,
      ...(issue.path === undefined
        ? {}
        : {
            path: issue.path.map((segment) =>
              typeof segment === "object" ? segment.key : segment
            ),
          }),
    })),
  });
});

/** The JSON Schema of a Standard Schema's input, when the library implements Standard JSON Schema. */
const standardJsonSchema = (
  schema: StandardSchemaV1
): JsonSchemaLike | undefined =>
  Effect.runSync(
    inputJsonSchema(schema).pipe(
      Effect.map(Option.getOrUndefined),
      Effect.orElseSucceed(() => undefined)
    )
  );

/**
 * Adapts any Standard Schema v1 schema (Zod, Valibot, ArkType, Effect Schema and others) to the
 * SDK's {@link SchemaAdapter}. Its JSON Schema comes through Standard JSON Schema when the library
 * implements it.
 *
 * @example
 * ```ts
 * import { defineJob, standardSchema } from "@strait/ts";
 * import { z } from "zod";
 *
 * const job = defineJob({
 *   name: "Sync",
 *   slug: "sync",
 *   schema: standardSchema(z.object({ sku: z.string() })),
 *   run: async ({ sku }) => ({ sku }),
 * });
 * ```
 */
export const standardSchema = <TInput, TOutput = TInput>(
  schema: StandardSchemaV1<TInput, TOutput>
): SchemaAdapter<TOutput> => ({
  kind: `standard:${schema["~standard"].vendor}`,
  parse: (input) => runAdapter(validateWith(schema, input)),
  toJsonSchema: () => standardJsonSchema(schema),
});
