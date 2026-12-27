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
import { RunId } from "./id-schemas";

export {
  fixMessage,
  SDK_ERROR_CODES,
  SERVER_ERROR_CODES,
  type StraitErrorCode,
} from "./error-codes";

/** What became of one input of `triggerMany`. Its type for users is `TriggerManyItem` of `../trigger/types`. */
const TriggerManyItem = Schema.Struct({
  state: Schema.Literals(["started", "buffered", "not_started", "unknown"]),
  idempotencyKey: Schema.String,
  runId: Schema.optional(RunId),
  code: Schema.optional(Schema.String),
  message: Schema.optional(Schema.String),
});

/**
 * Why a call of the SDK failed.
 *
 * - `code`: stable, one of {@link StraitErrorCode} (or a newer code of the server).
 * - `message`: what was wrong and how to fix it, with a link to the page of the code.
 * - `status`: the HTTP status, when the server answered.
 * - `field`: the field that was wrong, when one was.
 * - `requestId`: the id of the request on the server, for support.
 * - `details`: more messages of the server, such as one per field.
 * - `items`: what became of each input, in order, when `triggerMany` did not get every one through.
 * - `cause`: the error of the network, when the request got no whole answer.
 *
 * @example
 * ```ts
 * import { createClient, StraitError } from "@strait/ts";
 *
 * const client = createClient({ apiUrl: "https://strait.example.com", apiKey: "strait_..." });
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
  items: Schema.optional(Schema.Array(TriggerManyItem)),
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
    readonly items?: StraitError["items"];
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
    ...(extra?.items === undefined ? {} : { items: extra.items }),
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
