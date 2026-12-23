/**
 * `defineEvent`: an event of an app, with the parts of its key and the schema of its payload. What sends it and what
 * waits for it take the same definition, so a key is never written by hand twice.
 *
 * @module
 */
import { straitError } from "../client/errors";
import type { AnySchema } from "./carried";

/** The names between braces in a key: `"order.{orderId}.approved"` has `orderId`. */
type PartsOf<Key extends string> =
  Key extends `${string}{${infer Part}}${infer Rest}`
    ? Part | PartsOf<Rest>
    : never;

/** The arguments of an event: the parts of its key, or none when it has none. */
type KeyArgs<Key extends string> = [PartsOf<Key>] extends [never]
  ? []
  : [parts: { readonly [Part in PartsOf<Key>]: string }];

/**
 * One event with its full key: what calling a definition of `defineEvent` gives. `step.waitForEvent`, `step.select` and
 * `ctx.waitForEvent` take it.
 *
 * @example
 * ```ts
 * import { defineEvent, type EventRef } from "@strait/ts";
 * import { z } from "zod";
 *
 * const approved = defineEvent("order.{orderId}.approved", z.object({ by: z.string() }));
 * const one: EventRef = approved({ orderId: "o_1" }); // its key is "order.o_1.approved"
 * ```
 */
export interface EventRef<Payload extends AnySchema = AnySchema> {
  /** The full key of the event. */
  readonly event: string;
  /** The schema of the payload. */
  readonly schema: Payload;
}

/**
 * Any event of `defineEvent`, whatever its key and payload.
 *
 * @example
 * ```ts
 * import { type AnyEvent, defineEvent } from "@strait/ts";
 * import { z } from "zod";
 *
 * const events: readonly AnyEvent[] = [defineEvent("day-closed", z.object({ day: z.string() }))];
 * ```
 */
export interface AnyEvent {
  /** The key as it was defined, with its parts in braces. */
  readonly key: string;
  /** The schema of the payload. */
  readonly payload: AnySchema;
}

/**
 * An event of an app, made by `defineEvent`. Call it with the parts of its key to get one event.
 *
 * @example
 * ```ts
 * import { defineEvent, type EventDefinition } from "@strait/ts";
 * import { z } from "zod";
 *
 * const Approval = z.object({ by: z.string() });
 * export const approved: EventDefinition<"order.{orderId}.approved", typeof Approval> = defineEvent(
 *   "order.{orderId}.approved",
 *   Approval
 * );
 * ```
 */
export interface EventDefinition<Key extends string, Payload extends AnySchema>
  extends AnyEvent {
  readonly key: Key;
  readonly payload: Payload;
  (...parts: KeyArgs<Key>): EventRef<Payload>;
}

/**
 * What `defineEvent` gives. It is a condition and not the definition itself, because the compiler puts off a generic
 * call that gives a function: an event written in the list of `defineApp` would lose its type.
 */
type Defined<Key extends string, Payload extends AnySchema> = Key extends string
  ? EventDefinition<Key, Payload>
  : never;

const PART = /\{(?<name>[^{}]+)\}/gu;

/**
 * Defines an event: its key, with the parts that change in braces, and the schema of its payload. Calling it with the
 * parts gives one event, whose payload is checked by the schema where it is sent and where it is waited for.
 *
 * A part is put in the key as it is. Do not make one from text a stranger writes: with a `.` in it, it may name the
 * event of someone else.
 *
 * @example
 * ```ts
 * import { defineEvent, defineWorkflow } from "@strait/ts";
 * import { z } from "zod";
 *
 * export const approved = defineEvent("order.{orderId}.approved", z.object({ by: z.string() }));
 *
 * export const checkout = defineWorkflow(
 *   { slug: "checkout", input: z.object({ orderId: z.string() }) },
 *   async ({ orderId }, step) => {
 *     const approval = await step.waitForEvent("approval", approved({ orderId }), { timeout: "3d" });
 *     return { by: approval?.by ?? "nobody" };
 *   }
 * );
 * ```
 */
export const defineEvent = <
  const Key extends string,
  Payload extends AnySchema,
>(
  key: Key,
  payload: Payload
): Defined<Key, Payload> => {
  if (typeof key !== "string" || key === "") {
    throw straitError(
      "strait.invalid_input",
      "The key of an event is not a text of 1 character or more",
      { field: "key" }
    );
  }
  const event = (
    parts: Readonly<Record<string, unknown>> = {}
  ): EventRef<Payload> => ({
    event: key.replace(PART, (_, name: string) => {
      const part = parts[name];
      if (typeof part !== "string" || part === "") {
        throw straitError(
          "strait.invalid_input",
          `The event "${key}" needs the part "${name}" of its key, as a text of 1 character or more`,
          { field: name }
        );
      }
      return part;
    }),
    schema: payload,
  });
  return Object.assign(event, { key, payload }) as Defined<Key, Payload>;
};
