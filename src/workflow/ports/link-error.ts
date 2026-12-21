import { Schema } from "effect";

/**
 * No answer came from Strait: the connection was lost, or the answer could not be read. A save is sent again after
 * it, with the same bytes.
 *
 * @internal
 */
export class LinkError extends Schema.TaggedError<
  LinkError,
  { readonly brand: unique symbol }
>()("LinkError", {
  message: Schema.String,
  status: Schema.optionalKey(Schema.Number),
}) {}
