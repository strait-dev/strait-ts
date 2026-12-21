import { Schema } from "effect";

/**
 * A value that the customer code threw or failed with, which is not an error of the SDK. Its message is what is saved.
 *
 * @internal
 */
export class Thrown extends Schema.TaggedError<
  Thrown,
  { readonly brand: unique symbol }
>()("StraitThrown", {
  thrown: Schema.Unknown,
}) {}

/** Whether a value is a {@link Thrown}. @internal */
export const isThrown: (value: unknown) => value is Thrown = Schema.is(Thrown);
