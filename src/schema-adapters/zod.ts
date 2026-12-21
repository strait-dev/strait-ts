import type { JsonSchemaLike, SchemaAdapter } from "../job/schema";
import type { StandardSchemaV1 } from "../standard-schema";
import { isStandardSchema, standardSchema } from "./standard";

/**
 * A schema `zodSchema` takes: a Zod schema, which implements Standard Schema (and from Zod 4.2
 * Standard JSON Schema), or any object with a `parse` method and an optional `toJSON`.
 *
 * @example
 * ```ts
 * import { zodSchema, type ZodSchemaLike } from "@strait/ts";
 * import { z } from "zod";
 *
 * const order: ZodSchemaLike<{ orderId: string }> = z.object({ orderId: z.string() });
 * const schema = zodSchema(order);
 * ```
 */
export type ZodSchemaLike<TInput> =
  | StandardSchemaV1<unknown, TInput>
  | {
      readonly parse: (input: unknown) => TInput;
      readonly toJSON?: (() => unknown) | undefined;
    };

const legacyJsonSchema = (
  toJSON: (() => unknown) | undefined
): JsonSchemaLike | undefined => {
  const json = toJSON === undefined ? undefined : toJSON();
  return typeof json === "object" && json !== null && !Array.isArray(json)
    ? (json as JsonSchemaLike)
    : undefined;
};

/**
 * Adapts a Zod schema to the SDK's {@link SchemaAdapter}, tagged `kind: "zod"`. A Zod schema goes
 * through Standard Schema and its JSON Schema through Standard JSON Schema; an object with only
 * `parse` and `toJSON` is still accepted.
 *
 * @example
 * ```ts
 * import { zodSchema } from "@strait/ts";
 * import { z } from "zod";
 *
 * const schema = zodSchema(z.object({ sku: z.string() }));
 * ```
 */
export const zodSchema = <TInput>(
  schema: ZodSchemaLike<TInput>
): SchemaAdapter<TInput> => {
  if (isStandardSchema(schema)) {
    return {
      ...standardSchema(schema as StandardSchemaV1<unknown, TInput>),
      kind: "zod",
    };
  }
  const { parse, toJSON } = schema as Exclude<
    ZodSchemaLike<TInput>,
    StandardSchemaV1
  >;
  return {
    kind: "zod",
    // A parse-only schema throws its own error, which reaches the caller as it is.
    parse: (input) => Promise.resolve(input).then(parse),
    toJsonSchema: () => legacyJsonSchema(toJSON),
  };
};
