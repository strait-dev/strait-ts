/**
 * The schemas a job takes for its input and output: an Effect Schema, any Standard Schema (Zod, Valibot, ArkType, ...)
 * or a {@link SchemaAdapter}. The types here name no Effect type, so the Promise entry can show them.
 *
 * @module
 */
import { Predicate, Schema } from "effect";
import type { StandardResult, StandardSchemaV1 } from "../standard-schema";
import { isStandard, issuesError } from "./codec";
import { hasCodec } from "./two-way";

/**
 * A JSON Schema, as a plain object.
 *
 * @example
 * ```ts
 * import type { JsonSchemaLike } from "@strait/ts";
 *
 * const schema: JsonSchemaLike = { type: "object", properties: { orderId: { type: "string" } } };
 * ```
 */
export type JsonSchemaLike = Readonly<Record<string, unknown>>;

/**
 * A schema of your own: a function that checks a value and gives it typed, or throws.
 *
 * @example
 * ```ts
 * import type { SchemaAdapter } from "@strait/ts";
 *
 * const orderId: SchemaAdapter<string> = {
 *   kind: "custom",
 *   parse: async (input) => {
 *     if (typeof input !== "string") throw new Error("orderId must be a string");
 *     return input;
 *   },
 * };
 * ```
 */
export interface SchemaAdapter<A> {
  /** The family of the schema, for messages. */
  readonly kind: string;
  /** Checks a value and gives it typed. Throws or rejects when it does not match. */
  readonly parse: (input: unknown) => Promise<A>;
  /** The JSON Schema of the type, sent when the job is registered. */
  readonly toJsonSchema?: (() => JsonSchemaLike | undefined) | undefined;
}

/**
 * An Effect Schema, by its shape. Any `Schema` from `effect` without services fits.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { EffectSchemaLike } from "@strait/ts";
 *
 * const Order: EffectSchemaLike<{ readonly orderId: string }> = Schema.Struct({ orderId: Schema.String });
 * ```
 */
export interface EffectSchemaLike<A> {
  readonly ast: object;
  readonly DecodingServices: never;
  readonly Encoded: unknown;
  readonly EncodingServices: never;
  readonly Type: A;
}

/**
 * Every schema a job takes: an Effect Schema, a Standard Schema or a {@link SchemaAdapter}.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { SchemaInput } from "@strait/ts";
 *
 * const input: SchemaInput<{ readonly orderId: string }> = Schema.Struct({ orderId: Schema.String });
 * ```
 */
export type SchemaInput<A> =
  EffectSchemaLike<A> | StandardSchemaV1<unknown, A> | SchemaAdapter<A>;

/**
 * The type a schema gives.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { SchemaType } from "@strait/ts";
 *
 * const Order = Schema.Struct({ orderId: Schema.String });
 * type Order = SchemaType<typeof Order>; // { readonly orderId: string }
 * ```
 */
export type SchemaType<S> =
  S extends EffectSchemaLike<infer A>
    ? A
    : S extends StandardSchemaV1<unknown, infer A>
      ? A
      : S extends SchemaAdapter<infer A>
        ? A
        : never;

const adapterAsStandard = <A>(
  adapter: SchemaAdapter<A>
): StandardSchemaV1<unknown, A> => ({
  "~standard": {
    version: 1,
    vendor: adapter.kind,
    validate: (value) =>
      adapter.parse(value).then(
        (parsed): StandardResult<A> => ({ value: parsed }),
        (cause: unknown): StandardResult<A> => ({
          issues: [
            { message: cause instanceof Error ? cause.message : String(cause) },
          ],
        })
      ),
  },
});

/**
 * The schema as a Standard Schema, the form `serve()` checks an input with: an Effect Schema goes through
 * `Schema.toStandardSchemaV1`, a {@link SchemaAdapter} is wrapped, and a Standard Schema is kept.
 *
 * @example
 * ```ts
 * const standard = toStandardSchema(Schema.Struct({ orderId: Schema.String }));
 * ```
 */
export const toStandardSchema = <A>(
  schema: SchemaInput<A>
): StandardSchemaV1<unknown, A> => {
  if (Schema.isSchema(schema)) {
    return Schema.toStandardSchemaV1(
      schema as unknown as Schema.Codec<A, unknown>
    ) as unknown as StandardSchemaV1<unknown, A>;
  }
  if (isStandard(schema)) {
    return schema as StandardSchemaV1<unknown, A>;
  }
  return adapterAsStandard(schema as SchemaAdapter<A>);
};

/** The side of a schema a JSON Schema describes: what it takes, or what it gives. */
type JsonSide = "input" | "output";

/** A Standard JSON Schema converter, as Zod 4, ArkType, Valibot (through its converter) and Effect 4 give one. */
type Converter = (options: {
  readonly target: string;
}) => Record<string, unknown>;

const converterOf = (value: unknown, side: JsonSide): Converter | undefined => {
  if (!Predicate.hasProperty(value, "~standard")) {
    return;
  }
  const props = value["~standard"];
  if (!Predicate.hasProperty(props, "jsonSchema")) {
    return;
  }
  const { jsonSchema } = props;
  if (!Predicate.hasProperty(jsonSchema, side)) {
    return;
  }
  const convert = jsonSchema[side];
  return Predicate.isFunction(convert) ? (convert as Converter) : undefined;
};

/**
 * The JSON Schema (draft 2020-12) of a schema, as registration sends it. For an input it describes what a caller
 * sends. For an output it describes the JSON the job answers with: the encoded side of an Effect Schema or of a Zod
 * codec, which the SDK encodes before it sends, and the output side of another Standard Schema. An adapter gives its
 * own `toJsonSchema`. `undefined` when the schema has no JSON Schema form, such as a Standard Schema without
 * Standard JSON Schema or a type JSON Schema cannot describe.
 */
export const jsonSchemaOf = (
  schema: SchemaInput<unknown> | undefined,
  side: JsonSide
): JsonSchemaLike | undefined => {
  if (schema === undefined) {
    return;
  }
  let convert: Converter | undefined;
  if (Schema.isSchema(schema)) {
    const standard = Schema.toStandardJSONSchemaV1(
      Schema.toStandardSchemaV1(
        schema as unknown as Schema.Codec<unknown, unknown>
      )
    );
    convert = converterOf(standard, "input");
  } else if (isStandard(schema)) {
    // A codec sends its encoded side, for an output too.
    convert = converterOf(schema, hasCodec(schema) ? "input" : side);
  } else {
    return (schema as SchemaAdapter<unknown>).toJsonSchema?.();
  }
  if (convert === undefined) {
    return;
  }
  try {
    return convert({ target: "draft-2020-12" });
  } catch {
    // A type JSON Schema cannot describe, such as a transform: registration sends no schema for it.
  }
};

/**
 * The schema as a {@link SchemaAdapter}, the form `createWorker()` checks an input with: an adapter is kept, and
 * any other schema is checked through {@link toStandardSchema}. Its `toJsonSchema` gives the JSON Schema of an Effect
 * Schema, and of a Standard Schema that implements Standard JSON Schema; registration sends it. A value that does not match rejects with a
 * `StraitError` of code `strait.invalid_input`.
 *
 * @example
 * ```ts
 * const adapter = toSchemaAdapter(Schema.Struct({ orderId: Schema.String }));
 * const order = await adapter.parse({ orderId: "o_1" });
 * ```
 */
export const toSchemaAdapter = <A>(
  schema: SchemaInput<A>
): SchemaAdapter<A> => {
  if (!(Schema.isSchema(schema) || isStandard(schema))) {
    return schema as SchemaAdapter<A>;
  }
  const standard = toStandardSchema<A>(schema);
  return {
    kind: Schema.isSchema(schema) ? "effect" : "standard",
    toJsonSchema: () => jsonSchemaOf(schema as SchemaInput<unknown>, "input"),
    parse: (input) =>
      Promise.resolve(standard["~standard"].validate(input)).then(
        (result: StandardResult<A>): A => {
          if (result.issues !== undefined) {
            throw issuesError(result.issues, "input");
          }
          return result.value;
        }
      ),
  };
};
