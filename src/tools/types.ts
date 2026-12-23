/**
 * The types of the schemas of typed tools. This module imports nothing from Effect, so the Promise entry can carry
 * it.
 *
 * @module
 */
import type { EffectSchemaLike } from "../job/schema";
import type { StandardSchemaV1 } from "../standard-schema";

/**
 * A schema a tool accepts: a Standard Schema of any library, or an Effect `Schema`.
 *
 * @example
 * ```ts
 * import { Schema } from "effect";
 * import type { ToolSchema } from "@strait/ts";
 *
 * const input: ToolSchema = Schema.Struct({ orderId: Schema.String });
 * ```
 */
export type ToolSchema = StandardSchemaV1 | EffectSchemaLike<unknown>;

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
export type SchemaOutput<S> =
  S extends EffectSchemaLike<unknown>
    ? S["Type"]
    : S extends StandardSchemaV1
      ? NonNullable<S["~standard"]["types"]>["output"]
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
export type SchemaInput<S> =
  S extends EffectSchemaLike<unknown>
    ? S["Encoded"]
    : S extends StandardSchemaV1
      ? NonNullable<S["~standard"]["types"]>["input"]
      : never;
