/**
 * The schemas of typed tools: any Standard Schema library (Zod, Valibot, ArkType, Effect Schema and
 * others) checks a value, and Standard JSON Schema gives the JSON Schema of the input that goes in the
 * catalog. An Effect `Schema` is taken as it is: Effect 4 implements both standards.
 *
 * @module
 */
import { Effect, Option, Schema } from "effect";
import type {
  StandardJSONSchemaV1,
  StandardSchemaV1,
} from "effect/StandardSchema";

/**
 * A schema a tool accepts: a Standard Schema of any library, or an Effect `Schema`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { ToolSchema } from "@strait/ts/worker";
 *
 * const input: ToolSchema = Schema.Struct({ orderId: Schema.String });
 * ```
 */
export type ToolSchema = StandardSchemaV1 | Schema.Top;

/**
 * The value a schema gives after it checked one: what the tool function receives.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { SchemaOutput } from "@strait/ts/worker";
 *
 * const Order = Schema.Struct({ placedAt: Schema.DateFromString });
 * type Order = SchemaOutput<typeof Order>; // { readonly placedAt: Date }
 * ```
 */
export type SchemaOutput<S> = S extends Schema.Top
  ? S["Type"]
  : S extends StandardSchemaV1
    ? StandardSchemaV1.InferOutput<S>
    : never;

/**
 * The value a schema checks: what the tool function returns for an output schema.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { SchemaInput } from "@strait/ts/worker";
 *
 * const Order = Schema.Struct({ placedAt: Schema.DateFromString });
 * type OrderJson = SchemaInput<typeof Order>; // { readonly placedAt: string }
 * ```
 */
export type SchemaInput<S> = S extends Schema.Top
  ? S["Encoded"]
  : S extends StandardSchemaV1
    ? StandardSchemaV1.InferInput<S>
    : never;

/** One problem a schema found, with the path of the field. */
export interface SchemaProblem {
  readonly message: string;
  /** The path of the field as a JSON Pointer, such as `/card/number`; `""` for the whole value. */
  readonly path: string;
}

/** A schema as both standards, once it is known to give JSON Schema. */
interface Standard {
  readonly jsonSchema: Option.Option<StandardJSONSchemaV1.Converter>;
  readonly validate: StandardSchemaV1["~standard"]["validate"];
  readonly vendor: string;
}

const hasJsonSchema = (
  props: StandardSchemaV1.Props
): props is StandardSchemaV1.Props & StandardJSONSchemaV1.Props => {
  const { jsonSchema } = props as Partial<StandardJSONSchemaV1.Props>;
  return typeof jsonSchema?.input === "function";
};

/** Reads a tool schema as the two standards. */
export const standardOf = (schema: ToolSchema): Standard => {
  if (Schema.isSchema(schema)) {
    const props = Schema.toStandardJSONSchemaV1(
      Schema.toStandardSchemaV1(schema as Schema.Codec<unknown, unknown>)
    )["~standard"];
    return {
      validate: props.validate,
      jsonSchema: Option.some(props.jsonSchema),
      vendor: props.vendor,
    };
  }
  const props = schema["~standard"];
  return {
    validate: props.validate,
    jsonSchema: hasJsonSchema(props)
      ? Option.some(props.jsonSchema)
      : Option.none(),
    vendor: props.vendor,
  };
};

/** Escapes one key of a JSON Pointer (RFC 6901). */
const pointerToken = (key: PropertyKey): string =>
  String(key).replaceAll("~", "~0").replaceAll("/", "~1");

const pathOf = (issue: StandardSchemaV1.Issue): string =>
  (issue.path ?? [])
    .map(
      (segment) =>
        `/${pointerToken(typeof segment === "object" ? segment.key : segment)}`
    )
    .join("");

/**
 * Checks a value against a schema. It fails with every problem, each with its field path.
 *
 * @example
 * ```ts
 * import { Effect, Schema } from "effect";
 * import { checkValue } from "@strait/ts/effect";
 *
 * const problems = checkValue(Schema.Struct({ id: Schema.String }), { id: 1 }).pipe(Effect.flip);
 * ```
 */
export const checkValue = Effect.fn("checkValue")(function* (
  schema: ToolSchema,
  value: unknown
) {
  const { validate } = standardOf(schema);
  const pending = validate(value);
  const result =
    pending instanceof Promise ? yield* Effect.promise(() => pending) : pending;
  if (result.issues === undefined) {
    return result.value;
  }
  const problems: readonly SchemaProblem[] = result.issues.map((issue) => ({
    path: pathOf(issue),
    message: issue.message,
  }));
  return yield* Effect.fail(problems);
});

/** The problems as one line, such as `/card/number: Expected string; /amount: Required`. */
export const problemsText = (problems: readonly SchemaProblem[]): string =>
  problems
    .map((problem) => `${problem.path || "/"}: ${problem.message}`)
    .join("; ");

/**
 * The JSON Schema (draft 2020-12) of what a schema accepts, through Standard JSON Schema. `None` when
 * the library does not implement it, such as Valibot without `toStandardJsonSchema`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { inputJsonSchema } from "@strait/ts/effect";
 *
 * const json = inputJsonSchema(Schema.Struct({ id: Schema.String }));
 * ```
 */
export const inputJsonSchema = (
  schema: ToolSchema
): Effect.Effect<Option.Option<Record<string, unknown>>, string> =>
  Option.match(standardOf(schema).jsonSchema, {
    onNone: () => Effect.succeed(Option.none()),
    onSome: (converter) =>
      Effect.try({
        try: () => Option.some(converter.input({ target: "draft-2020-12" })),
        catch: (error) => (error instanceof Error ? error.message : "unknown"),
      }),
  });
