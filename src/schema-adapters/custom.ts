import type { JsonSchemaLike, SchemaAdapter } from "../job/schema";

/**
 * Creates a schema from a parse function: a function of your own, or a library without Standard Schema, such as
 * Superstruct or Zod before 3.24. Zod, Valibot, ArkType and Effect schemas need no adapter: pass the schema itself.
 *
 * @param parse - Validation function that accepts unknown input and returns
 *   the parsed/validated value. May throw on invalid input.
 * @param options - Optional configuration.
 * @param options.toJsonSchema - Function returning a JSON schema representation
 *   for API registration. If omitted, no schema is sent to the API.
 *
 * @example
 * ```ts
 * import { customSchema, defineJob } from "@strait/ts";
 *
 * // A plain validation function.
 * const bySku = customSchema<{ sku: string }>((input) => {
 *   if (typeof input !== "object" || input === null || !("sku" in input) || typeof input.sku !== "string") {
 *     throw new Error("Invalid payload: missing sku");
 *   }
 *   return { sku: input.sku };
 * });
 *
 * export const sync = defineJob({ slug: "sync", input: bySku }, async ({ sku }) => ({ sku }));
 * ```
 */
export const customSchema = <TInput>(
  parse: (input: unknown) => TInput | Promise<TInput>,
  options?: {
    readonly toJsonSchema?: () => JsonSchemaLike | undefined;
  }
): SchemaAdapter<TInput> => ({
  kind: "custom",
  // The parse function is the caller's own Promise code: its error reaches the caller as it is.
  parse: (input) => Promise.resolve(input).then(parse),
  ...(options?.toJsonSchema === undefined
    ? {}
    : { toJsonSchema: options.toJsonSchema }),
});
