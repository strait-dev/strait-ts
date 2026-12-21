import { Schema } from "effect";

import type { JsonSchemaLike, SchemaAdapter } from "../authoring/types";

/**
 * Adapts an Effect {@link Schema.Codec} into the authoring DSL
 * {@link SchemaAdapter} contract.
 *
 * @param schema - An Effect Schema used for runtime payload validation.
 * @param options - Optional overrides.
 * @param options.toJsonSchema - Custom function returning a JSON schema
 *   representation for API registration payloads.
 * @returns A {@link SchemaAdapter} that validates payloads via
 *   `Schema.decodeUnknownSync`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 *
 * const schema = effectSchema(
 *   Schema.Struct({ sku: Schema.String, quantity: Schema.Int }),
 * );
 *
 * const job = defineJob({ schema, slug: "sync", ... });
 * ```
 */
export const effectSchema = <TInput>(
  schema: Schema.Codec<TInput, unknown>,
  options?: { readonly toJsonSchema?: () => JsonSchemaLike | undefined }
): SchemaAdapter<TInput> => ({
  kind: "effect",
  parse: async (input) => Schema.decodeUnknownSync(schema)(input),
  ...(options?.toJsonSchema ? { toJsonSchema: options.toJsonSchema } : {}),
});
