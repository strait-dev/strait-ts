/**
 * The types a definition carries. Jobs and workflows have the same ones, worked out once in the return type of
 * `defineJob` and `defineWorkflow`, so `step.invoke`, `ctx.spawn`, the client and the test helpers all read them in one
 * way. Nothing here names an Effect type: both entries show it.
 *
 * @module
 */
import type { EffectSchemaLike, SchemaAdapter } from "../job/schema";
import type { StandardSchemaV1 } from "../standard-schema";
import type { AnyDeclaredError } from "../workflow/authoring/declared";
import type { Jsonified } from "../workflow/authoring/types";

/**
 * Any schema a definition takes: an Effect Schema, a Standard Schema (Zod, Valibot, ArkType, ...) or a
 * `SchemaAdapter`. `AnySchema<A>` is one that gives an `A`. A definition infers its schema and not the value of it: a
 * value would widen to what the code gives.
 *
 * @example
 * ```ts
 * import type { AnySchema } from "@strait/ts";
 * import { z } from "zod";
 *
 * const input: AnySchema = z.object({ orderId: z.string() });
 * ```
 */
export type AnySchema<A = unknown> =
  EffectSchemaLike<A> | StandardSchemaV1<unknown, A> | SchemaAdapter<A>;

/** The decoded side of a schema: what the code gets, and what a reader who has the schema gets. @internal */
export type Handled<S> =
  S extends EffectSchemaLike<infer A>
    ? A
    : S extends StandardSchemaV1<unknown, infer A>
      ? A
      : S extends SchemaAdapter<infer A>
        ? A
        : never;

/** The encoded side of a schema: what a caller sends. @internal */
export type Sent<S> =
  S extends EffectSchemaLike<unknown>
    ? S["Encoded"]
    : S extends StandardSchemaV1<infer I, unknown>
      ? I
      : S extends SchemaAdapter<infer A>
        ? A
        : never;

/** What Zod says of a schema: the parts it is made of. */
interface ZodLike {
  readonly _zod: { readonly def: object };
}

/** The levels of a Zod schema the types look into. A deeper one is checked when the job runs. */
type Deeper = [never, 0, 1, 2, 3, 4, 5, 6, 7];

type Level = Deeper[number];

/**
 * `true` when a Zod schema has a `transform` that goes one way, `never` when it has none. `z.codec` goes both ways.
 * The parts are read from the definition of the schema, because its type only says what comes out.
 */
type OneWay<S, D extends Level> = [D] extends [never]
  ? never
  : S extends { readonly _zod: { readonly def: infer Def } }
    ? Def extends { readonly type: "transform" }
      ? true
      : Def extends { readonly shape: infer Shape }
        ? { [K in keyof Shape]: OneWay<Shape[K], Deeper[D]> }[keyof Shape]
        : Def extends { readonly in: infer A; readonly out: infer B }
          ? OneWay<A, Deeper[D]> | OneWay<B, Deeper[D]>
          : Def extends { readonly innerType: infer Inner }
            ? OneWay<Inner, Deeper[D]>
            : Def extends { readonly element: infer Item }
              ? OneWay<Item, Deeper[D]>
              : Def extends { readonly options: ReadonlyArray<infer One> }
                ? OneWay<One, Deeper[D]>
                : Def extends { readonly valueType: infer Value }
                  ? OneWay<Value, Deeper[D]>
                  : Def extends { readonly items: ReadonlyArray<infer Item> }
                    ? OneWay<Item, Deeper[D]>
                    : Def extends {
                          readonly left: infer A;
                          readonly right: infer B;
                        }
                      ? OneWay<A, Deeper[D]> | OneWay<B, Deeper[D]>
                      : never
    : never;

/** Whether the JSON of a type is a value of that type. A `Date` is not: its JSON is a string. */
// biome-ignore lint/suspicious/noConfusingVoidType: a schema of nothing gives void.
type IsJson<T> = [T] extends [void]
  ? true
  : [Jsonified<T>] extends [T]
    ? true
    : false;

/** Whether a Zod schema gives back in full what it takes: its input is JSON, and nothing in it goes one way. */
type TwoWayZod<S> = S extends ZodLike
  ? [OneWay<S, 7>] extends [never]
    ? IsJson<Sent<S>>
    : false
  : false;

/** The mistake the compiler names for an output schema that takes no value it gives. @internal */
export interface OneWayOutput {
  readonly "a reader cannot check this output again: give it a schema that goes both ways, such as z.codec or an Effect Schema": never;
}

/**
 * The check of an output schema: a reader checks the output again, so the schema must take the JSON of what it gives.
 * An Effect Schema encodes. A Zod, Valibot or ArkType schema that only turns a string into a `Date` takes the JSON of
 * the date; one that turns a string into a number does not, unless it is a `z.codec`.
 *
 * @internal
 */
export type Readable<S> = [S] extends [undefined]
  ? unknown
  : S extends EffectSchemaLike<unknown>
    ? IsJson<S["Encoded"]> extends true
      ? unknown
      : OneWayOutput
    : S extends StandardSchemaV1<infer I, infer A>
      ? [Jsonified<A>] extends [I]
        ? unknown
        : // biome-ignore lint/suspicious/noConfusingVoidType: a schema of nothing gives void.
          [A] extends [void]
          ? unknown
          : TwoWayZod<S> extends true
            ? unknown
            : OneWayOutput
      : unknown;

/**
 * The JSON of an output, for a reader who has only the types: the encoded side of an Effect Schema and of a `z.codec`,
 * and the JSON of what any other schema gives.
 *
 * @internal
 */
export type OutputJson<S> =
  S extends EffectSchemaLike<unknown>
    ? S["Encoded"]
    : S extends StandardSchemaV1<infer I, infer A>
      ? [Jsonified<A>] extends [I]
        ? Jsonified<A>
        : S extends ZodLike
          ? Jsonified<I>
          : Jsonified<A>
      : Jsonified<Handled<S>>;

/**
 * Whether a trigger always starts a run. A job that waits for more triggers, with a debounce window or a batch, is
 * `"maybe"`: a trigger of it may start no run. No setting of a definition does that today; the options of a trigger can.
 *
 * @example
 * ```ts
 * import type { Starts } from "@strait/ts";
 *
 * const plain: Starts = "always";
 * ```
 */
export type Starts = "always" | "maybe";

/**
 * The types of a definition, for the compiler only.
 *
 * - `input`: what a caller sends, the encoded side of the input schema.
 * - `output`: what a reader who has the definition gets, the decoded side of the output schema.
 * - `json`: what a reader who has only the type gets, the JSON of the output.
 * - `errors`: the declared errors.
 * - `starts`: whether a trigger always starts a run.
 *
 * @example
 * ```ts
 * import type { Carried } from "@strait/ts";
 *
 * type Ping = Carried<"ping", { readonly host: string }, number, number, readonly [], "always">;
 * ```
 */
export interface Carried<
  Slug extends string,
  Input,
  Output,
  Json,
  Errors extends readonly AnyDeclaredError[],
  S extends Starts,
> {
  readonly errors: Errors;
  /** A function, so that a definition that takes another input is not assignable. */
  readonly input: (input: Input) => void;
  readonly json: Json;
  readonly output: Output;
  readonly slug: Slug;
  readonly starts: S;
}

/**
 * Any job or workflow, for a function that reads the types of a definition. Its input is `never`, which every
 * definition takes, so nothing is `any`.
 *
 * @example
 * ```ts
 * import type { AnyDefinition, InputOf } from "@strait/ts";
 *
 * type Call<D extends AnyDefinition> = readonly [definition: D, input: InputOf<D>];
 * ```
 */
export interface AnyDefinition {
  /** The types of the definition, for the compiler only. It is never set. */
  readonly "~types"?:
    | Carried<
        string,
        never,
        unknown,
        unknown,
        readonly AnyDeclaredError[],
        Starts
      >
    | undefined;
}

type CarriedOf<D extends AnyDefinition> = NonNullable<D["~types"]>;

/**
 * What a caller of a job or a workflow sends: the encoded side of its input schema, so a `Schema.NumberFromString`
 * field is a string.
 *
 * @example
 * ```ts
 * import { defineJob, type InputOf } from "@strait/ts";
 * import { z } from "zod";
 *
 * const sendEmail = defineJob({ slug: "send-email", input: z.object({ to: z.string() }) }, async () => null);
 * type In = InputOf<typeof sendEmail>; // { to: string }
 * ```
 */
export type InputOf<D extends AnyDefinition> = Parameters<
  CarriedOf<D>["input"]
>[0];

/**
 * What a reader who has the definition of a job or a workflow gets for its output: the decoded side of its output
 * schema, or the JSON of what the code returns when it has none.
 *
 * @example
 * ```ts
 * import { defineJob, type OutputOf } from "@strait/ts";
 * import { z } from "zod";
 *
 * const sendEmail = defineJob({ slug: "send-email", input: z.object({}) }, async () => ({ sent: true }));
 * type Out = OutputOf<typeof sendEmail>; // { sent: boolean }
 * ```
 */
export type OutputOf<D extends AnyDefinition> = CarriedOf<D>["output"];

/**
 * What a reader who has only the type of a job or a workflow gets for its output: its JSON.
 *
 * @example
 * ```ts
 * import { defineJob, type OutputJsonOf } from "@strait/ts";
 * import { Schema } from "effect";
 *
 * const count = defineJob(
 *   { slug: "count", input: Schema.Struct({}), output: Schema.Struct({ n: Schema.NumberFromString }) },
 *   async () => ({ n: 3 })
 * );
 * type Json = OutputJsonOf<typeof count>; // { readonly n: string }
 * ```
 */
export type OutputJsonOf<D extends AnyDefinition> = CarriedOf<D>["json"];

/** The slug of a definition. @internal */
export type SlugOf<D extends AnyDefinition> = CarriedOf<D>["slug"];

/** Whether a trigger of a definition always starts a run. @internal */
export type StartsOf<D extends AnyDefinition> = CarriedOf<D>["starts"];

/** The instances of a list of declared errors. @internal */
export type InstanceOf<Errors extends readonly AnyDeclaredError[]> =
  InstanceType<Errors[number]>;

/**
 * The declared errors of a job or a workflow, as instances.
 *
 * @example
 * ```ts
 * import { defineError, defineJob, type ErrorOf } from "@strait/ts";
 * import { z } from "zod";
 *
 * const Bounced = defineError("bounced");
 * const sendEmail = defineJob({ slug: "send-email", input: z.object({}), errors: [Bounced] }, async () => null);
 * type Failure = ErrorOf<typeof sendEmail>["type"]; // "bounced"
 * ```
 */
export type ErrorOf<D extends AnyDefinition> = InstanceOf<
  CarriedOf<D>["errors"]
>;
