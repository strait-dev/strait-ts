import type { StandardSchemaV1 } from "effect/StandardSchema";

import type { SchemaAdapter } from "../authoring/types";
import { standardSchema } from "./standard";

/**
 * Adapts a Valibot 1.0+ schema into the SDK's {@link SchemaAdapter}
 * contract.
 *
 * Valibot ≥1.0 implements the Standard Schema v1 interface, so this is
 * a thin wrapper over {@link standardSchema} that tags the resulting
 * adapter with `kind: "valibot"` for observability.
 *
 * @param schema - A Valibot schema (or any Standard Schema v1 compliant
 *   schema produced by Valibot's builders).
 * @returns A {@link SchemaAdapter} that validates payloads via Valibot.
 *
 * @example
 * ```ts
 * import * as v from "valibot";
 *
 * const job = defineJob({
 *   schema: valibotSchema(v.object({ sku: v.string() })),
 *   slug: "sync",
 *   // ...
 * });
 * ```
 */
export const valibotSchema = <TInput, TOutput = TInput>(
  schema: StandardSchemaV1<TInput, TOutput>
): SchemaAdapter<TOutput> => ({
  ...standardSchema(schema),
  kind: "valibot",
});
