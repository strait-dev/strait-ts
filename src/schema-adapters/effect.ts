import type { Schema } from "effect";

import type { JsonSchemaLike, SchemaAdapter } from "../job/schema";
import { toSchemaAdapter } from "../job/schema";

/**
 * Adapts an Effect `Schema` to the SDK's {@link SchemaAdapter}, to register a JSON Schema of your own for it. A job
 * takes the `Schema` itself too, and then sends the JSON Schema Effect builds. A value that does not match rejects
 * with a `StraitError` of code `strait.invalid_input`.
 *
 * @param options.toJsonSchema - A JSON Schema to send in place of the one Effect builds.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import { effectSchema } from "@strait/ts/effect";
 *
 * const schema = effectSchema(Schema.Struct({ sku: Schema.String }), {
 *   toJsonSchema: () => ({ type: "object", properties: { sku: { type: "string", examples: ["SKU-1"] } } }),
 * });
 * ```
 */
export const effectSchema = <TInput>(
  schema: Schema.Codec<TInput, unknown>,
  options?: { readonly toJsonSchema?: () => JsonSchemaLike | undefined }
): SchemaAdapter<TInput> => {
  const adapter = toSchemaAdapter<TInput>(schema);
  return {
    ...adapter,
    toJsonSchema: options?.toJsonSchema ?? adapter.toJsonSchema,
  };
};
