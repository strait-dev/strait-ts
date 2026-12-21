// biome-ignore-all lint/style/noExcessiveClassesPerFile: one class per SDK error; PR 2 rewrites this module
import { Match, Schema } from "effect";

import type { CircuitBreakerOpenError } from "./composition/circuit-breaker";

/**
 * Contextual metadata supplied alongside an error to `onError` callbacks
 * on both {@link createServeHandler} and {@link createWorker}.
 *
 * The shape is intentionally narrow so producers and observers can rely
 * on the same fields regardless of where the error originated.
 */
export type ErrorContext = {
  /** Which SDK entry point raised the error. */
  readonly source: "serve" | "worker";
  /** The lifecycle phase in which the error occurred. */
  readonly phase: "preflight" | "validation" | "execution";
  /** Run identifier when available (worker assignment or webhook body). */
  readonly runId?: string | undefined;
  /** Job slug being executed. */
  readonly jobSlug?: string | undefined;
  /** Worker attempt counter when available. */
  readonly attempt?: number | undefined;
};

/**
 * Thrown when the underlying network request fails before a response is received.
 *
 * Typically caused by DNS resolution failures, connection resets, or
 * `AbortSignal` cancellations.
 */
export class TransportError extends Schema.TaggedError<
  TransportError,
  { readonly brand: unique symbol }
>()("TransportError", {
  message: Schema.String,
  cause: Schema.optional(Schema.Unknown),
}) {}

/**
 * Thrown when the SDK cannot decode a response or encode a request body
 * against its runtime schema.
 *
 * Check `body` for the raw value that failed validation and `cause` for
 * the underlying parse error.
 */
export class DecodeError extends Schema.TaggedError<
  DecodeError,
  { readonly brand: unique symbol }
>()("DecodeError", {
  message: Schema.String,
  body: Schema.optional(Schema.Unknown),
  cause: Schema.optional(Schema.Unknown),
}) {
  /**
   * Custom JSON serialization that omits `body` and `cause`. The raw
   * body that failed to decode often contains secrets, tokens, or PII
   * that we don't want leaking into logs, error reporters, or HTTP
   * error responses. Callers that need the full context can still read
   * `err.body` / `err.cause` directly in code.
   */
  toJSON(): Record<string, unknown> {
    return { _tag: this._tag, message: this.message };
  }
}

/**
 * Thrown when SDK configuration or operation input fails schema validation.
 *
 * `issues` contains human-readable descriptions of each validation failure.
 */
export class ValidationError extends Schema.TaggedError<
  ValidationError,
  { readonly brand: unique symbol }
>()("ValidationError", {
  message: Schema.String,
  issues: Schema.optional(Schema.Array(Schema.String)),
}) {}

/**
 * Thrown when the API responds with `401 Unauthorized` or `403 Forbidden`.
 *
 * Inspect `status` to distinguish between missing credentials (401) and
 * insufficient permissions (403).
 */
export class UnauthorizedError extends Schema.TaggedError<
  UnauthorizedError,
  { readonly brand: unique symbol }
>()("UnauthorizedError", {
  status: Schema.Literals([401, 403]),
  message: Schema.String,
  body: Schema.optional(Schema.Unknown),
}) {}

/**
 * Thrown when the API responds with `409 Conflict`, indicating a state
 * conflict such as a duplicate resource or concurrent modification.
 */
export class ConflictError extends Schema.TaggedError<
  ConflictError,
  { readonly brand: unique symbol }
>()("ConflictError", {
  status: Schema.Literal(409),
  message: Schema.String,
  body: Schema.optional(Schema.Unknown),
}) {}

/**
 * Thrown when the API responds with `404 Not Found`.
 */
export class NotFoundError extends Schema.TaggedError<
  NotFoundError,
  { readonly brand: unique symbol }
>()("NotFoundError", {
  status: Schema.Literal(404),
  message: Schema.String,
  body: Schema.optional(Schema.Unknown),
}) {}

/**
 * Thrown when the API responds with `429 Too Many Requests`.
 *
 * The caller should back off and retry after the rate limit window resets.
 */
export class RateLimitedError extends Schema.TaggedError<
  RateLimitedError,
  { readonly brand: unique symbol }
>()("RateLimitedError", {
  status: Schema.Literal(429),
  message: Schema.String,
  body: Schema.optional(Schema.Unknown),
  retryAfterMs: Schema.optional(Schema.Number),
}) {}

/**
 * Thrown for API error responses that do not map to a more specific error
 * class (i.e. status codes other than 401, 403, 404, 409, 429).
 */
export class ApiError extends Schema.TaggedError<
  ApiError,
  { readonly brand: unique symbol }
>()("ApiError", {
  status: Schema.Number,
  message: Schema.String,
  body: Schema.optional(Schema.Unknown),
}) {}

/**
 * Thrown when a polling operation (e.g. {@link waitForRun}) exceeds its
 * configured timeout.
 *
 * @example
 * ```ts
 * try {
 *   await waitForRun(getRun, runId, { timeoutMs: 5000 });
 * } catch (e) {
 *   if (e instanceof TimeoutError) {
 *     console.log(`Run ${e.runId} timed out after ${e.elapsedMs}ms`);
 *   }
 * }
 * ```
 */
export class TimeoutError extends Schema.TaggedError<
  TimeoutError,
  { readonly brand: unique symbol }
>()("TimeoutError", {
  message: Schema.String,
  runId: Schema.String,
  elapsedMs: Schema.Number,
}) {}

/**
 * Thrown when a cost-budgeted agent or operation exceeds its maximum
 * allowed spend.
 */
export class CostBudgetExceededError extends Schema.TaggedError<
  CostBudgetExceededError,
  { readonly brand: unique symbol }
>()("CostBudgetExceededError", {
  message: Schema.String,
  currentCostMicrousd: Schema.Number,
  maxCostMicrousd: Schema.Number,
}) {}

/**
 * Thrown internally by the worker dispatcher when a user-supplied `run`
 * handler throws or exceeds its declared timeout.
 *
 * The `cause` carries the raw error from user code; the wire payload
 * is always sanitized to `"task execution failed"` and the raw cause
 * is routed to `WorkerOptions.onError`.
 *
 * @internal — not part of the public surface; reflected in
 * `ErrorContext` instead.
 */
export class TaskRunError extends Schema.TaggedError<
  TaskRunError,
  { readonly brand: unique symbol }
>()("TaskRunError", {
  message: Schema.String,
  timedOut: Schema.optional(Schema.Boolean),
  cause: Schema.optional(Schema.Unknown),
}) {}

/**
 * Thrown by the serve handler when an inbound webhook signature is missing
 * or fails HMAC verification. Mapped to a 401 by the handler.
 */
export class SignatureError extends Schema.TaggedError<
  SignatureError,
  { readonly brand: unique symbol }
>()("SignatureError", {
  message: Schema.String,
  reason: Schema.Literals(["missing", "invalid", "malformed"]),
}) {}

/**
 * Thrown by the serve handler when the inbound webhook timestamp falls
 * outside the configured replay window. Mapped to a 401 by the handler.
 */
export class ReplayWindowError extends Schema.TaggedError<
  ReplayWindowError,
  { readonly brand: unique symbol }
>()("ReplayWindowError", {
  message: Schema.String,
  skewSeconds: Schema.Number,
  maxSkewSeconds: Schema.Number,
}) {}

/**
 * Union of all SDK error types that can be raised by client operations.
 *
 * Use the `_tag` discriminator to narrow to a specific error variant.
 */
export type StraitSdkError =
  | ApiError
  | CircuitBreakerOpenError
  | ConflictError
  | CostBudgetExceededError
  | DecodeError
  | NotFoundError
  | RateLimitedError
  | ReplayWindowError
  | SignatureError
  | TimeoutError
  | TransportError
  | UnauthorizedError
  | ValidationError;

/**
 * Maps an HTTP status code to the corresponding SDK error type.
 *
 * Status codes are matched exhaustively to specific error classes:
 * - `401 | 403` -> {@link UnauthorizedError}
 * - `404` -> {@link NotFoundError}
 * - `409` -> {@link ConflictError}
 * - `429` -> {@link RateLimitedError}
 * - all others -> {@link ApiError}
 */
export const mapHttpError = (
  status: number,
  message: string,
  body?: unknown
): StraitSdkError =>
  Match.value(status).pipe(
    Match.when(
      401,
      () => new UnauthorizedError({ status: 401, message, body })
    ),
    Match.when(
      403,
      () => new UnauthorizedError({ status: 403, message, body })
    ),
    Match.when(404, () => new NotFoundError({ status: 404, message, body })),
    Match.when(409, () => new ConflictError({ status: 409, message, body })),
    Match.when(429, () => new RateLimitedError({ status: 429, message, body })),
    Match.orElse(() => new ApiError({ status, message, body }))
  );
