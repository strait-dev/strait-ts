/**
 * The one error of the client: `StraitError`. Every failure of a call has a stable `code`, says what was
 * wrong, and says how to fix it, with a link to `https://docs.strait.dev/errors/<code>`. A message never holds the
 * API key or a run token.
 *
 * @module
 */
import { Schema } from "effect";
import { printAsError } from "./caller";
import { fixMessage } from "./error-codes";

export {
  errorLink,
  fixMessage,
  SDK_ERROR_CODES,
  SERVER_ERROR_CODES,
  type StraitErrorCode,
} from "./error-codes";

/**
 * Why a call of the SDK failed.
 *
 * - `code`: stable, one of {@link StraitErrorCode} (or a newer code of the server).
 * - `message`: what was wrong and how to fix it, with a link to the page of the code.
 * - `status`: the HTTP status, when the server answered.
 * - `field`: the field that was wrong, when one was.
 * - `requestId`: the id of the request on the server, for support.
 * - `details`: more messages of the server, such as one per field.
 * - `cause`: the error of the network, when the request got no whole answer.
 *
 * @example
 * ```ts
 * import { createClient, StraitError } from "@strait/ts";
 *
 * const client = createClient({ baseUrl: "https://api.strait.dev", apiKey: "strait_..." });
 * try {
 *   await client.runs.list();
 * } catch (error) {
 *   if (error instanceof StraitError && error.code === "authentication_required") {
 *     // set a valid API key
 *   }
 * }
 * ```
 */
export class StraitError extends Schema.TaggedError<
  StraitError,
  { readonly brand: unique symbol }
>()("StraitError", {
  code: Schema.String,
  message: Schema.String,
  status: Schema.optional(Schema.Int),
  field: Schema.optional(Schema.String),
  requestId: Schema.optional(Schema.String),
  details: Schema.optional(Schema.Array(Schema.String)),
  retryAfterMs: Schema.optional(Schema.Finite),
}) {
  static {
    printAsError(StraitError);
  }
}

/**
 * Builds a {@link StraitError} whose message says what was wrong and how to fix it.
 *
 * @example
 * ```ts
 * import { straitError } from "@strait/ts/effect";
 *
 * const error = straitError("strait.invalid_input", "percent must be between 0 and 100", { field: "percent" });
 * ```
 */
export const straitError = (
  code: string,
  what: string,
  extra?: {
    readonly status?: number | undefined;
    readonly field?: string | undefined;
    readonly requestId?: string | undefined;
    readonly details?: readonly string[] | undefined;
    readonly retryAfterMs?: number | undefined;
    /** What made it fail. Kept as `cause`, which is not a field: it is never encoded or sent. */
    readonly cause?: unknown;
  }
): StraitError => {
  const error = StraitError.make({
    code,
    message: fixMessage(code, what),
    ...(extra?.status === undefined ? {} : { status: extra.status }),
    ...(extra?.field === undefined ? {} : { field: extra.field }),
    ...(extra?.requestId === undefined ? {} : { requestId: extra.requestId }),
    ...(extra?.details === undefined ? {} : { details: extra.details }),
    ...(extra?.retryAfterMs === undefined
      ? {}
      : { retryAfterMs: extra.retryAfterMs }),
  });
  if (extra?.cause !== undefined) {
    // As `new Error(message, { cause })` does.
    Object.defineProperty(error, "cause", {
      configurable: true,
      enumerable: false,
      value: extra.cause,
      writable: true,
    });
  }
  return error;
};
