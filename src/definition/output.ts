/**
 * How the code of a definition is checked against it: what it returns against the output schema, and in the Effect API
 * what it fails with against the declared errors. Each check names its mistake in the type the compiler shows.
 *
 * @module
 */
import type { Jsonified } from "../workflow/authoring/types";
import type { AnySchema, Handled, OutputJson } from "./carried";

/** What the code may return: the decoded side of the output schema, or anything when there is none. @internal */
export type Returned<Out> = [Out] extends [undefined] ? unknown : Handled<Out>;

/**
 * The values of JSON, with a literal in each place. As the constraint of what the code returns it makes the compiler
 * keep `"open" | "shut"`, where it would infer `string` and refuse a correct output.
 */
type Literals =
  | ""
  | 0
  | boolean
  | (string & {})
  | (number & {})
  | null
  | undefined
  | readonly Literals[]
  | { readonly [key: string]: Literals };

/** What the code of a definition may return: anything, with its literals kept. @internal */
// biome-ignore lint/suspicious/noConfusingVoidType: the code may return nothing.
// biome-ignore lint/complexity/noBannedTypes: every other value, such as a Date, which `unknown` would take without its literals.
export type CodeResult = Literals | {} | void;

/**
 * What the code returned, `R`, checked against what its output schema gives, `Want`. The compiler adds the check to
 * `R`, so a field that is missing or wrong is an error where the value is returned.
 *
 * @internal
 */
export type Checked<R, Want> = R &
  ([R] extends [Want]
    ? unknown
    : [R & Want] extends [never]
      ? { readonly "the output must be": Want }
      : Want);

declare const inferred: unique symbol;

/** Nothing has it, so a value never matches the part of a type that holds it. */
interface Inferred {
  readonly [inferred]: true;
}

/**
 * What the code of the Promise API gives: `R`, when the output schema takes it, or a promise of it. No value matches
 * the part with `Inferred`: the compiler reads `R` from it, with its literals. Without it `async () => "open"` gives a
 * `string`, and `async () => null` gives `{} | null`. A value with only a `then`, such as a query that was not
 * awaited, does not compile.
 *
 * @internal
 */
export type OrPromise<R, Want> =
  | Checked<R, Want>
  | (Promise<R> & Inferred)
  | ([R] extends [Want] ? Promise<R> : Promise<Checked<R, Want>>);

/** What JSON makes of an output without a schema. Code that returns nothing ends its run with `null`. */
type JsonOf<R> = [R] extends [never]
  ? never
  : // biome-ignore lint/suspicious/noConfusingVoidType: code without a return gives void.
    [R] extends [void]
    ? null
    : Jsonified<R>;

/** The output of a definition as a reader who has it gets it. @internal */
export type OutputType<R, Out extends AnySchema | undefined> = [Out] extends [
  undefined,
]
  ? JsonOf<R>
  : Handled<Out>;

/** The output of a definition as a reader who has only its type gets it. @internal */
export type JsonType<R, Out extends AnySchema | undefined> = [Out] extends [
  undefined,
]
  ? JsonOf<R>
  : OutputJson<Out>;

/**
 * What the code of the Effect API fails with, `E`, checked against what it may fail with, `Known`: the declared errors
 * and those of the SDK. An error that is not declared would reach a reader without its type.
 *
 * @internal
 */
export type Declared<E, Known> = E &
  ([Exclude<E, Known>] extends [never]
    ? unknown
    : {
        readonly "an error the code fails with is not in errors: declare it, catch it, or end with Effect.orDie": Exclude<
          E,
          Known
        >;
      });
