/**
 * The wire of a call Strait makes to an HTTP endpoint: header names, content types, limits, and the
 * shapes of a declared error and a value reference. They follow `apps/strait/internal/dispatch` of the
 * server.
 *
 * @module
 */
import { Schema } from "effect";

/** Header names, lower case as `Headers` gives them. */
export const Header = {
  jobId: "x-job-id",
  attempt: "x-attempt",
  runToken: "x-run-token",
  idempotencyKey: "strait-idempotency-key",
  deadline: "strait-deadline",
  contentType: "content-type",
  retryAfter: "retry-after",
  previousError: "x-previous-error",
  lastCheckpoint: "x-last-checkpoint",
  checkpointAt: "x-checkpoint-at",
  secretPrefix: "x-secret-",
  traceparent: "traceparent",
  tracestate: "tracestate",
  sentryTrace: "sentry-trace",
  baggage: "baggage",
} as const;

/** The query parameter of the registered endpoint URL that names the job a call is for. */
export const JOB_QUERY_PARAMETER = "strait_job";

/** Content types. */
export const ContentType = {
  json: "application/json",
  declaredError: "application/vnd.strait.error+json",
  valueRef: "application/vnd.strait.value-ref+json",
  workflowCall: "application/vnd.strait.workflow-call+json",
} as const;

/** Limits, in bytes. */
export const Limit = {
  /** The largest answer the dispatcher reads (`MaxResponseBytes`); a larger output is uploaded. */
  inlineAnswerBytes: 1_048_576,
  /** The largest value Strait takes at all (`MaxValueSize`). */
  valueBytes: 10 * 1024 * 1024,
  /** The largest call body `serve()` reads (`limits.call_bytes`). */
  callBytes: 4 * 1024 * 1024,
  /** Type, message and data of a declared error together (`MaxDeclaredErrorBytes`). */
  declaredErrorBytes: 64 * 1024,
  /** A declared error type (`declaredErrorTypeLength`). */
  declaredErrorTypeLength: 128,
} as const;

/** The media type of a `Content-Type` header, lower case, without parameters. */
export const mediaType = (value: string | null): string =>
  (value ?? "").split(";", 1)[0]?.trim().toLowerCase() ?? "";

/** A value kept in object storage, in place of the value itself (`domain.ValueRef`). */
export const ValueRef = Schema.Struct({
  key: Schema.String,
  size: Schema.Number,
  sha256: Schema.String,
});
export type ValueRef = typeof ValueRef.Type;

/**
 * The key under which code declares an error. An object that has it is a declared error: `serve()`
 * answers with its body as `application/vnd.strait.error+json`, so Strait records its type and follows its
 * retry choice. The error classes of `defineError` carry it; it is `Symbol.for`, so two copies of the SDK
 * agree.
 *
 * @example
 * ```ts
 * import { DeclaredErrorTypeId, type DeclaredError } from "@strait/ts/serve";
 *
 * class CardDeclined extends Error {
 *   readonly [DeclaredErrorTypeId]: DeclaredError = { type: "card_declined", retry: false };
 * }
 * ```
 */
export const DeclaredErrorTypeId: unique symbol = Symbol.for(
  "@strait/ts/DeclaredError"
);

/**
 * The body of a declared error, as Strait reads it (`domain.DeclaredError`).
 *
 * @example
 * ```ts
 * import { DeclaredErrorTypeId, type DeclaredError } from "@strait/ts/serve";
 *
 * const declined: DeclaredError = { type: "card_declined", message: "The card was declined", retry: false };
 * throw Object.assign(new Error(declined.message), { [DeclaredErrorTypeId]: declined });
 * ```
 */
export type DeclaredError = {
  /** The name of this class of error, such as `card_declined`: a letter, then letters, digits or `_ . : -`. */
  readonly type: string;
  readonly message?: string | undefined;
  /** Whether another attempt can help. Left out means yes. */
  readonly retry?: boolean | undefined;
  /** The shortest time before the next attempt, in milliseconds. */
  readonly retryAfterMs?: number | undefined;
  /** Any JSON value. */
  readonly data?: unknown;
};

const DECLARED_TYPE = /^[A-Za-z][A-Za-z0-9_.:-]*$/u;

/** Reads the declared error of a thrown value, or `undefined` when it declares none. */
export const declaredErrorOf = (thrown: unknown): DeclaredError | undefined => {
  if (
    typeof thrown !== "object" ||
    thrown === null ||
    !(DeclaredErrorTypeId in thrown)
  ) {
    return;
  }
  const declared = (thrown as { readonly [DeclaredErrorTypeId]: unknown })[
    DeclaredErrorTypeId
  ];
  if (
    typeof declared !== "object" ||
    declared === null ||
    typeof (declared as DeclaredError).type !== "string"
  ) {
    return;
  }
  return declared as DeclaredError;
};

/** The wire form of a declared error, or `undefined` when Strait would not take it as one. */
export const DeclaredErrorWire = Schema.Struct({
  type: Schema.String,
  message: Schema.optionalKey(Schema.String),
  retry: Schema.optionalKey(Schema.Boolean),
  retry_after_ms: Schema.optionalKey(Schema.Number),
  data: Schema.optionalKey(Schema.Unknown),
});
export type DeclaredErrorWire = typeof DeclaredErrorWire.Type;

/** Checks a declared error the way `domain.NewDeclaredError` does, and turns it into its wire form. */
export const toDeclaredErrorWire = (
  declared: DeclaredError
): DeclaredErrorWire | undefined => {
  if (
    declared.type.length > Limit.declaredErrorTypeLength ||
    !DECLARED_TYPE.test(declared.type)
  ) {
    return;
  }
  const retryAfter = declared.retryAfterMs;
  if (
    retryAfter !== undefined &&
    (!Number.isSafeInteger(retryAfter) || retryAfter < 0)
  ) {
    return;
  }
  if (declared.message?.includes("\u0000")) {
    return;
  }
  return {
    type: declared.type,
    ...(declared.message === undefined || declared.message === ""
      ? {}
      : { message: declared.message }),
    ...(declared.retry === undefined ? {} : { retry: declared.retry }),
    ...(retryAfter === undefined || retryAfter === 0
      ? {}
      : { retry_after_ms: retryAfter }),
    ...(declared.data === undefined ? {} : { data: declared.data }),
  };
};
