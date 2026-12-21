/**
 * The one error of the client: {@link StraitError}. Every failure of a call has a stable `code`, says what was
 * wrong, and says how to fix it, with a link to `https://docs.strait.dev/errors/<code>`. A message never holds the
 * API key or a run token.
 *
 * @module
 */
import { Schema } from "effect";

/**
 * The codes the Strait server answers with (the `code` of its error body).
 *
 * @example
 * ```ts
 * import { SERVER_ERROR_CODES } from "@strait/ts";
 *
 * const known = SERVER_ERROR_CODES.includes("rate_limited");
 * ```
 */
export const SERVER_ERROR_CODES = [
  "bad_request",
  "authentication_required",
  "forbidden",
  "not_found",
  "conflict",
  "invalid_run_status",
  "not_supported_for_kind",
  "gone",
  "length_required",
  "payload_too_large",
  "validation_failed",
  "rate_limited",
  "limit_exceeded",
  "enqueue_throttled",
  "internal_error",
  "not_implemented",
  "service_unavailable",
  "service_degraded",
  "method_not_allowed",
  "gateway_timeout",
  "analytics_not_configured",
  "analytics_unavailable",
  "analytics_timeout",
  "code_version_conflict",
  "url_not_allowed",
  "too_large",
  "upgrade_required",
  "server_older",
  "claim_lost",
  "code_changed",
  "too_many_steps",
  "run_ended",
  "value_missing",
  "unsupported_step_type",
  "run_cost_cap_exceeded",
  "result_schema_validation_failed",
] as const;

/**
 * The codes the SDK itself fails with, before or without an answer of the server.
 *
 * @example
 * ```ts
 * import { SDK_ERROR_CODES } from "@strait/ts";
 *
 * const known = SDK_ERROR_CODES.includes("strait.transport");
 * ```
 */
export const SDK_ERROR_CODES = [
  "strait.transport",
  "strait.timeout",
  "strait.decode",
  "strait.invalid_input",
  "strait.invalid_config",
  "strait.http_status",
  "strait.already_finished",
] as const;

/**
 * Every `code` a {@link StraitError} can have. A server newer than the SDK may send a code that is not listed.
 *
 * @example
 * ```ts
 * import type { StraitErrorCode } from "@strait/ts";
 *
 * const code: StraitErrorCode = "rate_limited";
 * ```
 */
export type StraitErrorCode =
  (typeof SERVER_ERROR_CODES)[number] | (typeof SDK_ERROR_CODES)[number];

/**
 * Why a call of the SDK failed.
 *
 * - `code`: stable, one of {@link StraitErrorCode} (or a newer code of the server).
 * - `message`: what was wrong and how to fix it, with a link to the page of the code.
 * - `status`: the HTTP status, when the server answered.
 * - `field`: the field that was wrong, when one was.
 * - `requestId`: the id of the request on the server, for support.
 * - `details`: more messages of the server, such as one per field.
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
}) {}

const FIXES: Readonly<Record<string, string>> = {
  bad_request: "Check the request against the API reference.",
  authentication_required:
    "Set a valid API key: the apiKey option or STRAIT_API_KEY. A run token works only for its own run.",
  forbidden:
    "The key is valid but may not do this. Use a key of the project with the needed permission.",
  not_found: "Check the id and that it belongs to the project of the key.",
  conflict: "Read the current state and try again with it.",
  invalid_run_status:
    "The run is not in a status that allows this. Read the run and act on its status.",
  not_supported_for_kind:
    "This call does not apply to this kind of run (job, pipeline or workflow).",
  gone: "The run has ended or the attempt was taken over. Stop the work of this attempt.",
  payload_too_large:
    "Send a smaller body, or store the value as a large value and send its reference.",
  validation_failed: "Fix the field named in `field` and `details`.",
  rate_limited:
    "The SDK retried with backoff and stopped at its bound. Send fewer requests, or raise retry.attempts.",
  limit_exceeded:
    "A plan limit was reached. Wait for the reset or raise the limit.",
  enqueue_throttled: "Too many runs are queued. Retry later.",
  internal_error:
    "The server failed. Retry; if it keeps failing, contact support with the request id.",
  service_unavailable:
    "The server is not available. The SDK retried; try again later.",
  gateway_timeout: "The server took too long. Retry.",
  code_version_conflict:
    "This code version was registered with other content. Build a new code version.",
  url_not_allowed: "Use a public https URL.",
  too_large: "The value is above the 10 MiB cap. Store less in one value.",
  upgrade_required: "Upgrade @strait/ts to a version the server supports.",
  server_older:
    "The server is older than this SDK. Upgrade the server or use an older SDK.",
  claim_lost:
    "Another attempt holds the run now. This attempt stops; the run goes on in the other one.",
  run_ended:
    "The run ended (finished, canceled or timed out). This attempt stops.",
  code_changed:
    "The code no longer matches the run's code version. Keep the old code reachable or add a patch marker.",
  result_schema_validation_failed:
    "The output does not match the job's output schema. Return a value of the declared shape.",
  "strait.transport":
    "Check baseUrl and the network. Idempotent calls were retried.",
  "strait.timeout": "Raise the timeout option, or check the network.",
  "strait.decode":
    "The answer did not match the API contract. Upgrade @strait/ts to match the server.",
  "strait.invalid_input": "Fix the field named in `field`.",
  "strait.invalid_config": "Fix the client options named in `field`.",
  "strait.http_status": "See the status and the request id.",
  "strait.already_finished":
    "complete() or fail() was already called for this attempt. Call one of them once.",
};

const SDK_PREFIX = /^strait\./u;

/** The documentation page of an error code. */
export const errorLink = (code: string): string =>
  `https://docs.strait.dev/errors/${code.replace(SDK_PREFIX, "")}`;

/** A message that says what was wrong, how to fix it, and where to read more. */
export const fixMessage = (code: string, what: string): string => {
  const fix = FIXES[code];
  const sentence = what.endsWith(".") ? what : `${what}.`;
  return `${sentence}${fix ? ` ${fix}` : ""} See ${errorLink(code)}`;
};

/**
 * Builds a {@link StraitError} whose message says what was wrong and how to fix it.
 *
 * @example
 * ```ts
 * import { straitError } from "@strait/ts";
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
  }
): StraitError =>
  StraitError.make({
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
