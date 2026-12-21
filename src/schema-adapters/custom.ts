import type { JsonSchemaLike, SchemaAdapter } from "../job/schema";

/**
 * Creates a schema adapter from a custom parse function.
 *
 * Use this when your validation library isn't Zod or Effect Schema, or when
 * you want full control over parsing and JSON schema generation.
 *
 * Works with any validator: Joi, Yup, Valibot, Superstruct, ArkType,
 * or plain functions.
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
 * import * as v from "valibot";
 *
 * // A plain validation function.
 * const bySku = customSchema<{ sku: string }>((input) => {
 *   if (typeof input !== "object" || input === null || !("sku" in input) || typeof input.sku !== "string") {
 *     throw new Error("Invalid payload: missing sku");
 *   }
 *   return { sku: input.sku };
 * });
 *
 * // Any library with a parse function: Valibot, Yup, Joi, ...
 * const Sku = v.object({ sku: v.string() });
 * const viaValibot = customSchema((input) => v.parse(Sku, input));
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
