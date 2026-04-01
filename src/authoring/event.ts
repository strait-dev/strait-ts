import type { SchemaAdapter, SchemaInput } from "./types";
import { resolveSchema } from "./utils";

/**
 * A schema-backed event definition for the authoring DSL.
 *
 * Provides a `parse` method that validates arbitrary input against the
 * event's schema before use.
 */
export type EventDefinition<TPayload> = {
  readonly key: string;
  readonly schema: SchemaAdapter<TPayload>;
  readonly parse: (input: unknown) => Promise<TPayload>;
};

/**
 * Defines a named, schema-backed event for use with `waitForEvent` steps.
 *
 * @param key - Unique event key used to match incoming events.
 * @param schema - Schema for payload validation.
 * @returns An {@link EventDefinition} with a bound `parse` method.
 *
 * @example
 * ```ts
 * const shippingConfirmed = defineEvent(
 *   "shipping.confirmed",
 *   zodSchema(z.object({ trackingNumber: z.string() })),
 * );
 * ```
 */
export const defineEvent = <TPayload>(
  key: string,
  schema: SchemaInput<TPayload>
): EventDefinition<TPayload> => {
  const resolved = resolveSchema(schema);
  return {
    key,
    schema: resolved,
    parse: (input: unknown) => resolved.parse(input),
  };
};
