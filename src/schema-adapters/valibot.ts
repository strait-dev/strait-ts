import type { StandardSchemaV1 } from "effect/StandardSchema";

import type { SchemaAdapter } from "../authoring/types";
import { standardSchema } from "./standard";

/**
 * Adapts a Valibot 1.0+ schema to the SDK's {@link SchemaAdapter}, tagged `kind: "valibot"`. Valibot
 * implements Standard Schema; wrap the schema with `toStandardJsonSchema` from
 * `@valibot/to-json-schema` to give it a JSON Schema too.
 *
 * @example
 * ```ts
 * import { valibotSchema } from "@strait/ts";
 * import { toStandardJsonSchema } from "@valibot/to-json-schema";
 * import * as v from "valibot";
 *
 * const schema = valibotSchema(toStandardJsonSchema(v.object({ sku: v.string() })));
 * ```
 */
export const valibotSchema = <TInput, TOutput = TInput>(
  schema: StandardSchemaV1<TInput, TOutput>
): SchemaAdapter<TOutput> => ({
  ...standardSchema(schema),
  kind: "valibot",
});
