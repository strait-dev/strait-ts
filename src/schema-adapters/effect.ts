import { Schema } from "effect";

import type { JsonSchemaLike, SchemaAdapter } from "../job/schema";
import { standardSchema } from "./standard";

/**
 * Adapts an Effect `Schema` to the SDK's {@link SchemaAdapter}. It decodes through Standard Schema,
 * and its JSON Schema comes through Standard JSON Schema, which Effect 4 implements.
 *
 * @param options.toJsonSchema - A JSON Schema to send in place of the one Effect builds.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { effectSchema } from "@strait/ts/effect";
 *
 * const schema = effectSchema(Schema.Struct({ sku: Schema.String, quantity: Schema.Int }));
 * ```
 */
export const effectSchema = <TInput>(
  schema: Schema.Codec<TInput, unknown>,
  options?: { readonly toJsonSchema?: () => JsonSchemaLike | undefined }
): SchemaAdapter<TInput> => {
  const adapter = standardSchema(
    Schema.toStandardJSONSchemaV1(Schema.toStandardSchemaV1(schema))
  );
  return {
    ...adapter,
    kind: "effect",
    toJsonSchema: options?.toJsonSchema ?? (() => adapter.toJsonSchema?.()),
  };
};
